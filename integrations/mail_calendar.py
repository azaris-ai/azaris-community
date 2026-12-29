#!/usr/bin/env python3
"""Mailboxes (IMAP and SMTP) and Apple Calendar (CalDAV), Python standard library only.

  mail_calendar.py tools <email|apple_calendar>   the tools an account offers
  mail_calendar.py check <email|apple_calendar>   one live sign-in
  mail_calendar.py call  <email|apple_calendar>   run one tool

Each reads one JSON object from stdin: {creds, tool, args, approved}, and
prints one JSON object. The Community server starts this script for each call.
It alone holds the password: the agent never sees it, and only the server can
say that the owner approved a call. Anything that sends mail or changes a
calendar answers {"ask": question, "detail": what} and does nothing until the
server calls again with approved set.

- Mail servers are reached over TLS 1.2 or later (from the start, or STARTTLS
  before the sign-in), and only at public addresses. Reading never marks a
  message as read.
- Apple Calendar is only ever caldav.icloud.com and its p<N>-caldav hosts.
- Raw server errors and passwords never reach the answer.
"""

from __future__ import annotations

import base64
import binascii
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone, tzinfo
import email
from email.header import decode_header, make_header
from email.message import EmailMessage
from email.policy import SMTP as smtp_email_policy, default as default_email_policy
import email.utils
from html.parser import HTMLParser
import http.client
import imaplib
import ipaddress
import json
import logging
import mimetypes
import re
import smtplib
import socket
import ssl
import sys
import time
from typing import Any, Callable, Iterator
from urllib.parse import urljoin, urlsplit
import uuid
import xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo

ICLOUD_CALDAV_ROOT = "https://caldav.icloud.com/"
ICLOUD_PARTITION_HOST_RE = re.compile(r"^p[0-9]{1,5}-caldav\.icloud\.com$")

DAV_NS = "DAV:"
CALDAV_NS = "urn:ietf:params:xml:ns:caldav"

MAX_PROPFIND_BYTES = 512 * 1024
MAX_REPORT_BYTES = 4 * 1024 * 1024
MAX_MESSAGE_BYTES = 40 * 1024 * 1024  # 25 MB of files, as email writes them, and its text
MAX_FILES_BYTES = 25 * 1024 * 1024
MAX_REDIRECTS = 3
NETWORK_TIMEOUT_SECS = 15.0

UID_RE = re.compile(r"^[0-9]{1,20}$")
DATE_ONLY_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
LIST_LINE_RE = re.compile(
    r'^\((?P<flags>[^)]*)\)\s+(?P<delim>"(?:\\.|[^"\\])*"|NIL)\s+(?P<name>.+)$'
)
FLAGS_RE = re.compile(rb"FLAGS\s*\(([^)]*)\)", re.IGNORECASE)
SIZE_RE = re.compile(rb"RFC822\.SIZE\s+([0-9]+)", re.IGNORECASE)
UID_RESP_RE = re.compile(rb"UID\s+([0-9]+)", re.IGNORECASE)


class SafeToolError(Exception):
    """Error carrying a user-safe message that never includes secrets or raw traces."""


class BlockedAddressError(SafeToolError):
    """Raised when a host or resolved IP violates the network allowlist/public-IP policy."""


class RefusedError(SafeToolError):
    """The saved address and app password no longer open the account."""


class NeedsOK(Exception):
    """The owner has to say yes first. detail: what they say yes to."""

    def __init__(self, question: str, detail: str = "") -> None:
        super().__init__(question)
        self.detail = detail


# ---------- Network & URL Security ----------

_BLOCKED_V4_NETS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("192.0.2.0/24"),
    ipaddress.ip_network("198.18.0.0/15"),
    ipaddress.ip_network("198.51.100.0/24"),
    ipaddress.ip_network("203.0.113.0/24"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("240.0.0.0/4"),
)

_BLOCKED_V6_NETS = (
    ipaddress.ip_network("2001:db8::/32"),
    ipaddress.ip_network("64:ff9b::/96"),
    ipaddress.ip_network("100::/64"),
)


def is_public_ip(ip_text: str) -> bool:
    """Return True only for globally routable unicast IP addresses."""
    try:
        addr = ipaddress.ip_address(ip_text)
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if (
        not addr.is_global
        or addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
    ):
        return False
    if isinstance(addr, ipaddress.IPv4Address):
        return not any(addr in net for net in _BLOCKED_V4_NETS)
    return not any(addr in net for net in _BLOCKED_V6_NETS)


def is_allowed_icloud_host(host: str) -> bool:
    """Return True only for official Apple iCloud CalDAV hostnames."""
    norm = host.strip().lower().rstrip(".")
    return norm == "caldav.icloud.com" or bool(ICLOUD_PARTITION_HOST_RE.fullmatch(norm))


def validate_icloud_url(raw_url: str, *, allow_insecure_net: bool = False) -> str:
    """Validate that a CalDAV URL is HTTPS on an official Apple iCloud CalDAV host."""
    if not isinstance(raw_url, str) or not raw_url or len(raw_url) > 2048:
        raise BlockedAddressError("Blocked an invalid Apple Calendar URL.")
    if any(ord(ch) < 0x21 or ord(ch) > 0x7E for ch in raw_url):
        raise BlockedAddressError("Blocked an invalid Apple Calendar URL.")
    parsed = urlsplit(raw_url)
    if parsed.username is not None or parsed.password is not None or parsed.fragment:
        raise BlockedAddressError("Blocked an Apple Calendar URL with embedded credentials or fragment.")
    if not parsed.hostname:
        raise BlockedAddressError("Blocked an Apple Calendar URL without a hostname.")
    if allow_insecure_net:
        if parsed.scheme not in ("https", "http"):
            raise BlockedAddressError("Apple Calendar requires HTTPS.")
        return raw_url
    if parsed.scheme != "https":
        raise BlockedAddressError("Apple Calendar requires HTTPS.")
    try:
        port = parsed.port
    except ValueError as exc:
        raise BlockedAddressError("Blocked an Apple Calendar URL with an invalid port.") from exc
    if port is not None and port != 443:
        raise BlockedAddressError("Apple Calendar requires standard HTTPS port 443.")
    if not is_allowed_icloud_host(parsed.hostname):
        raise BlockedAddressError("Blocked a non-iCloud Apple Calendar host.")
    return raw_url


def resolve_public_ips(
    host: str,
    port: int,
    *,
    resolver: Callable[..., list[Any]] = socket.getaddrinfo,
) -> list[tuple[int, str]]:
    """Resolve host and verify every returned IP is publicly routable."""
    try:
        infos = resolver(host, port, 0, socket.SOCK_STREAM)
    except OSError as exc:
        raise SafeToolError("Could not resolve the service hostname.") from exc
    if not infos:
        raise SafeToolError("Could not resolve the service hostname.")
    results: list[tuple[int, str]] = []
    seen: set[tuple[int, str]] = set()
    for family, _socktype, _proto, _canonname, sockaddr in infos:
        ip_str = sockaddr[0]
        if not is_public_ip(ip_str):
            raise BlockedAddressError("Blocked connection to a private or non-public network address.")
        pair = (family, ip_str)
        if pair not in seen:
            seen.add(pair)
            results.append(pair)
    if not results:
        raise SafeToolError("Could not resolve the service hostname.")
    return results


def make_tls_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.check_hostname = True
    ctx.verify_mode = ssl.CERT_REQUIRED
    return ctx


def open_pinned_socket(
    host: str,
    port: int,
    *,
    timeout: float = NETWORK_TIMEOUT_SECS,
    allow_insecure_net: bool = False,
    resolver: Callable[..., list[Any]] = socket.getaddrinfo,
) -> socket.socket:
    """Connect to an address of host that was checked to be public."""
    if allow_insecure_net:
        return socket.create_connection((host, port), timeout=timeout)
    last_err: OSError | None = None
    for family, ip_str in resolve_public_ips(host, port, resolver=resolver):
        raw = socket.socket(family, socket.SOCK_STREAM)
        try:
            raw.settimeout(timeout)
            raw.connect((ip_str, port))
            return raw
        except OSError as exc:
            raw.close()
            last_err = exc
    raise last_err or SafeToolError("Could not connect to the remote service.")


def open_pinned_tls_socket(
    host: str, port: int, *, ssl_context: ssl.SSLContext | None = None, **kwargs: Any
) -> ssl.SSLSocket:
    raw = open_pinned_socket(host, port, **kwargs)
    try:
        return (ssl_context or make_tls_context()).wrap_socket(raw, server_hostname=host)
    except Exception:
        raw.close()
        raise


# ---------- Credentials ----------


@dataclass(frozen=True)
class MailServer:
    host: str
    port: int
    security: str = "tls"  # or starttls


@dataclass(frozen=True)
class EmailCredentials:
    address: str
    password: str
    imap: MailServer
    smtp: MailServer
    login: str = ""
    name: str = ""

    @property
    def user(self) -> str:
        return self.login or self.address


@dataclass(frozen=True)
class CalDAVCredentials:
    username: str
    password: str


def _saved(creds: dict[str, Any], key: str, *, optional: bool = False) -> str:
    value = str(creds.get(key) or "")
    if (not value and not optional) or len(value) > 256 or any(ord(c) < 0x20 or ord(c) == 0x7F for c in value):
        raise SafeToolError("Saved credentials are invalid. Reconnect in Integrations.")
    return value


def _saved_server(creds: dict[str, Any], kind: str) -> MailServer:
    host, port, security = (_saved(creds, f"{kind}_{k}") for k in ("host", "port", "security"))
    if not port.isdigit() or security not in ("tls", "starttls"):
        raise SafeToolError("Saved credentials are invalid. Reconnect in Integrations.")
    return MailServer(host, int(port), security)


def email_credentials(creds: dict[str, Any]) -> EmailCredentials:
    return EmailCredentials(
        address=_saved(creds, "email"),
        password=_saved(creds, "password"),
        imap=_saved_server(creds, "imap"),
        smtp=_saved_server(creds, "smtp"),
        login=_saved(creds, "login", optional=True),
        name=_saved(creds, "name", optional=True),
    )


def caldav_credentials(creds: dict[str, Any]) -> CalDAVCredentials:
    return CalDAVCredentials(username=_saved(creds, "email"), password=_saved(creds, "password"))


# ---------- Mail ----------


class _PinnedIMAP4(imaplib.IMAP4):
    """IMAP over TLS or STARTTLS, at checked public addresses only."""

    def __init__(self, server: MailServer, *, ssl_context: ssl.SSLContext | None = None, **net: Any) -> None:
        self._server, self._ctx, self._net = server, ssl_context or make_tls_context(), net
        super().__init__(host=server.host, port=server.port, timeout=NETWORK_TIMEOUT_SECS)
        if server.security == "starttls":
            try:
                self.starttls(self._ctx)
            except Exception:
                self.shutdown()
                raise

    def _create_socket(self, timeout: float | None) -> socket.socket:
        if self._server.security == "tls":
            return open_pinned_tls_socket(self.host, self.port, ssl_context=self._ctx, **self._net)
        return open_pinned_socket(self.host, self.port, **self._net)


class _PinnedSMTP(smtplib.SMTP):
    """SMTP over TLS or STARTTLS, at checked public addresses only."""

    def __init__(self, server: MailServer, *, ssl_context: ssl.SSLContext | None = None, **net: Any) -> None:
        self._server, self._ctx, self._net = server, ssl_context or make_tls_context(), net
        # The computer's own name is nobody's business.
        super().__init__(local_hostname="[127.0.0.1]", timeout=NETWORK_TIMEOUT_SECS)
        self._host = server.host
        try:
            code, _ = self.connect(server.host, server.port)
            if code != 220:
                raise smtplib.SMTPConnectError(code, "")
            if server.security == "starttls":
                self.starttls(context=self._ctx)
        except Exception:
            self.close()
            raise

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:
        if self._server.security == "tls":
            return open_pinned_tls_socket(host, port, ssl_context=self._ctx, **self._net)
        return open_pinned_socket(host, port, **self._net)


def _quote_imap_string(value: str) -> str:
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise SafeToolError("Input must not contain control characters or newlines.")
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def _validate_mailbox_name(mailbox: str) -> str:
    cleaned = (mailbox or "INBOX").strip()
    if not cleaned:
        cleaned = "INBOX"
    if len(cleaned) > 256 or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in cleaned):
        raise SafeToolError("Invalid mailbox name.")
    return cleaned


def _decode_mime_header(raw: Any) -> str:
    if raw is None:
        return ""
    text = str(raw)
    try:
        decoded = str(make_header(decode_header(text)))
    except Exception:
        decoded = text
    return " ".join(decoded.split())


def _parse_list_line(line: bytes) -> dict[str, Any] | None:
    text = line.decode("utf-8", errors="replace").strip()
    match = LIST_LINE_RE.match(text)
    if not match:
        return None
    flags = [flag for flag in match.group("flags").split() if flag]
    name = match.group("name").strip()
    if len(name) >= 2 and name.startswith('"') and name.endswith('"'):
        name = name[1:-1].replace('\\"', '"').replace("\\\\", "\\")
    return {"name": name, "flags": flags}


class _HTMLTextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if lower in ("script", "style", "head"):
            self._skip_depth += 1
        elif lower in ("br", "p", "div", "li", "tr", "h1", "h2", "h3", "h4"):
            self._parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower in ("script", "style", "head") and self._skip_depth > 0:
            self._skip_depth -= 1
        elif lower in ("p", "div", "li", "tr"):
            self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(data)

    def get_text(self) -> str:
        raw = "".join(self._parts)
        lines = [line.strip() for line in raw.splitlines()]
        collapsed: list[str] = []
        blank = False
        for line in lines:
            if not line:
                if not blank and collapsed:
                    collapsed.append("")
                blank = True
            else:
                collapsed.append(line)
                blank = False
        return "\n".join(collapsed).strip()


def _html_to_text(html_body: str) -> str:
    parser = _HTMLTextExtractor()
    parser.feed(html_body)
    parser.close()
    return parser.get_text()


def _files(msg: email.message.Message) -> list[tuple[dict[str, Any], email.message.Message]]:
    """The files a message carries, numbered from 1."""
    found: list[tuple[dict[str, Any], email.message.Message]] = []
    for part in msg.walk():
        if part.is_multipart():
            continue
        name, kind = part.get_filename(), (part.get_content_type() or "application/octet-stream").lower()
        if not name and (part.get_content_disposition() or "").lower() != "attachment" and (msg.is_multipart() or kind.startswith("text/")):
            continue
        row = {"number": len(found) + 1, "filename": _decode_mime_header(name or "attachment"), "content_type": kind,
               "size_bytes": len(part.get_payload(decode=True) or b"")}
        found.append((row, part))
    return found


def _extract_email_body(msg: email.message.Message) -> tuple[str, list[dict[str, Any]]]:
    plain_parts: list[str] = []
    html_parts: list[str] = []
    files = _files(msg)
    attachments = [row for row, _ in files]

    if msg.is_multipart():
        for part in msg.walk():
            if part.is_multipart() or any(part is f for _, f in files):
                continue
            ctype = (part.get_content_type() or "application/octet-stream").lower()
            if ctype == "text/plain":
                payload = part.get_payload(decode=True) or b""
                charset = part.get_content_charset() or "utf-8"
                plain_parts.append(payload.decode(charset, errors="replace"))
            elif ctype == "text/html":
                payload = part.get_payload(decode=True) or b""
                charset = part.get_content_charset() or "utf-8"
                html_parts.append(payload.decode(charset, errors="replace"))
    elif not files:
        ctype = (msg.get_content_type() or "text/plain").lower()
        payload = msg.get_payload(decode=True) or b""
        charset = msg.get_content_charset() or "utf-8"
        decoded = payload.decode(charset, errors="replace")
        if ctype == "text/html":
            html_parts.append(decoded)
        else:
            plain_parts.append(decoded)

    if plain_parts:
        body = "\n\n".join(p.strip() for p in plain_parts if p.strip())
    elif html_parts:
        body = _html_to_text("\n\n".join(html_parts))
    else:
        body = ""
    return body, attachments


class MailClient:
    """One mailbox. Reading is EXAMINE and BODY.PEEK only."""

    def __init__(self, creds: EmailCredentials, *, ssl_context: ssl.SSLContext | None = None, **net: Any) -> None:
        self._creds, self._ssl_context, self._net = creds, ssl_context, net

    def _guard(self, open_it: Callable[[], Any], what: str) -> Any:
        """Opens a connection, with plain words for what can go wrong."""
        try:
            return open_it()
        except SafeToolError:
            raise
        except ssl.SSLError as exc:
            raise SafeToolError(f"Could not verify the {what} server's certificate.") from exc
        except TimeoutError as exc:
            raise SafeToolError(f"The {what} server timed out. Check its name and port, or try again.") from exc
        except (OSError, imaplib.IMAP4.error, smtplib.SMTPException) as exc:
            raise SafeToolError(f"Could not connect to the {what} server. Check its name, port and security.") from exc

    def _connect(self) -> _PinnedIMAP4:
        conn = self._guard(lambda: _PinnedIMAP4(self._creds.imap, ssl_context=self._ssl_context, **self._net), "IMAP")
        try:
            if self._creds.user.isascii() and self._creds.password.isascii():
                conn.login(self._creds.user, self._creds.password)
            else:
                secret = f"\0{self._creds.user}\0{self._creds.password}".encode()
                conn.authenticate("PLAIN", lambda _: secret)
        except imaplib.IMAP4.error as exc:
            try:
                conn.logout()
            except Exception:
                pass
            # Too many connections, or a server that is down, says nothing about the password.
            busy = isinstance(exc, imaplib.IMAP4.abort) or re.search(r"\[(UNAVAILABLE|INUSE|LIMIT|SERVERBUG)\]|too many", str(exc), re.I)
            if busy:
                raise SafeToolError("The mail server is too busy to sign in now. Try again in a minute.") from exc
            raise RefusedError("The mail server refused this sign-in. Check the address and the app password in Integrations.") from exc
        except OSError as exc:
            raise SafeToolError("Connection to the mail server was interrupted.") from exc
        return conn

    def _connect_smtp(self) -> _PinnedSMTP:
        conn = self._guard(lambda: _PinnedSMTP(self._creds.smtp, ssl_context=self._ssl_context, **self._net), "SMTP")
        try:
            conn.login(self._creds.user, self._creds.password)
        except smtplib.SMTPNotSupportedError as exc:
            conn.close()
            raise SafeToolError("The SMTP server doesn't take a password. Check its name and port.") from exc
        except (smtplib.SMTPException, UnicodeError) as exc:
            conn.close()
            kind = RefusedError if isinstance(exc, smtplib.SMTPAuthenticationError) and exc.smtp_code >= 500 else SafeToolError
            raise kind("The SMTP server refused this sign-in. Check the address and the app password in Integrations.") from exc
        except OSError as exc:
            conn.close()
            raise SafeToolError("Connection to the mail server was interrupted.") from exc
        return conn

    def check(self) -> str:
        conn = self._connect()
        try:
            conn.logout()
        except Exception:
            pass
        smtp = self._connect_smtp()
        try:
            smtp.quit()
        except Exception:
            pass
        return f"Signed in to read and send as {self._creds.address}."

    def _examine(self, conn: _PinnedIMAP4, mailbox: str) -> str:
        clean = _validate_mailbox_name(mailbox)
        typ, _ = conn.select(_quote_imap_string(clean), readonly=True)
        if typ != "OK":
            raise SafeToolError("Could not open that folder. email_list_folders has their names.")
        return clean

    def list_mailboxes(self) -> list[dict[str, Any]]:
        conn = self._connect()
        try:
            typ, data = conn.list()
            if typ != "OK" or not data:
                raise SafeToolError("Could not list mailboxes.")
            out: list[dict[str, Any]] = []
            for item in data:
                if isinstance(item, bytes):
                    parsed = _parse_list_line(item)
                    if parsed:
                        out.append(parsed)
                if len(out) >= 100:
                    break
            return out
        except SafeToolError:
            raise
        except Exception as exc:
            raise SafeToolError("Could not list mailboxes from the mail server.") from exc
        finally:
            try:
                conn.logout()
            except Exception:
                pass

    def _fetch_headers_for_uids(
        self, conn: _PinnedIMAP4, uids: list[str]
    ) -> list[dict[str, Any]]:
        if not uids:
            return []
        uid_set = ",".join(uids)
        typ, data = conn.uid(
            "FETCH",
            uid_set,
            "(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER.FIELDS (DATE FROM TO SUBJECT MESSAGE-ID)])",
        )
        if typ != "OK" or not data:
            return []
        by_uid: dict[str, dict[str, Any]] = {}
        for item in data:
            if not isinstance(item, tuple) or len(item) < 2:
                continue
            meta_bytes, hdr_bytes = item[0], item[1]
            if not isinstance(meta_bytes, bytes) or not isinstance(hdr_bytes, bytes):
                continue
            uid_match = UID_RESP_RE.search(meta_bytes)
            if not uid_match:
                continue
            uid_str = uid_match.group(1).decode("ascii", errors="ignore")
            flags_match = FLAGS_RE.search(meta_bytes)
            flags_raw = flags_match.group(1).decode("ascii", errors="ignore") if flags_match else ""
            flags = [f for f in flags_raw.split() if f]
            size_match = SIZE_RE.search(meta_bytes)
            size_bytes = int(size_match.group(1)) if size_match else 0

            msg = email.message_from_bytes(hdr_bytes, policy=default_email_policy)
            by_uid[uid_str] = {
                "uid": uid_str,
                "date": _decode_mime_header(msg.get("Date")),
                "from": _decode_mime_header(msg.get("From")),
                "to": _decode_mime_header(msg.get("To")),
                "subject": _decode_mime_header(msg.get("Subject")) or "(no subject)",
                "unread": "\\Seen" not in flags,
                "size_bytes": size_bytes,
            }
        # Newest UID first
        ordered: list[dict[str, Any]] = []
        for uid_str in reversed(uids):
            if uid_str in by_uid:
                ordered.append(by_uid[uid_str])
        return ordered

    def list_recent_messages(
        self, mailbox: str = "INBOX", limit: int = 10, unread_only: bool = False
    ) -> dict[str, Any]:
        clamped = max(1, min(int(limit), 50))
        conn = self._connect()
        try:
            box = self._examine(conn, mailbox)
            criteria = "UNSEEN" if unread_only else "ALL"
            typ, data = conn.uid("SEARCH", None, criteria)
            if typ != "OK":
                raise SafeToolError("Could not search messages in this mailbox.")
            raw_uids = data[0].decode("ascii", errors="ignore").split() if data and data[0] else []
            valid_uids = [u for u in raw_uids if UID_RE.fullmatch(u)]
            selected = valid_uids[-clamped:]
            messages = self._fetch_headers_for_uids(conn, selected)
            return {
                "mailbox": box,
                "unread_only": bool(unread_only),
                "total_matching": len(valid_uids),
                "messages": messages,
            }
        except SafeToolError:
            raise
        except Exception as exc:
            raise SafeToolError("Could not list recent messages from the mail server.") from exc
        finally:
            try:
                conn.logout()
            except Exception:
                pass

    def search_messages(
        self,
        query: str = "",
        mailbox: str = "INBOX",
        limit: int = 10,
        sender: str = "",
        subject: str = "",
        since: str = "",
        before: str = "",
        unread_only: bool = False,
    ) -> dict[str, Any]:
        criteria: list[str] = []
        words: list[bytes] = []
        for key, value in (("TEXT", query), ("FROM", sender), ("SUBJECT", subject)):
            value = _one_line("The search", value)
            if len(value) > 120:
                raise SafeToolError("Search for at most 120 characters.")
            if value and not value.isascii():
                words.append(value.encode())
                if len(words) > 1:
                    raise SafeToolError("Only one of query, from and subject can have letters beyond A to Z.")
                criteria.append(key)  # its text goes last, on its own
            elif value:
                criteria[0:0] = [key, _quote_imap_string(value)]
        dates: list[str] = []
        for key, value in (("SINCE", since), ("BEFORE", before)):
            if value:
                if not DATE_ONLY_RE.fullmatch(str(value)):
                    raise SafeToolError("since and before are days, such as 2026-12-01.")
                day = _day(value)
                dates += [key, f"{day.day:02d}-{MONTHS[day.month - 1]}-{day.year}"]
        criteria = dates + (["UNSEEN"] if unread_only else []) + criteria
        if not criteria:
            raise SafeToolError("Say what to search for.")
        clamped = max(1, min(int(limit), 50))
        conn = self._connect()
        try:
            box = self._examine(conn, mailbox)
            if words:
                conn.literal = words[0]
                criteria = ["CHARSET", "UTF-8", *criteria]
            try:
                typ, data = conn.uid("SEARCH", *criteria)
            except imaplib.IMAP4.error as exc:
                raise SafeToolError("The mail server can't do this search. Try plainer words.") from exc
            if typ != "OK":
                raise SafeToolError("Search failed on the mail server.")
            raw_uids = data[0].decode("ascii", errors="ignore").split() if data and data[0] else []
            valid_uids = [u for u in raw_uids if UID_RE.fullmatch(u)]
            return {
                "mailbox": box,
                "total_matching": len(valid_uids),
                "messages": self._fetch_headers_for_uids(conn, valid_uids[-clamped:]),
            }
        except SafeToolError:
            raise
        except Exception as exc:
            raise SafeToolError("Could not search messages on the mail server.") from exc
        finally:
            try:
                conn.logout()
            except Exception:
                pass

    def read_message(
        self, uid: str, mailbox: str = "INBOX", max_chars: int = 4000
    ) -> dict[str, Any]:
        uid_str = str(uid or "").strip()
        if not UID_RE.fullmatch(uid_str):
            raise SafeToolError("Message UID must be a numeric identifier.")
        clamped_chars = max(200, min(int(max_chars), 12000))

        conn = self._connect()
        try:
            box = self._examine(conn, mailbox)
            # Check message size first to avoid pulling huge attachments into memory.
            typ, size_data = conn.uid("FETCH", uid_str, "(RFC822.SIZE FLAGS)")
            if typ != "OK" or not size_data or size_data[0] is None:
                raise SafeToolError("Message not found in this mailbox.")
            size_bytes = 0
            flags: list[str] = []
            for entry in size_data:
                blob = entry[0] if isinstance(entry, tuple) else entry
                if isinstance(blob, bytes):
                    sm = SIZE_RE.search(blob)
                    if sm:
                        size_bytes = int(sm.group(1))
                    fm = FLAGS_RE.search(blob)
                    if fm:
                        flags = [f for f in fm.group(1).decode("ascii", errors="ignore").split() if f]

            if size_bytes > MAX_MESSAGE_BYTES:
                # Fetch headers only for oversized messages.
                typ, data = conn.uid(
                    "FETCH",
                    uid_str,
                    "(BODY.PEEK[HEADER.FIELDS (DATE FROM TO CC SUBJECT MESSAGE-ID)])",
                )
                raw_msg = b""
                if typ == "OK" and data:
                    for item in data:
                        if isinstance(item, tuple) and isinstance(item[1], bytes):
                            raw_msg = item[1]
                            break
                msg = email.message_from_bytes(raw_msg, policy=default_email_policy)
                return {
                    "mailbox": box,
                    "uid": uid_str,
                    "date": _decode_mime_header(msg.get("Date")),
                    "from": _decode_mime_header(msg.get("From")),
                    "to": _decode_mime_header(msg.get("To")),
                    "cc": _decode_mime_header(msg.get("Cc")),
                    "subject": _decode_mime_header(msg.get("Subject")) or "(no subject)",
                    "unread": "\\Seen" not in flags,
                    "size_bytes": size_bytes,
                    "body": "",
                    "truncated": True,
                    "note": "This message is bigger than 40 MB, too big to open here. Only its headers were read.",
                    "attachments": [],
                }

            typ, data = conn.uid("FETCH", uid_str, "(BODY.PEEK[])")
            if typ != "OK" or not data:
                raise SafeToolError("Could not read the requested message.")
            raw_msg = b""
            for item in data:
                if isinstance(item, tuple) and len(item) >= 2 and isinstance(item[1], bytes):
                    raw_msg = item[1]
                    break
            if not raw_msg:
                raise SafeToolError("Message not found in this mailbox.")

            msg = email.message_from_bytes(raw_msg, policy=default_email_policy)
            body, attachments = _extract_email_body(msg)
            truncated = len(body) > clamped_chars
            if truncated:
                body = body[:clamped_chars].rstrip() + "\n…[truncated]"
            return {
                "mailbox": box,
                "uid": uid_str,
                "date": _decode_mime_header(msg.get("Date")),
                "from": _decode_mime_header(msg.get("From")),
                "to": _decode_mime_header(msg.get("To")),
                "cc": _decode_mime_header(msg.get("Cc")),
                "subject": _decode_mime_header(msg.get("Subject")) or "(no subject)",
                "unread": "\\Seen" not in flags,
                "size_bytes": size_bytes or len(raw_msg),
                "body": body,
                "truncated": truncated,
                "attachments": attachments,
            }
        except SafeToolError:
            raise
        except Exception as exc:
            raise SafeToolError("Could not read the requested message from the mail server.") from exc
        finally:
            try:
                conn.logout()
            except Exception:
                pass

    def attachment(self, uid: str, mailbox: str, which: Any) -> tuple[str, bytes]:
        """One file of a message: by its number or its name, or the only one."""
        uid = str(uid or "").strip()
        if not UID_RE.fullmatch(uid):
            raise SafeToolError("Message UID must be a numeric identifier.")
        conn = self._connect()
        try:
            self._examine(conn, mailbox)
            _, data = conn.uid("FETCH", uid, "(RFC822.SIZE)")
            sizes = [SIZE_RE.search(e[0] if isinstance(e, tuple) else e) for e in data or [] if e]
            if not any(sizes):
                raise SafeToolError("Message not found in this mailbox.")
            if max(int(m.group(1)) for m in sizes if m) > MAX_MESSAGE_BYTES:
                raise SafeToolError("This message is bigger than 40 MB, too big to open here. Your owner can open it in their mail app.")
            _, data = conn.uid("FETCH", uid, "(BODY.PEEK[])")
            raw = next((i[1] for i in data or [] if isinstance(i, tuple) and isinstance(i[1], bytes)), b"")
        except SafeToolError:
            raise
        except Exception as exc:
            raise SafeToolError("Could not read the requested message from the mail server.") from exc
        finally:
            try:
                conn.logout()
            except Exception:
                pass
        files = _files(email.message_from_bytes(raw, policy=default_email_policy))
        which = str(which or "").strip()
        picked = [f for f in files if which in ("", str(f[0]["number"]))] or [f for f in files if f[0]["filename"] == which]
        if not files:
            raise SafeToolError("This message has no attachments.")
        if len(picked) != 1:
            raise SafeToolError("Say which attachment by its number: " + "; ".join(f"{r['number']} is {r['filename']}" for r, _ in files[:50]))
        row, part = picked[0]
        content = part.get_payload(decode=True) or b""
        if len(content) > MAX_FILES_BYTES:
            raise SafeToolError("This attachment is bigger than 25 MB, too big to save here.")
        return row["filename"], content

    # -- sending

    def compose(self, to: Any, subject: str, body: str, cc: Any = None, bcc: Any = None, files: Any = None) -> tuple[EmailMessage, list[str]]:
        """The message, and everyone it goes to (Bcc is not in the message)."""
        to, cc, bcc = _addresses("to", to), _addresses("cc", cc), _addresses("bcc", bcc)
        if not to + cc + bcc:
            raise SafeToolError("Say who the email is for in to.")
        if len(to + cc + bcc) > 50:
            raise SafeToolError("One email can go to at most 50 people.")
        if not body.strip():
            raise SafeToolError("Write the text of the email in body.")
        if len(body) > 500_000:
            raise SafeToolError("This email is too long.")
        me = self._creds.address
        msg = EmailMessage(policy=smtp_email_policy)
        msg["From"] = email.utils.formataddr((self._creds.name, me))
        for name, people in (("To", to), ("Cc", cc)):
            if people:
                msg[name] = ", ".join(email.utils.formataddr(p) for p in people)
        msg["Subject"] = _one_line("subject", subject)
        msg["Date"] = email.utils.localtime()
        msg["Message-ID"] = email.utils.make_msgid(domain=me.rsplit("@", 1)[-1])
        msg.set_content(body.replace("\r\n", "\n"))
        for name, data in _attached(files):
            kind, how = mimetypes.guess_type(name)
            main, _, sub = (kind if kind and not how and not kind.startswith(("message/", "multipart/")) else "application/octet-stream").partition("/")
            msg.add_attachment(data, maintype=main, subtype=sub, filename=name)
        return msg, list(dict.fromkeys(address for _, address in to + cc + bcc))

    def original(self, uid: str, mailbox: str) -> tuple[EmailMessage, str]:
        """The headers of a message that is answered, and the start of its text."""
        shown = self.read_message(uid=uid, mailbox=mailbox, max_chars=12000)
        conn = self._connect()
        try:
            self._examine(conn, mailbox)
            _, data = conn.uid("FETCH", str(uid).strip(), "(BODY.PEEK[HEADER.FIELDS (DATE FROM TO CC REPLY-TO SUBJECT MESSAGE-ID REFERENCES)])")
            raw = next((i[1] for i in data or [] if isinstance(i, tuple) and isinstance(i[1], bytes)), b"")
        except SafeToolError:
            raise
        except Exception as exc:
            raise SafeToolError("Could not read the message to answer.") from exc
        finally:
            try:
                conn.logout()
            except Exception:
                pass
        return email.message_from_bytes(raw, policy=default_email_policy), shown.get("body", "")

    def compose_reply(self, uid: str, body: str, mailbox: str = "INBOX", everyone: bool = False, cc: Any = None, files: Any = None) -> tuple[EmailMessage, list[str]]:
        if not body.strip():
            raise SafeToolError("Write your answer in body.")
        old, text = self.original(uid, mailbox)
        mine = self._creds.address.lower()

        def people(*names: str) -> list[tuple[str, str]]:
            found = email.utils.getaddresses([str(v) for n in names for v in old.get_all(n, [])])
            return [(name, address) for name, address in found if "@" in address and address.lower() != mine]

        to = people("Reply-To") or people("From")
        if not to:  # their own message: answer the people it went to
            to = people("To")
        others = people("To", "Cc") if everyone else []
        known = {address.lower() for _, address in to}
        others = [p for p in dict.fromkeys(others) if p[1].lower() not in known] + _addresses("cc", cc)
        subject = _decode_mime_header(old.get("Subject"))
        if not subject.lower().startswith("re:"):
            subject = f"Re: {subject}".strip()
        said = _decode_mime_header(old.get("From"))
        when = _decode_mime_header(old.get("Date"))
        quoted = "\n".join(f"> {line}".rstrip() for line in text.splitlines())
        msg, everybody = self.compose(to, subject, f"{body.rstrip()}\n\nOn {when}, {said} wrote:\n{quoted}\n", others, files=files)
        ids = re.findall(r"<[^<>\s]{1,900}>", str(old.get("References") or "") + " " + str(old.get("Message-ID") or ""))
        answered = re.findall(r"<[^<>\s]{1,900}>", str(old.get("Message-ID") or ""))
        if answered:
            msg["In-Reply-To"] = answered[0]
            msg["References"] = " ".join(dict.fromkeys(ids[-20:]))
        return msg, everybody

    def deliver(self, msg: EmailMessage, everybody: list[str]) -> dict[str, Any]:
        conn = self._connect_smtp()
        try:
            refused = conn.send_message(msg, self._creds.address, everybody)
        except smtplib.SMTPRecipientsRefused as exc:
            raise SafeToolError("The mail server refused every address, so nothing was sent.") from exc
        except smtplib.SMTPResponseException as exc:
            if exc.smtp_code == 552:
                raise SafeToolError("The mail server says this email is too big, so nothing was sent. Send fewer or smaller files, or a link.") from exc
            raise SafeToolError(f"The mail server refused this email (code {exc.smtp_code}), so nothing was sent.") from exc
        except (OSError, smtplib.SMTPException) as exc:
            raise SafeToolError("The connection broke while sending. The email may have gone out: look in the Sent folder before trying again.") from exc
        finally:
            try:
                conn.quit()
            except Exception:
                conn.close()
        out: dict[str, Any] = {"sent": True, "from": self._creds.address, "to": [a for a in everybody if a not in refused]}
        if refused:
            out["refused"] = sorted(refused)
        if not self.save_copy(msg):
            out["note"] = "It was sent, but no copy could be put in the Sent folder. Don't send it again."
        return out

    def save_copy(self, msg: EmailMessage) -> bool:
        """Puts a sent message in the Sent folder, where Gmail does it itself."""
        if self._creds.imap.host == "imap.gmail.com":
            return True
        try:
            conn = self._connect()
            try:
                _, data = conn.list()
                boxes = [b for b in map(_parse_list_line, [d for d in data or [] if isinstance(d, bytes)]) if b]
                named = [b["name"] for b in boxes if any(f.lower() == "\\sent" for f in b["flags"])]
                usual = ("sent", "sent messages", "sent items", "sent mail", "inbox.sent")
                named += [b["name"] for b in boxes if b["name"].lower() in usual]
                if not named:
                    return False
                typ, _ = conn.append(_quote_imap_string(named[0]), "(\\Seen)", imaplib.Time2Internaldate(time.time()), msg.as_bytes())
                return typ == "OK"
            finally:
                conn.logout()
        except Exception:
            return False


def _attached(files: Any) -> list[tuple[str, bytes]]:
    """The files the server read from the agent's computer: [{name, data}]."""
    out = []
    try:
        for f in files or []:
            out.append((_one_line("The name of a file", f["name"]) or "file", base64.b64decode(f["data"], validate=True)))
    except (TypeError, KeyError, binascii.Error) as exc:
        raise SafeToolError("These attachments can't be read.") from exc
    if sum(len(data) for _, data in out) > MAX_FILES_BYTES:
        raise SafeToolError("The attachments are bigger than 25 MB together, more than an email can carry.")
    return out


def _size(n: int) -> str:
    return f"{n} bytes" if n < 1000 else f"{n / 1000:.1f} KB" if n < 1_000_000 else f"{n / 1_000_000:.1f} MB"


def _one_line(name: str, value: Any) -> str:
    text = str(value or "").strip()
    if len(text) > 900 or any(ord(c) < 0x20 or ord(c) == 0x7F for c in text):
        raise SafeToolError(f"{name} has to be one line of ordinary text.")
    return text


ADDRESS_RE = re.compile(r"^[^\s<>\"(),:;@\[\]\\]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z0-9-]{2,63}$")


def _addresses(name: str, value: Any) -> list[tuple[str, str]]:
    """People from "Ana <ana@example.com>, bo@example.com" or a list of those."""
    if not value:
        return []
    if isinstance(value, list) and all(isinstance(v, tuple) for v in value):
        found = value
    else:
        items = value if isinstance(value, list) else [value]
        found = email.utils.getaddresses([_one_line(name, item) for item in items])
    out = []
    for person, address in found:
        if not address.isascii() or not ADDRESS_RE.match(address):
            raise SafeToolError(f"{name} has something that is not an email address.")
        out.append((_one_line(name, person), address))
    return out



# ---------- Apple Calendar ----------


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPSConnection with public-IP DNS pinning and zero env-proxy leakage."""

    def __init__(
        self,
        host: str,
        port: int | None = None,
        *,
        timeout: float = NETWORK_TIMEOUT_SECS,
        context: ssl.SSLContext | None = None,
        allow_insecure_net: bool = False,
        resolver: Callable[..., list[Any]] = socket.getaddrinfo,
    ) -> None:
        self._allow_insecure_net = allow_insecure_net
        self._resolver = resolver
        self._pinned_ctx = context or make_tls_context()
        super().__init__(host, port=port, timeout=timeout, context=self._pinned_ctx)

    def connect(self) -> None:
        port = self.port or 443
        self.sock = open_pinned_tls_socket(
            self.host,
            port,
            timeout=self.timeout if self.timeout is not None else NETWORK_TIMEOUT_SECS,
            ssl_context=self._pinned_ctx,
            allow_insecure_net=self._allow_insecure_net,
            resolver=self._resolver,
        )


def _safe_parse_xml(raw: bytes) -> ET.Element:
    head = raw[:2048].lower()
    if b"<!doctype" in head or b"<!entity" in head:
        raise SafeToolError("Blocked an unsafe XML response from the calendar server.")
    try:
        return ET.fromstring(raw)
    except ET.ParseError as exc:
        raise SafeToolError("Apple Calendar returned an unreadable XML response.") from exc


def _unescape_ical_text(text: str) -> str:
    out: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n:
            nxt = text[i + 1]
            if nxt in ("n", "N"):
                out.append("\n")
            elif nxt in (",", ";", "\\"):
                out.append(nxt)
            else:
                out.append(nxt)
            i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _unfold_ical_lines(raw_ics: str) -> list[str]:
    normalized = raw_ics.replace("\r\n", "\n").replace("\r", "\n")
    unfolded: list[str] = []
    for line in normalized.split("\n"):
        if line.startswith((" ", "\t")) and unfolded:
            unfolded[-1] += line[1:]
        else:
            unfolded.append(line)
    return unfolded


class Part:
    """One BEGIN/END block. Lines it doesn't know are kept as they came."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.lines: list[tuple[str, dict[str, str], str]] = []
        self.parts: list[Part] = []

    def get(self, name: str) -> tuple[dict[str, str], str] | None:
        return next(((params, value) for n, params, value in self.lines if n == name), None)

    def text(self, name: str) -> str:
        found = self.get(name)
        return _unescape_ical_text(found[1]).strip() if found else ""

    def drop(self, *names: str) -> None:
        self.lines = [line for line in self.lines if line[0] not in names]

    def put(self, name: str, value: str, params: dict[str, str] | None = None) -> None:
        self.drop(name)
        self.lines.append((name, params or {}, value))

    def copy(self) -> Part:
        same = Part(self.name)
        same.lines, same.parts = list(self.lines), [p.copy() for p in self.parts]
        return same

    def render(self) -> str:
        out = [f"BEGIN:{self.name}"]
        for name, params, value in self.lines:
            head = name + "".join(f";{k}={v}" for k, v in params.items())
            out.append(_fold(f"{head}:{value}"))
        out += [p.render() for p in self.parts]
        return "\r\n".join([*out, f"END:{self.name}"])


ICAL_LINE_RE = re.compile(r'^([A-Za-z0-9-]+)((?:;[^=;:]+=(?:"[^"]*"|[^";:])*)*):(.*)$', re.DOTALL)
ICAL_PARAM_RE = re.compile(r';([^=;:]+)=((?:"[^"]*"|[^";:])*)')


def _fold(line: str) -> str:
    """Lines are at most 75 bytes; a continuation starts with a space."""
    out, size = [], 0
    for ch in line:
        width = len(ch.encode("utf-8"))
        if size + width > 74:
            out.append("\r\n ")
            size = 1
        out.append(ch)
        size += width
    return "".join(out)


def _escape_ical_text(text: str) -> str:
    text = "".join(c for c in str(text).replace("\r\n", "\n").replace("\r", "\n") if c in "\n\t" or ord(c) >= 0x20 and ord(c) != 0x7F)
    return text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def parse_ical(raw: str) -> Part:
    root = Part("ROOT")
    stack = [root]
    for line in _unfold_ical_lines(raw):
        found = ICAL_LINE_RE.match(line)
        if not found:
            continue
        name, params, value = found.group(1).upper(), found.group(2), found.group(3)
        if name == "BEGIN":
            part = Part(value.strip().upper())
            stack[-1].parts.append(part)
            stack.append(part)
        elif name == "END":
            if len(stack) > 1:
                stack.pop()
        else:
            stack[-1].lines.append((name, {k.upper(): v for k, v in ICAL_PARAM_RE.findall(params)}, value))
    return next((p for p in root.parts if p.name == "VCALENDAR"), root)


# -- times

Moment = date | datetime  # a day, or a time with its zone


def _day(text: Any) -> date:
    try:
        return date.fromisoformat(str(text).strip())
    except ValueError as exc:
        raise SafeToolError("Write days as 2026-12-31.") from exc


def _zone(name: Any) -> tzinfo:
    try:
        return ZoneInfo(str(name).strip())
    except Exception as exc:
        raise SafeToolError("time_zone must be a name such as America/New_York.") from exc


def _moment(text: Any, zone: tzinfo) -> Moment:
    """A day or a time from an argument; a time without an offset is in zone."""
    text = str(text or "").strip()
    if DATE_ONLY_RE.fullmatch(text):
        return _day(text)
    try:
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise SafeToolError("Write times as 2026-12-31T09:00.") from exc
    return when.replace(second=0, microsecond=0) if when.tzinfo else when.replace(tzinfo=zone, second=0, microsecond=0)


def _instant(when: Moment, zone: tzinfo) -> datetime:
    if not isinstance(when, datetime):
        when = datetime(when.year, when.month, when.day, tzinfo=zone)
    return when.astimezone(timezone.utc)


def _ical_moment(params: dict[str, str], value: str, zone: tzinfo) -> Moment:
    value = value.strip()
    try:
        if params.get("VALUE", "").upper() == "DATE" or len(value) == 8:
            return datetime.strptime(value[:8], "%Y%m%d").date()
        when = datetime.strptime(value[:15], "%Y%m%dT%H%M%S")
    except ValueError as exc:
        raise SafeToolError("This event has a time that can't be read.") from exc
    if value.endswith("Z"):
        return when.replace(tzinfo=timezone.utc)
    tzid = params.get("TZID", "").strip('"')
    if tzid:
        try:
            return when.replace(tzinfo=ZoneInfo(tzid))
        except Exception:  # a name of its own: the owner's zone is the best guess
            pass
    return when.replace(tzinfo=zone)


def _ical_length(value: str) -> timedelta:
    found = re.fullmatch(r"([+-]?)P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", value.strip())
    if not found:
        return timedelta(0)
    weeks, days, hours, minutes, seconds = (int(n or 0) for n in found.groups()[1:])
    return timedelta(weeks=weeks, days=days, hours=hours, minutes=minutes, seconds=seconds)


def _put_moment(part: Part, name: str, when: Moment) -> None:
    if not isinstance(when, datetime):
        part.put(name, when.strftime("%Y%m%d"), {"VALUE": "DATE"})
    elif isinstance(when.tzinfo, ZoneInfo) and when.tzinfo.key != "UTC":
        part.put(name, when.strftime("%Y%m%dT%H%M%S"), {"TZID": when.tzinfo.key})
    else:
        part.put(name, when.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))


def _span(event: Part, zone: tzinfo) -> tuple[Moment, Moment]:
    start = event.get("DTSTART")
    if not start:
        raise SafeToolError("This event has no start.")
    begins = _ical_moment(*start, zone)
    end, length = event.get("DTEND"), event.get("DURATION")
    if end:
        ends = _ical_moment(*end, zone)
        if isinstance(ends, datetime) == isinstance(begins, datetime):
            return begins, ends
    if length:
        return begins, begins + _ical_length(length[1])
    return begins, begins if isinstance(begins, datetime) else begins + timedelta(days=1)


def _iso(when: Moment, zone: tzinfo) -> str:
    return when.astimezone(zone).isoformat(timespec="minutes") if isinstance(when, datetime) else when.isoformat()


def _spoken(start: Moment, end: Moment, zone: tzinfo) -> str:
    if not isinstance(start, datetime):
        last = end - timedelta(days=1)
        text = f"{start:%a %b} {start.day}, {start.year}"
        return text + (f" to {last:%a %b} {last.day}, {last.year}" if last > start else "") + ", all day"
    start, end = start.astimezone(zone), end.astimezone(zone)

    def clock(t: datetime) -> str:
        return t.strftime("%I:%M %p").lstrip("0")

    text = f"{start:%a %b} {start.day}, {start.year}, {clock(start)} to "
    return text + ("" if end.date() == start.date() else f"{end:%a %b} {end.day}, ") + f"{clock(end)} ({getattr(zone, 'key', 'UTC')})"


def _timezone_part(zone: ZoneInfo, year: int) -> Part:
    """How the zone changes in a year, for calendars that don't know its name."""
    def offset(delta: timedelta) -> str:
        minutes = int(delta.total_seconds() // 60)
        return f"{'-' if minutes < 0 else '+'}{abs(minutes) // 60:02d}{abs(minutes) % 60:02d}"

    part = Part("VTIMEZONE")
    part.put("TZID", zone.key)
    changes = []
    hour = datetime(year, 1, 1, tzinfo=timezone.utc)
    before = hour.astimezone(zone)
    for _ in range(366 * 24):
        hour += timedelta(hours=1)
        after = hour.astimezone(zone)
        if after.year == year and after.utcoffset() != before.utcoffset():
            changes.append((hour, before.utcoffset(), after))
        before = after
    if len(changes) != 2:
        changes = []
        only = Part("STANDARD")
        only.put("DTSTART", "19700101T000000")
        here = offset(datetime(year, 1, 1, tzinfo=zone).utcoffset() or timedelta(0))
        only.put("TZOFFSETFROM", here)
        only.put("TZOFFSETTO", here)
        part.parts.append(only)
    for at, was, after in changes:
        change = Part("DAYLIGHT" if after.dst() else "STANDARD")
        wall = at.replace(tzinfo=None) + was  # the clock just before it changed
        week = -1 if (wall + timedelta(days=7)).month != wall.month else (wall.day - 1) // 7 + 1
        change.put("DTSTART", wall.strftime("%Y%m%dT%H%M%S"))
        change.put("TZOFFSETFROM", offset(was))
        change.put("TZOFFSETTO", offset(after.utcoffset() or timedelta(0)))
        change.put("RRULE", f"FREQ=YEARLY;BYMONTH={wall.month};BYDAY={week}{WEEKDAYS[wall.weekday()]}")
        part.parts.append(change)
    return part


# -- repeating events

WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
RULE_PARTS = {"FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST"}
MAX_STEPS = 40_000


class OddRule(Exception):
    """A repeat rule that this can't work out."""


def _rule(text: str) -> dict[str, str]:
    rule = dict(p.split("=", 1) for p in text.upper().strip().removeprefix("RRULE:").split(";") if "=" in p)
    try:
        good = (
            rule.get("FREQ") in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY")
            and rule.keys() <= RULE_PARTS
            and int(rule.get("INTERVAL", "1")) > 0
            and int(rule.get("COUNT", "1")) > 0
            and re.fullmatch(r"\d{8}(T\d{6}Z?)?", rule.get("UNTIL", "20000101"))
            and all(re.fullmatch(r"[+-]?\d{0,2}(MO|TU|WE|TH|FR|SA|SU)", d) for d in rule.get("BYDAY", "MO").split(","))
            and all(0 < abs(int(d)) <= 31 for d in rule.get("BYMONTHDAY", "1").split(","))
            and all(0 < int(m) <= 12 for m in rule.get("BYMONTH", "1").split(","))
            and all(int(n) for n in rule.get("BYSETPOS", "1").split(","))
            and rule.get("WKST", "MO") in WEEKDAYS
        )
    except ValueError:
        good = False
    if not good:
        raise OddRule(text)
    return rule


def _rule_days(rule: dict[str, str], first: date, last: date) -> Iterator[date]:
    """The days a rule falls on, from first to last, in order."""
    freq, step = rule["FREQ"], int(rule.get("INTERVAL", "1"))
    wanted = [(int(d[:-2] or 0), WEEKDAYS.index(d[-2:])) for d in rule["BYDAY"].split(",")] if "BYDAY" in rule else []
    month_days = [int(d) for d in rule["BYMONTHDAY"].split(",")] if "BYMONTHDAY" in rule else []
    months = {int(m) for m in rule["BYMONTH"].split(",")} if "BYMONTH" in rule else set()
    places = [int(n) for n in rule["BYSETPOS"].split(",")] if "BYSETPOS" in rule else []
    one = timedelta(days=1)

    def pick(begin: date, end: date, plain: Callable[[date], bool]) -> list[date]:
        """The days from begin up to end that the BY parts choose."""
        out, day = [], begin
        while day < end:
            nth, nth_last = (day - begin).days // 7 + 1, -((end - one - day).days // 7 + 1)
            month_end = (day.replace(day=1) + timedelta(days=32)).replace(day=1)
            ok = not months or day.month in months
            if month_days:
                ok = ok and (day.day in month_days or day.day - (month_end - day.replace(day=1)).days - 1 in month_days)
            if wanted:
                ok = ok and any(day.weekday() == w and n in (0, nth, nth_last) for n, w in wanted)
            if not wanted and not month_days:
                ok = ok and plain(day)
            if ok:
                out.append(day)
            day += one
        return out

    week_start = WEEKDAYS.index(rule.get("WKST", "MO"))
    for k in range(MAX_STEPS):
        if freq == "DAILY":
            begin = first + timedelta(days=k * step)
            days = pick(begin, begin + one, lambda d: True)
        elif freq == "WEEKLY":
            begin = first - timedelta(days=(first.weekday() - week_start) % 7) + timedelta(weeks=k * step)
            days = pick(begin, begin + timedelta(days=7), lambda d: d.weekday() == first.weekday())
        elif freq == "MONTHLY":
            n = first.month - 1 + k * step
            begin = date(first.year + n // 12, n % 12 + 1, 1)
            days = pick(begin, (begin + timedelta(days=32)).replace(day=1), lambda d: d.day == first.day)
        else:
            begin = date(first.year + k * step, 1, 1)
            if months and wanted:  # the second Sunday of March, not of the year
                days = []
                for m in sorted(months):
                    month = date(begin.year, m, 1)
                    days += pick(month, (month + timedelta(days=32)).replace(day=1), lambda d: True)
            else:
                days = pick(begin, date(begin.year + 1, 1, 1), lambda d: d.day == first.day and (d.month == first.month or bool(months)))
        if begin > last:
            return
        if places:
            days = sorted({days[n - 1 if n > 0 else n] for n in places if 0 < abs(n) <= len(days)})
        yield from (d for d in days if first <= d <= last)


@dataclass
class Occurrence:
    event: Part  # what it says: the series, or its own change
    start: Moment
    end: Moment
    id: str = ""  # which one of a series


def _key(when: Moment, zone: tzinfo) -> str:
    return _instant(when, zone).isoformat() if isinstance(when, datetime) else when.isoformat()


def occurrences(calendar: Part, begin: datetime, end: datetime, zone: tzinfo) -> tuple[list[Occurrence], bool]:
    """Every event between two instants, and whether a rule was too odd to follow."""
    events = [p for p in calendar.parts if p.name == "VEVENT"]
    series = [e for e in events if not e.get("RECURRENCE-ID")]
    changed: dict[str, Part] = {}
    out: list[Occurrence] = []
    odd = False

    def add(event: Part, start: Moment, stop: Moment, name: str) -> None:
        a, b = _instant(start, zone), _instant(stop, zone)
        if a < end and (b > begin or a == b and a >= begin) and event.text("STATUS").upper() != "CANCELLED":
            out.append(Occurrence(event, start, stop, name))

    for event in events:
        which = event.get("RECURRENCE-ID")
        if which:
            at = _ical_moment(*which, zone)
            changed[_key(at, zone)] = event
            add(event, *_span(event, zone), _iso(at, zone))
    for event in series:
        start, stop = _span(event, zone)
        rule_line = event.get("RRULE")
        extra = [_ical_moment(p, v, zone) for n, p, value in event.lines if n == "RDATE" and p.get("VALUE", "") != "PERIOD" for v in value.split(",") if v]
        if not rule_line and not extra:
            add(event, start, stop, "")
            continue
        gone = {_key(_ical_moment(p, v, zone), zone) for n, p, value in event.lines if n == "EXDATE" for v in value.split(",") if v}
        starts: list[Moment] = [start, *extra]
        if rule_line:
            try:
                starts += _rule_starts(_rule(rule_line[1]), start, end, zone)
            except OddRule:
                odd = True
        length = stop - start
        seen: set[str] = set()
        for at in starts:
            key = _key(at, zone)
            if key in seen or key in gone or key in changed:
                continue
            seen.add(key)
            add(event, at, at + length, _iso(at, zone))
    out.sort(key=lambda o: (_instant(o.start, zone), o.event.text("SUMMARY")))
    return out, odd


def _rule_starts(rule: dict[str, str], start: Moment, end: datetime, zone: tzinfo) -> Iterator[Moment]:
    timed = isinstance(start, datetime)
    first = start.date() if timed else start
    last = end.astimezone(start.tzinfo if timed else zone).date()
    until = rule.get("UNTIL", "")
    count = int(rule.get("COUNT", "0"))
    found = 1  # the start always counts, even where the rule itself skips it
    for day in _rule_days(rule, first, last):
        at: Moment = datetime.combine(day, start.timetz()) if timed else day
        if until:
            if timed and until.endswith("Z"):
                if at.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ") > until:
                    return
            elif (at.strftime("%Y%m%dT%H%M%S") if timed else at.strftime("%Y%m%d"))[: len(until)] > until[: 15 if timed else 8]:
                return
        if day == first:
            yield at
            continue
        if count and found >= count:
            return
        found += 1
        yield at


# -- the calendar


@dataclass(frozen=True)
class Calendar:
    id: str
    name: str
    url: str
    writable: bool = True
    default: bool = False


@dataclass
class Stored:
    """One event file as iCloud has it: an event with its changes."""

    calendar: Calendar
    url: str
    etag: str
    data: Part = field(default_factory=lambda: Part("VCALENDAR"))


class AppleCalendar:
    """iCloud over CalDAV, at Apple's own addresses only."""

    def __init__(
        self, creds: CalDAVCredentials, *, root_url: str = ICLOUD_CALDAV_ROOT, ssl_context: ssl.SSLContext | None = None,
        allow_insecure_net: bool = False, resolver: Callable[..., list[Any]] = socket.getaddrinfo,
    ) -> None:
        self._root_url = validate_icloud_url(root_url, allow_insecure_net=allow_insecure_net)
        self._ssl_context, self._allow_insecure_net, self._resolver = ssl_context, allow_insecure_net, resolver
        token = base64.b64encode(f"{creds.username}:{creds.password}".encode("utf-8")).decode("ascii")
        self._auth_header = f"Basic {token}"

    def _url(self, base: str, href: str) -> str:
        return validate_icloud_url(urljoin(base, href.strip()), allow_insecure_net=self._allow_insecure_net)

    def _request(
        self, method: str, raw_url: str, body: bytes = b"", headers: dict[str, str] | None = None, max_bytes: int = MAX_PROPFIND_BYTES,
    ) -> tuple[int, str, bytes, str]:
        """(status, final address, answer, ETag). Only reads follow a redirect."""
        write = method in ("PUT", "DELETE")
        current = self._url(raw_url, "")
        for _ in range(MAX_REDIRECTS + 1):
            parsed = urlsplit(current)
            conn = _PinnedHTTPSConnection(
                parsed.hostname or "", port=parsed.port or 443, timeout=NETWORK_TIMEOUT_SECS, context=self._ssl_context,
                allow_insecure_net=self._allow_insecure_net, resolver=self._resolver,
            )
            try:
                conn.request(method, (parsed.path or "/") + (f"?{parsed.query}" if parsed.query else ""), body=body or None, headers={
                    "Authorization": self._auth_header, "User-Agent": "AzarisCommunity-CalDAV/1.0", **(headers or {}),
                })
                resp = conn.getresponse()
                status, location, etag = resp.status, resp.getheader("Location"), resp.getheader("ETag") or ""
                payload = resp.read(max_bytes + 1)
            except SafeToolError:
                raise
            except ssl.SSLError as exc:
                raise SafeToolError("Could not verify Apple Calendar's certificate.") from exc
            except (OSError, http.client.HTTPException) as exc:
                if write:
                    raise SafeToolError("The connection to Apple Calendar broke. The change may have been made: look at the calendar before trying again.") from exc
                raise SafeToolError("Could not reach Apple Calendar. Try again.") from exc
            finally:
                conn.close()

            if status in (301, 302, 303, 307, 308) and location and not write:
                current = self._url(current, location)
                continue
            if status == 401 or status == 403 and not write:
                raise (RefusedError if status == 401 else SafeToolError)("Apple refused this sign-in. Check the Apple Account email and the app-specific password in Integrations.")
            if status == 403:
                raise SafeToolError("Apple doesn't let this event be changed: the calendar may be shared with your owner for viewing only.")
            if status == 404:
                raise SafeToolError("That event isn't there any more. Look it up again with apple_calendar_list_events.")
            if status == 412:
                raise SafeToolError("The event changed in the meantime, so nothing was done. Read it again and decide anew.")
            if status in (429, 503):
                raise SafeToolError("Apple Calendar wants fewer requests. Try again in a minute.")
            if status not in (200, 201, 204, 207):
                raise SafeToolError(f"Apple Calendar answered with HTTP {status}.")
            if len(payload) > max_bytes:
                raise SafeToolError("There is too much in this range. Ask for fewer days.")
            return status, current, payload, etag
        raise SafeToolError("Apple Calendar redirected too many times.")

    def _dav(self, method: str, url: str, body: str, depth: str = "0", max_bytes: int = MAX_PROPFIND_BYTES) -> tuple[str, ET.Element]:
        _, final, raw, _ = self._request(method, url, f'<?xml version="1.0" encoding="utf-8"?>{body}'.encode(), {
            "Content-Type": "application/xml; charset=utf-8", "Depth": depth, "Accept": "application/xml, text/xml"}, max_bytes)
        return final, _safe_parse_xml(raw)

    def _find_href(self, url: str, prop: str, space: str, what: str) -> str:
        short = "d" if space == DAV_NS else "c"
        final, root = self._dav("PROPFIND", url, f'<d:propfind xmlns:d="DAV:" xmlns:c="{CALDAV_NS}"><d:prop><{short}:{prop}/></d:prop></d:propfind>')
        for elem in root.iter(f"{{{space}}}{prop}"):
            href = (elem.findtext(f"{{{DAV_NS}}}href") or "").strip()
            if href:
                return self._url(final, href)
        raise SafeToolError(f"Could not find {what} at Apple.")

    def calendars(self) -> list[Calendar]:
        principal = self._find_href(self._root_url, "current-user-principal", DAV_NS, "this account")
        home = self._find_href(principal, "calendar-home-set", CALDAV_NS, "this account's calendars")
        final, root = self._dav("PROPFIND", home, (
            f'<d:propfind xmlns:d="DAV:" xmlns:c="{CALDAV_NS}"><d:prop><d:displayname/><d:resourcetype/><d:current-user-privilege-set/>'
            "<c:supported-calendar-component-set/><c:schedule-default-calendar-URL/></d:prop></d:propfind>"), depth="1")
        found: list[Calendar] = []
        usual = ""
        for resp in root.findall(f"{{{DAV_NS}}}response"):
            href = (resp.findtext(f"{{{DAV_NS}}}href") or "").strip()
            props = [p for s in resp.findall(f"{{{DAV_NS}}}propstat") if " 200" in (s.findtext(f"{{{DAV_NS}}}status") or " 200")
                     for p in s.findall(f"{{{DAV_NS}}}prop")]

            def prop(space: str, name: str) -> ET.Element | None:
                return next((e for p in props for e in p.findall(f"{{{space}}}{name}")), None)

            default = prop(CALDAV_NS, "schedule-default-calendar-URL")
            if default is not None:
                usual = urlsplit((default.findtext(f"{{{DAV_NS}}}href") or "").strip()).path.rstrip("/")
            kind = prop(DAV_NS, "resourcetype")
            if not href or kind is None or kind.find(f"{{{CALDAV_NS}}}calendar") is None:
                continue
            holds = prop(CALDAV_NS, "supported-calendar-component-set")
            names = {(c.get("name") or "").upper() for c in holds.iter(f"{{{CALDAV_NS}}}comp")} if holds is not None else set()
            if names and "VEVENT" not in names:
                continue  # reminders
            may = prop(DAV_NS, "current-user-privilege-set")
            rights = {e.tag.rsplit("}", 1)[-1] for e in may.iter()} if may is not None else set()
            url = self._url(final, href)
            if not url.endswith("/"):
                url += "/"
            short = urlsplit(url).path.rstrip("/").rsplit("/", 1)[-1]
            title = prop(DAV_NS, "displayname")
            found.append(Calendar(short, (title.text or "").strip() or short if title is not None else short, url,
                                  not rights or bool(rights & {"all", "write", "write-content", "bind"})))
            if len(found) >= 60:
                break
        return [Calendar(c.id, c.name, c.url, c.writable, urlsplit(c.url).path.rstrip("/") == usual) for c in found]

    def pick(self, wanted: list[str], calendars: list[Calendar] | None = None) -> list[Calendar]:
        calendars = calendars if calendars is not None else self.calendars()
        names = [str(w).strip().lower() for w in wanted if str(w).strip()]
        if not names:
            return calendars
        chosen = [c for c in calendars if c.name.lower() in names or c.id.lower() in names]
        for name in names:
            if not any(name in (c.name.lower(), c.id.lower()) for c in chosen):
                raise SafeToolError(f"There is no calendar called {name}. There are: {', '.join(c.name for c in calendars)}.")
        return chosen

    def stored(self, calendar: Calendar, begin: datetime, end: datetime) -> list[Stored]:
        window = f'start="{begin:%Y%m%dT%H%M%SZ}" end="{end:%Y%m%dT%H%M%SZ}"'
        final, root = self._dav("REPORT", calendar.url, (
            f'<c:calendar-query xmlns:d="DAV:" xmlns:c="{CALDAV_NS}"><d:prop><d:getetag/><c:calendar-data/></d:prop>'
            f'<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range {window}/>'
            "</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"), "1", MAX_REPORT_BYTES)
        out = []
        for resp in root.findall(f"{{{DAV_NS}}}response"):
            href = (resp.findtext(f"{{{DAV_NS}}}href") or "").strip()
            data = next((e.text for e in resp.iter(f"{{{CALDAV_NS}}}calendar-data") if e.text), None)
            if href and data:
                etag = next((e.text for e in resp.iter(f"{{{DAV_NS}}}getetag") if e.text), "")
                out.append(Stored(calendar, self._url(final, href), etag, parse_ical(data)))
        return out

    def open(self, event_id: Any) -> Stored:
        """An event by the ID that rows carry: calendar/file."""
        short, _, name = str(event_id or "").strip().partition("/")
        calendar = next((c for c in self.calendars() if c.id == short), None)
        if not calendar or not re.fullmatch(r"[A-Za-z0-9%._~@+=&$!*',()-]{1,400}", name) or name.strip(".") == "":
            raise SafeToolError("event_id is the event_id of a row from apple_calendar_list_events.")
        _, url, raw, etag = self._request("GET", calendar.url + name, max_bytes=MAX_REPORT_BYTES)
        return Stored(calendar, url, etag, parse_ical(raw.decode("utf-8", errors="replace")))

    def save(self, event: Stored, new: bool = False) -> None:
        self._writable(event.calendar)
        guard = {"If-None-Match": "*"} if new else {"If-Match": event.etag} if event.etag else {}
        self._request("PUT", event.url, (event.data.render() + "\r\n").encode(), {"Content-Type": "text/calendar; charset=utf-8", **guard})

    def remove(self, event: Stored) -> None:
        self._writable(event.calendar)
        self._request("DELETE", event.url, headers={"If-Match": event.etag} if event.etag else {})

    def _writable(self, calendar: Calendar) -> None:
        if not calendar.writable:
            raise SafeToolError(f"{calendar.name} is shared with your owner for viewing only.")


def _event_id(event: Stored) -> str:
    return f"{event.calendar.id}/{urlsplit(event.url).path.rsplit('/', 1)[-1]}"


def _row(event: Stored, one: Occurrence, zone: tzinfo) -> dict[str, Any]:
    timed = isinstance(one.start, datetime)
    row: dict[str, Any] = {
        "event_id": _event_id(event), "occurrence": one.id, "title": one.event.text("SUMMARY") or "(no title)",
        "start": _iso(one.start, zone), "end": _iso(one.end if timed else one.end - timedelta(days=1), zone),
        "all_day": not timed, "calendar": event.calendar.name, "location": one.event.text("LOCATION"),
        "free": one.event.text("TRANSP").upper() == "TRANSPARENT",
    }
    if one.event.text("STATUS").upper() == "TENTATIVE":
        row["tentative"] = True
    return {k: v for k, v in row.items() if v not in ("", False)}


def _window(args: dict[str, Any], zone: tzinfo) -> tuple[datetime, datetime]:
    start = _moment(args["start"], zone) if args.get("start") else datetime.now(zone).date()
    end = _moment(args["end"], zone) if args.get("end") else (start.date() if isinstance(start, datetime) else start) + timedelta(days=6)
    if not isinstance(end, datetime):
        end += timedelta(days=1)  # the last day counts
    begin, stop = _instant(start, zone), _instant(end, zone)
    if stop <= begin:
        raise SafeToolError("end must be after start.")
    if stop - begin > timedelta(days=367):
        raise SafeToolError("Ask for at most a year at a time.")
    return begin, stop


ODD_NOTE = "Some events repeat in a way that can't be worked out here; only their first date is shown."


class CalendarTools:
    """What the agent can do; a change asks the owner first."""

    def __init__(self, client: AppleCalendar, approved: bool = False) -> None:
        self.at, self.approved = client, approved

    def _ok(self, question: str, detail: str) -> None:
        if not self.approved:
            raise NeedsOK(question, detail)

    def _rows(self, wanted: list[str], begin: datetime, end: datetime, zone: tzinfo) -> tuple[list[tuple[Stored, Occurrence]], bool]:
        out, odd = [], False
        for calendar in self.at.pick(wanted):
            for event in self.at.stored(calendar, begin, end):
                found, strange = occurrences(event.data, begin, end, zone)
                odd = odd or strange
                out += [(event, one) for one in found]
        out.sort(key=lambda pair: (_instant(pair[1].start, zone), pair[1].event.text("SUMMARY")))
        return out, odd

    def list_calendars(self, args: dict[str, Any]) -> dict[str, Any]:
        return {"calendars": [{"id": c.id, "name": c.name, **({"default": True} if c.default else {}), **({} if c.writable else {"read_only": True})}
                              for c in self.at.calendars()]}

    def list_events(self, args: dict[str, Any]) -> dict[str, Any]:
        zone = _zone(args.get("time_zone"))
        begin, end = _window(args, zone)
        found, odd = self._rows([args["calendar"]] if args.get("calendar") else [], begin, end, zone)
        words = str(args.get("search") or "").strip().lower()
        if words:
            found = [(e, o) for e, o in found if any(words in o.event.text(k).lower() for k in ("SUMMARY", "LOCATION", "DESCRIPTION"))]
        limit = max(1, min(int(args.get("limit") or 200), 500))
        out: dict[str, Any] = {"events": [_row(e, o, zone) for e, o in found[:limit]]}
        if len(found) > limit:
            out["more"] = len(found) - limit
        if odd:
            out["note"] = ODD_NOTE
        return out

    def _one(self, event: Stored, which: Any, zone: tzinfo) -> tuple[Part, Occurrence]:
        """The series (or single event), and the occurrence that is meant."""
        events = [p for p in event.data.parts if p.name == "VEVENT"]
        if not events:
            raise SafeToolError("That is not an event.")
        main = next((e for e in events if not e.get("RECURRENCE-ID")), events[0])
        if not which:
            return main, Occurrence(main, *_span(main, zone))
        at = _moment(which, zone)
        begin = _instant(at, zone)
        for one in occurrences(event.data, begin - timedelta(days=400), begin + timedelta(days=400), zone)[0]:
            if one.id and _key(_moment(one.id, zone), zone) == _key(at, zone):
                return main, one
        raise SafeToolError("The event doesn't happen then. Use the occurrence of a row from apple_calendar_list_events.")

    def get_event(self, args: dict[str, Any]) -> dict[str, Any]:
        zone = _zone(args.get("time_zone"))
        event = self.at.open(args.get("event_id"))
        main, one = self._one(event, args.get("occurrence"), zone)
        out = _row(event, one, zone)
        rule = main.get("RRULE")
        people = [{"name": p.get("CN", "").strip('"'), "email": v.removeprefix("mailto:").removeprefix("MAILTO:"), "answer": p.get("PARTSTAT", "").lower()}
                  for n, p, v in one.event.lines if n == "ATTENDEE"]
        organizer = one.event.get("ORGANIZER")
        alerts = [a.text("TRIGGER") for a in one.event.parts if a.name == "VALARM" and a.text("TRIGGER")]
        more = {"notes": one.event.text("DESCRIPTION")[:8000], "url": one.event.text("URL"), "repeat_rule": rule[1] if rule else "",
                "alerts": alerts, "organizer": organizer[1].split(":", 1)[-1] if organizer else "", "invitees": people[:100]}
        return {**out, **{k: v for k, v in more.items() if v}}

    def free_busy(self, args: dict[str, Any]) -> dict[str, Any]:
        zone = _zone(args.get("time_zone"))
        begin, end = _window(args, zone)
        wanted = args.get("calendars") if isinstance(args.get("calendars"), list) else []
        found, odd = self._rows(wanted, begin, end, zone)
        busy: list[list[datetime]] = []
        for _, one in found:
            if one.event.text("TRANSP").upper() == "TRANSPARENT":
                continue
            a, b = max(_instant(one.start, zone), begin), min(_instant(one.end, zone), end)
            if a >= b:
                continue
            if busy and a <= busy[-1][1]:
                busy[-1][1] = max(busy[-1][1], b)
            else:
                busy.append([a, b])

        def clock(key: str, usual: str) -> tuple[int, int]:
            found = re.fullmatch(r"([01]?\d|2[0-4]):([0-5]\d)", str(args.get(key) or usual).strip())
            if not found:
                raise SafeToolError(f"Write {key} as 09:00.")
            return int(found.group(1)), int(found.group(2))

        opens, closes = clock("day_start", "00:00"), clock("day_end", "24:00")
        shortest = timedelta(minutes=max(1, int(args.get("min_minutes") or 30)))
        free = []
        day = begin.astimezone(zone).date()
        while _instant(day, zone) < end:
            midnight = datetime(day.year, day.month, day.day, tzinfo=zone)
            late = midnight + timedelta(days=closes[0] // 24)
            a = max(begin, midnight.replace(hour=opens[0], minute=opens[1]).astimezone(timezone.utc))
            z = min(end, late.replace(hour=closes[0] % 24, minute=closes[1]).astimezone(timezone.utc))
            if not (args.get("weekdays_only") is True and day.weekday() > 4):
                for x, y in [*busy, [z, z]]:
                    if min(x, z) - a >= shortest:
                        free.append([a, min(x, z)])
                    a = max(a, y)
            day += timedelta(days=1)

        def shown(spans: list[list[datetime]]) -> list[dict[str, str]]:
            return [{"start": _iso(a, zone), "end": _iso(b, zone)} for a, b in spans[:400]]

        return {"busy": shown(busy), "free": shown(free), **({"note": ODD_NOTE} if odd else {})}

    # -- changes

    def _fill(self, event: Part, args: dict[str, Any]) -> list[str]:
        """Writes the plain fields, and says what they are."""
        said = []
        for key, name, label in (("location", "LOCATION", "Where"), ("notes", "DESCRIPTION", "Notes"), ("url", "URL", "Link")):
            if args.get(key) is None:
                continue
            text = str(args[key]).strip()
            event.drop(name)
            if text:
                event.put(name, _escape_ical_text(text) if key != "url" else re.sub(r"\s", "", text))
            said.append(f"{label}: {text or '(removed)'}")
        if isinstance(args.get("busy"), bool):
            event.put("TRANSP", "OPAQUE" if args["busy"] else "TRANSPARENT")
            said.append(f"Shown as: {'busy' if args['busy'] else 'free'}")
        if isinstance(args.get("alert_minutes_before"), list):
            minutes = sorted({max(0, int(m)) for m in args["alert_minutes_before"]}, reverse=True)[:5]
            event.parts = [p for p in event.parts if p.name != "VALARM"]
            for m in minutes:
                alarm = Part("VALARM")
                alarm.put("ACTION", "DISPLAY")
                alarm.put("DESCRIPTION", "Reminder")
                alarm.put("TRIGGER", f"-PT{m}M" if m else "PT0S")
                event.parts.append(alarm)
            said.append("Alerts: " + (", ".join(f"{m} minutes before" for m in minutes) or "none"))
        return said

    def _times(self, args: dict[str, Any], zone: tzinfo, was: tuple[Moment, Moment] | None = None) -> tuple[Moment, Moment]:
        """The start and end an argument list asks for; was: what they are now."""
        all_day = args.get("all_day") if isinstance(args.get("all_day"), bool) else None
        start = _moment(args["start"], zone) if args.get("start") else was[0] if was else None
        if start is None:
            raise SafeToolError("Say when the event starts.")
        if all_day is None:
            all_day = not isinstance(start, datetime)
        if all_day and isinstance(start, datetime):
            start = start.astimezone(zone).date()
        if not all_day and not isinstance(start, datetime):
            raise SafeToolError("Give the start with a time, such as 2026-12-31T09:00, or set all_day.")
        if args.get("end"):
            end = _moment(args["end"], zone)
            if all_day:
                end = (end.astimezone(zone).date() if isinstance(end, datetime) else end) + timedelta(days=1)
            elif not isinstance(end, datetime):
                raise SafeToolError("Give the end with a time, such as 2026-12-31T10:00.")
        elif args.get("duration_minutes") and not all_day:
            end = start + timedelta(minutes=max(1, int(args["duration_minutes"])))
        elif was and isinstance(was[0], datetime) == isinstance(start, datetime):
            end = start + (was[1] - was[0])
        else:
            end = start + (timedelta(days=1) if all_day else timedelta(hours=1))
        if _instant(end, zone) < _instant(start, zone) or all_day and end <= start:
            raise SafeToolError("The event ends before it starts.")
        return start, end

    def _repeat(self, text: Any) -> str:
        try:
            _rule(str(text))
        except OddRule as exc:
            raise SafeToolError("repeat_rule must be an RRULE such as FREQ=WEEKLY;BYDAY=TU;COUNT=10.") from exc
        return str(text).upper().strip().removeprefix("RRULE:")

    def _stamp(self, event: Part) -> None:
        now = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        event.put("DTSTAMP", now)
        event.put("LAST-MODIFIED", now)
        number = event.text("SEQUENCE")
        event.put("SEQUENCE", str(int(number) + 1 if number.isdigit() else 0))

    def _zones(self, data: Part) -> None:
        """Adds the rules of every zone the events name and the file lacks."""
        known = {p.text("TZID") for p in data.parts if p.name == "VTIMEZONE"}
        for event in [p for p in data.parts if p.name == "VEVENT"]:
            for _, params, value in event.lines:
                zone = params.get("TZID", "").strip('"')
                if zone and zone not in known:
                    known.add(zone)
                    try:
                        data.parts.insert(0, _timezone_part(ZoneInfo(zone), int(value[:4])))
                    except Exception:
                        pass

    def create_event(self, args: dict[str, Any]) -> dict[str, Any]:
        zone = _zone(args["time_zone"]) if args.get("time_zone") or "T" in str(args.get("start")) else timezone.utc
        title = _one_line("title", args.get("title"))
        if not title:
            raise SafeToolError("Give the event a title.")
        start, end = self._times(args, zone)
        calendars = self.at.calendars()
        able = [c for c in calendars if c.writable]
        calendar = self.at.pick([args["calendar"]], calendars)[0] if args.get("calendar") else next((c for c in able if c.default), able[0] if able else None)
        if not calendar:
            raise SafeToolError("There is no calendar here that can be changed.")
        self.at._writable(calendar)
        event = Part("VEVENT")
        name = str(uuid.uuid4()).upper()
        event.put("UID", name)
        event.put("SUMMARY", _escape_ical_text(title))
        _put_moment(event, "DTSTART", start)
        _put_moment(event, "DTEND", end)
        rule = self._repeat(args["repeat_rule"]) if args.get("repeat_rule") else ""
        if rule:
            event.put("RRULE", rule)
        said = self._fill(event, args)
        self._stamp(event)
        if args.get("allow_repeat") is not True:
            at = _instant(start, zone)
            near = timedelta(minutes=10)
            for other in self.at.stored(calendar, at - near, at + near):
                for one in occurrences(other.data, at - near, at + near, zone)[0]:
                    if one.event.text("SUMMARY").lower() == title.lower() and abs(_instant(one.start, zone) - at) <= near:
                        return {"added": False, "note": "This event is already there. Set allow_repeat only if your owner wants it twice.", "event": _row(other, one, zone)}
        self._ok("Add this event?", "\n".join([f"Title: {title}", f"When: {_spoken(start, end, zone)}", *([f"Repeats: {rule}"] if rule else []), f"Calendar: {calendar.name}", *said]))
        data = Part("VCALENDAR")
        data.put("VERSION", "2.0")
        data.put("PRODID", "-//Azaris//Azaris Community//EN")
        data.put("CALSCALE", "GREGORIAN")
        data.parts.append(event)
        self._zones(data)
        made = Stored(calendar, self.at._url(calendar.url, f"{name}.ics"), "", data)
        self.at.save(made, new=True)
        return {"added": True, "event": _row(made, Occurrence(event, start, end, _iso(start, zone) if rule else ""), zone)}

    def _invited(self, event: Part) -> str:
        return "\nThis event has guests. Apple may tell them." if event.get("ATTENDEE") else ""

    def update_event(self, args: dict[str, Any]) -> dict[str, Any]:
        zone = _zone(args.get("time_zone"))
        event = self.at.open(args.get("event_id"))
        self.at._writable(event.calendar)
        which = args.get("occurrence")
        main, one = self._one(event, which, zone)
        was = (one.start, one.end)
        target = one.event
        repeats = bool(main.get("RRULE") or main.get("RDATE"))
        if which and repeats and target is main:
            target = main.copy()
            target.drop("RRULE", "RDATE", "EXDATE")
            _put_moment(target, "RECURRENCE-ID", self._as_series(main, _moment(which, zone), zone))
            _put_moment(target, "DTSTART", one.start)
            _put_moment(target, "DTEND", one.end)
            event.data.parts.append(target)
        said = []
        if args.get("title") is not None:
            title = _one_line("title", args["title"])
            if not title:
                raise SafeToolError("An event needs a title.")
            target.put("SUMMARY", _escape_ical_text(title))
            said.append(f"New title: {title}")
        moved = any(args.get(k) for k in ("start", "end", "duration_minutes")) or isinstance(args.get("all_day"), bool)
        now = was
        if moved:
            now = self._times(args, zone, was)
            if target is main and repeats:
                if isinstance(now[0], datetime) and isinstance(was[0], datetime):
                    now = (now[0].astimezone(was[0].tzinfo), now[1].astimezone(was[0].tzinfo))
                if not args.get("repeat_rule"):
                    self._move_rule(main, was[0], now[0])
                self._shift(event.data, main, was[0], now[0], zone)
            target.drop("DURATION")
            _put_moment(target, "DTSTART", now[0])
            _put_moment(target, "DTEND", now[1])
            said.append(f"New time: {_spoken(*now, zone)}")
        if args.get("repeat_rule"):
            if which:
                raise SafeToolError("repeat_rule changes the whole series: leave out occurrence.")
            if str(args["repeat_rule"]).strip().lower() == "none":
                main.drop("RRULE", "RDATE", "EXDATE")
                event.data.parts = [p for p in event.data.parts if not (p.name == "VEVENT" and p is not main)]
                said.append("Repeats: no longer")
            else:
                main.put("RRULE", self._repeat(args["repeat_rule"]))
                said.append(f"Repeats: {args['repeat_rule']}")
        said += self._fill(target, args)
        if not said:
            raise SafeToolError("Say what to change.")
        self._stamp(target)
        scope = ("Only this one of a repeating event." if which else "Every time it repeats, past ones too.") if repeats else ""
        self._ok("Change this event?", "\n".join(filter(None, [
            f"Event: {one.event.text('SUMMARY') or '(no title)'}", f"When: {_spoken(*was, zone)}", f"Calendar: {event.calendar.name}", scope, "", *said])) + self._invited(main))
        self._zones(event.data)
        self.at.save(event)
        return {"changed": True, "event": _row(event, Occurrence(target, *now, one.id), zone)}

    def _as_series(self, main: Part, at: Moment, zone: tzinfo) -> Moment:
        """An occurrence written the way its series writes its start."""
        first = _span(main, zone)[0]
        if isinstance(first, datetime) and isinstance(at, datetime):
            return at.astimezone(first.tzinfo)
        return at

    def _move_rule(self, main: Part, was: Moment, now: Moment) -> None:
        """A weekly event that moves to another weekday repeats on that one."""
        rule = main.get("RRULE")
        if not rule or (was.year, was.month, was.day) == (now.year, now.month, now.day):
            return
        parts = dict(p.split("=", 1) for p in rule[1].split(";") if "=" in p)
        for key, old, new in (("BYDAY", WEEKDAYS[was.weekday()], WEEKDAYS[now.weekday()]), ("BYMONTHDAY", str(was.day), str(now.day)), ("BYMONTH", str(was.month), str(now.month))):
            if key in parts and old != new:
                if parts[key].upper() != old:
                    raise SafeToolError("This moves a series to another day. Pass the repeat_rule it should have then, too.")
                parts[key] = new
        main.put("RRULE", ";".join(f"{k}={v}" for k, v in parts.items()))

    def _shift(self, data: Part, main: Part, was: Moment, now: Moment, zone: tzinfo) -> None:
        """A moved series takes its skipped and changed dates along."""
        others = [p for p in data.parts if p.name == "VEVENT" and p is not main]
        if isinstance(was, datetime) != isinstance(now, datetime):
            data.parts = [p for p in data.parts if p not in others]
            main.drop("EXDATE", "RDATE")
            return
        if isinstance(was, datetime):
            by = now.astimezone(was.tzinfo).replace(tzinfo=None) - was.replace(tzinfo=None)
        else:
            by = now - was
        lines = []
        for name, params, value in main.lines:
            if name in ("EXDATE", "RDATE") and params.get("VALUE") != "PERIOD":
                for v in filter(None, value.split(",")):
                    one = Part("X")
                    _put_moment(one, name, self._as_series(main, _ical_moment(params, v, zone), zone) + by)
                    lines += one.lines
            else:
                lines.append((name, params, value))
        main.lines = lines
        for other in others:
            at = other.get("RECURRENCE-ID")
            if at:
                _put_moment(other, "RECURRENCE-ID", self._as_series(main, _ical_moment(*at, zone), zone) + by)

    def delete_event(self, args: dict[str, Any]) -> dict[str, Any]:
        zone = _zone(args.get("time_zone"))
        event = self.at.open(args.get("event_id"))
        self.at._writable(event.calendar)
        which = args.get("occurrence")
        main, one = self._one(event, which, zone)
        repeats = bool(main.get("RRULE") or main.get("RDATE"))
        scope = ("Only this one of a repeating event." if which else "The whole series: every time it repeats, past ones too.") if repeats else ""
        self._ok("Delete this event? This can't be undone.", "\n".join(filter(None, [
            f"Event: {one.event.text('SUMMARY') or '(no title)'}", f"When: {_spoken(one.start, one.end, zone)}", f"Calendar: {event.calendar.name}", scope])) + self._invited(main))
        if not which or not repeats:
            self.at.remove(event)
            return {"deleted": True}
        event.data.parts = [p for p in event.data.parts if p is not one.event or p is main]
        skipped = Part("X")
        _put_moment(skipped, "EXDATE", self._as_series(main, _moment(which, zone), zone))
        main.lines += skipped.lines
        self._stamp(main)
        self.at.save(event)
        return {"deleted": True, "occurrence": which}


# ---------- Tools ----------


def A(desc: str, kind: str = "string", required: bool = False) -> dict[str, Any]:
    extra = {"items": {"type": "integer" if "minutes" in desc else "string"}} if kind == "array" else {}
    return {"type": kind, "description": desc, "_required": required, **extra}


def tool(name: str, desc: str, ask: bool = False, **fields: dict[str, Any]) -> dict[str, Any]:
    fields = {key.rstrip("_"): f for key, f in fields.items()}
    return {
        "name": name, "description": desc + (" Your owner is asked before it runs." if ask else " Read-only."),
        "inputSchema": {"type": "object", "properties": {k: {n: v for n, v in f.items() if n != "_required"} for k, f in fields.items()},
                        "required": [k for k, f in fields.items() if f["_required"]]},
        "annotations": {"readOnlyHint": not ask},
    }


FOLDER = A("The folder, as email_list_folders names it. INBOX if left out.")
MESSAGE = A("The message's uid, from email_recent or email_search. It belongs to its folder.", required=True)
FILES = A("Paths of files on your computer to attach, up to 25 MB together.", "array")
EMAIL_TOOLS = [
    tool("email_list_folders", "The mailbox's folders."),
    tool("email_recent", "The newest messages in a folder: uid, date, from, to, subject and whether it is unread. Doesn't mark anything as read.",
         folder=FOLDER, limit=A("How many, up to 50. 10 if left out.", "integer"), unread_only=A("Only unread ones.", "boolean")),
    tool("email_search", "Find messages in a folder. Whatever is given has to match.",
         query=A("Words anywhere in the message."), from_=A("Part of the sender's name or address."), subject=A("Words in the subject."),
         since=A("From this day on, such as 2026-12-01."), before=A("Before this day."), unread_only=A("Only unread ones.", "boolean"),
         folder=FOLDER, limit=A("How many, up to 50, newest first.", "integer")),
    tool("email_read", "One message's text, and its attachments by number, name and size. Doesn't mark it as read.",
         uid=MESSAGE, folder=FOLDER, max_chars=A("How much of the text, up to 12000. 4000 if left out.", "integer")),
    tool("email_save_attachment", "Save one of a message's attachments on your computer, up to 25 MB, and get its path.",
         uid=MESSAGE, folder=FOLDER, attachment=A("Its number or name from email_read. Leave it out when there is only one.")),
    tool("email_send", "Send a plain-text email from this mailbox, with files if you like.", True,
         to=A("Addresses, separated by commas.", required=True), subject=A("Subject.", required=True), body=A("The text.", required=True),
         cc=A("Addresses that get a copy."), bcc=A("Addresses that get a hidden copy."), attachments=FILES),
    tool("email_reply", "Answer a message, in its thread and with its text quoted below yours.", True,
         uid=MESSAGE, body=A("Your answer only; the quote is added.", required=True), folder=FOLDER,
         reply_all=A("true answers everyone on it.", "boolean"), cc=A("More addresses that get a copy."), attachments=FILES),
]

ZONE = A("Your owner's IANA time zone, such as America/New_York.", required=True)
EVENT = A("The event_id from apple_calendar_list_events.", required=True)
ALERTS = A("Alerts, in minutes before the start, such as [15] or [1440, 30].", "array")
CALENDAR_TOOLS = [
    tool("apple_calendar_list_calendars", "Your owner's iCloud calendars: id, name, and whether one is read-only. Reminder lists are left out."),
    tool("apple_calendar_list_events", "Events between two days, soonest first. A repeating event is listed once for each time. event_id (and occurrence, for a repeating event) is what the other tools take.",
         start=A("First day (2026-11-12) or a time; today if left out."), end=A("Last day, which counts, or a time; a week after start if left out. At most a year."),
         time_zone=ZONE, calendar=A("Only this calendar, by name or id."), search=A("Only events with this in the title, place or notes."), limit=A("Most rows, 200 if left out, up to 500.", "integer")),
    tool("apple_calendar_get_event", "One event in full: notes, link, alerts, how it repeats, and guests with their answers.",
         event_id=EVENT, occurrence=A("For a repeating event: the occurrence of its row."), time_zone=ZONE),
    tool("apple_calendar_free_busy", "When your owner is busy and free. Events shown as free don't count.",
         start=A("First day or a time; today if left out."), end=A("Last day, which counts, or a time."), time_zone=ZONE,
         calendars=A("Only these calendars, by name or id.", "array"), min_minutes=A("Shortest free time to list. 30 if left out.", "integer"),
         day_start=A("Only free time after this, such as 09:00."), day_end=A("Only free time before this, such as 17:00."), weekdays_only=A("Leave out Saturdays and Sundays.", "boolean")),
    tool("apple_calendar_create_event", "Add an event. With a time: start, and end or duration_minutes (an hour if left out). For whole days: start and end as days. It can't invite anyone.", True,
         title=A("What it is called.", required=True), start=A("2026-11-12T09:00 in time_zone, or 2026-11-12 for all day.", required=True), end=A("When it ends, or the last day."),
         duration_minutes=A("How long it lasts, instead of end.", "integer"), all_day=A("true for whole days.", "boolean"), time_zone=ZONE,
         calendar=A("Its name or id; the usual calendar if left out."), location=A("Where."), notes=A("Notes."), url=A("A link."), alert_minutes_before=ALERTS,
         busy=A("false shows the time as free.", "boolean"), repeat_rule=A("An RRULE, such as FREQ=WEEKLY;BYDAY=TU;COUNT=10."),
         allow_repeat=A("true only when your owner wants the same event a second time.", "boolean")),
    tool("apple_calendar_update_event", "Change an event. Only what you pass changes; a new start keeps its length. For a repeating event, pass occurrence to change that one only; without it the whole series changes.", True,
         event_id=EVENT, occurrence=A("Change only this one: the occurrence of its row."), time_zone=ZONE, title=A("New title."), start=A("New start."), end=A("New end, or the last day."),
         duration_minutes=A("New length, instead of end.", "integer"), all_day=A("true makes it whole days; false gives it a time, with start.", "boolean"),
         location=A("New place; empty removes it."), notes=A("New notes; empty removes them."), url=A("New link; empty removes it."), alert_minutes_before=ALERTS,
         busy=A("false shows the time as free.", "boolean"), repeat_rule=A('A new RRULE for the whole series, or "none".')),
    tool("apple_calendar_delete_event", "Delete an event. For a repeating event, pass occurrence to delete that one only; without it the whole series goes.", True,
         event_id=EVENT, occurrence=A("Delete only this one: the occurrence of its row."), time_zone=ZONE),
]


class MailTools:
    def __init__(self, client: MailClient, approved: bool = False) -> None:
        self.at, self.approved = client, approved

    def _send(self, msg: EmailMessage, everybody: list[str], question: str) -> dict[str, Any]:
        if not self.approved:
            shown = {k: _decode_mime_header(msg[k]) for k in ("From", "To", "Cc") if msg[k]}
            listed = {a.lower() for _, a in email.utils.getaddresses([str(msg[k]) for k in ("To", "Cc") if msg[k]])}
            shown |= {"Bcc": ", ".join(a for a in everybody if a.lower() not in listed), "Subject": _decode_mime_header(msg["Subject"])}
            files = [f"{row['filename']} ({_size(row['size_bytes'])})" for row, _ in _files(msg)]
            shown["Attached"] = ", ".join(files)
            shown = [f"{k}: {v}" for k, v in shown.items() if v]
            # An earlier yes to emails without files doesn't cover these.
            question = question.replace("?", " with its attachments?") if files else question
            raise NeedsOK(question, "\n".join([*shown, "", msg.get_body(("plain",)).get_content()]))
        return self.at.deliver(msg, everybody)

    def list_folders(self, a: dict[str, Any]) -> Any:
        return {"folders": self.at.list_mailboxes()}

    def recent(self, a: dict[str, Any]) -> Any:
        return self.at.list_recent_messages(a.get("folder") or "INBOX", a.get("limit") or 10, a.get("unread_only") is True)

    def search(self, a: dict[str, Any]) -> Any:
        return self.at.search_messages(a.get("query") or "", a.get("folder") or "INBOX", a.get("limit") or 10, a.get("from") or "",
                                       a.get("subject") or "", a.get("since") or "", a.get("before") or "", a.get("unread_only") is True)

    def read(self, a: dict[str, Any]) -> Any:
        return self.at.read_message(a.get("uid") or "", a.get("folder") or "INBOX", a.get("max_chars") or 4000)

    def save_attachment(self, a: dict[str, Any]) -> Any:
        return self.at.attachment(a.get("uid") or "", a.get("folder") or "INBOX", a.get("attachment"))

    def send(self, a: dict[str, Any]) -> Any:
        return self._send(*self.at.compose(a.get("to"), str(a.get("subject") or ""), str(a.get("body") or ""), a.get("cc"), a.get("bcc"), a.get("attachments")), "Send this email?")

    def reply(self, a: dict[str, Any]) -> Any:
        return self._send(*self.at.compose_reply(a.get("uid") or "", str(a.get("body") or ""), a.get("folder") or "INBOX", a.get("reply_all") is True, a.get("cc"), a.get("attachments")), "Send this reply?")


# ---------- One call ----------


def answer(cmd: str, service: str, req: dict[str, Any], **net: Any) -> dict[str, Any]:
    tools = EMAIL_TOOLS if service == "email" else CALENDAR_TOOLS
    if cmd == "tools":
        return {"ok": True, "tools": tools}
    creds, args = req.get("creds") or {}, req.get("args") or {}
    approved = req.get("approved") is True
    try:
        if service == "email":
            mail = MailClient(email_credentials(creds), **net)
            if cmd == "check":
                return {"ok": True, "message": mail.check(), "tools": tools}
            runs: Any = MailTools(mail, approved)
        else:
            calendar = AppleCalendar(caldav_credentials(creds), **net)
            if cmd == "check":
                count = len(calendar.calendars())
                return {"ok": True, "message": f"Signed in. {count} calendar{'' if count == 1 else 's'} found.", "tools": tools}
            runs = CalendarTools(calendar, approved)
        name = str(req.get("tool", ""))
        if not any(t["name"] == name for t in tools) or not isinstance(args, dict):
            raise SafeToolError("There is no such tool.")
        out = getattr(runs, name.removeprefix(service + "_"))(args)
        if name == "email_save_attachment":  # the server puts it on the agent's computer
            return {"ok": True, "file": {"name": out[0], "data": base64.b64encode(out[1]).decode()}}
        return {"ok": True, "text": json.dumps(out, ensure_ascii=False)}
    except NeedsOK as need:
        return {"ok": False, "ask": str(need), "detail": need.detail}
    except SafeToolError as error:
        return {"ok": False, "message": str(error), **({"refused": True} if isinstance(error, RefusedError) else {})}
    except (TypeError, ValueError, OverflowError):
        return {"ok": False, "message": "These arguments don't fit the tool. Check their types."}
    except Exception:  # noqa: BLE001
        return {"ok": False, "message": "The mail server didn't answer the way it should. Try again shortly." if service == "email" else "Apple Calendar didn't answer the way it should. Try again shortly."}


def main(argv: list[str]) -> int:
    logging.disable(logging.CRITICAL)  # library errors can hold what was sent
    if len(argv) != 2 or argv[0] not in ("tools", "check", "call") or argv[1] not in ("email", "apple_calendar"):
        sys.stderr.write(__doc__ or "")
        return 2
    try:
        req = json.load(sys.stdin)
    except ValueError:
        return 2
    print(json.dumps(answer(argv[0], argv[1], req if isinstance(req, dict) else {})))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
