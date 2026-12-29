#!/usr/bin/env python3
"""Offline tests for mail_calendar.py, against small IMAP, SMTP and CalDAV servers."""

from __future__ import annotations

import base64
from datetime import date
import html
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mail_calendar as mc  # noqa: E402


def _make_localhost_cert(tmpdir: Path) -> tuple[Path, Path]:
    cert = tmpdir / "cert.pem"
    key = tmpdir / "key.pem"
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-keyout",
            str(key),
            "-out",
            str(cert),
            "-days",
            "1",
            "-nodes",
            "-subj",
            "/CN=127.0.0.1",
            "-addext",
            "subjectAltName=IP:127.0.0.1,DNS:localhost",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return cert, key


class _MockIMAPServer:
    """A small IMAP server. Speaks TLS from the start, or after STARTTLS."""

    def __init__(self, cert: Path, key: Path, *, expected_user: str, expected_pass: str, starttls: bool = False) -> None:
        self.starttls, self.kept = starttls, []
        self.expected_user = expected_user
        self.expected_pass = expected_pass
        self.commands_seen: list[str] = []
        self._stop = threading.Event()
        self._ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self._ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        self._ctx.load_cert_chain(certfile=str(cert), keyfile=str(key))
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind(("127.0.0.1", 0))
        self.port = self._sock.getsockname()[1]
        self._sock.listen(5)
        self._sock.settimeout(0.2)
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self) -> None:
        while not self._stop.is_set():
            try:
                raw, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(target=self._handle_client, args=(raw,), daemon=True).start()

    def _handle_client(self, raw: socket.socket) -> None:
        if self.starttls:
            raw.sendall(b"* OK [CAPABILITY IMAP4rev1 STARTTLS LOGINDISABLED] Mock IMAP ready\r\n")
            plain = raw.makefile("rb", buffering=0)
            while line := plain.readline().decode():
                tag, cmd = line.split()[:2]
                self.commands_seen.append(f"plain {cmd}")
                if cmd == "STARTTLS":
                    raw.sendall(f"{tag} OK go\r\n".encode())
                    break
                raw.sendall(b"* CAPABILITY IMAP4rev1 STARTTLS LOGINDISABLED\r\n" + f"{tag} OK done\r\n".encode())
        try:
            conn = self._ctx.wrap_socket(raw, server_side=True)
        except Exception:
            raw.close()
            return
        with conn:
            if not self.starttls:
                conn.sendall(b"* OK [CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS] Mock IMAP ready\r\n")
            f = conn.makefile("rwb", buffering=0)
            while True:
                line = f.readline()
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").strip()
                if not text:
                    continue
                parts = text.split(" ", 2)
                if len(parts) < 2:
                    continue
                tag, cmd = parts[0], parts[1].upper()
                rest = parts[2] if len(parts) > 2 else ""
                self.commands_seen.append(f"{cmd} {rest}".strip())

                if cmd == "CAPABILITY":
                    conn.sendall(b"* CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS\r\n")
                    conn.sendall(f"{tag} OK CAPABILITY completed\r\n".encode())
                elif cmd == "LOGIN":
                    expected = f'"{self.expected_user}" "{self.expected_pass}"'
                    expected_plain = f"{self.expected_user} {self.expected_pass}"
                    if rest in (expected, expected_plain, f'{self.expected_user} "{self.expected_pass}"'):
                        conn.sendall(f"{tag} OK LOGIN completed\r\n".encode())
                    else:
                        conn.sendall(f"{tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n".encode())
                elif cmd == "LIST":
                    conn.sendall(b'* LIST (\\HasNoChildren) "/" "INBOX"\r\n')
                    conn.sendall(b'* LIST (\\HasNoChildren \\Sent) "/" "Sent Messages"\r\n')
                    conn.sendall(f"{tag} OK LIST completed\r\n".encode())
                elif cmd == "EXAMINE":
                    if "Missing" in rest:
                        conn.sendall(f"{tag} NO Mailbox does not exist\r\n".encode())
                    else:
                        conn.sendall(b"* 2 EXISTS\r\n* FLAGS (\\Seen \\Flagged)\r\n")
                        conn.sendall(f"{tag} OK [READ-ONLY] EXAMINE completed\r\n".encode())
                elif cmd == "APPEND":
                    size = int(rest.rsplit("{", 1)[1].rstrip("}"))
                    conn.sendall(b"+ go\r\n")
                    kept = b""
                    while len(kept) < size:
                        kept += f.read(size - len(kept))
                    f.readline()
                    self.kept.append((rest.split(" (")[0], kept))
                    conn.sendall(f"{tag} OK APPEND completed\r\n".encode())
                elif cmd == "SELECT":
                    # Should never be called by read-only client!
                    conn.sendall(f"{tag} BAD SELECT forbidden in read-only mode\r\n".encode())
                elif cmd == "UID":
                    upper_rest = rest.upper()
                    if upper_rest.startswith("SEARCH"):
                        if "UNSEEN" in upper_rest:
                            conn.sendall(b"* SEARCH 102\r\n")
                        elif "INVOICE" in upper_rest:
                            conn.sendall(b"* SEARCH 101\r\n")
                        else:
                            conn.sendall(b"* SEARCH 101 102\r\n")
                        conn.sendall(f"{tag} OK UID SEARCH completed\r\n".encode())
                    elif upper_rest.startswith("FETCH"):
                        if "REPLY-TO" in upper_rest:
                            head = (
                                b"Date: Fri, 19 Dec 2026 10:30:00 +0000\r\nFrom: Team <team@example.com>\r\n"
                                b"To: Alex <alex@example.com>, Bo <bo@example.com>\r\nCc: cy@example.com\r\n"
                                b"Subject: HTML Update\r\nMessage-ID: <m102@example.com>\r\nReferences: <m1@example.com>\r\n\r\n"
                            )
                            conn.sendall(f"* 2 FETCH (UID 102 BODY[HEADER.FIELDS (DATE)] {{{len(head)}}}\r\n".encode() + head + b")\r\n")
                            conn.sendall(f"{tag} OK UID FETCH completed\r\n".encode())
                        elif "HEADER.FIELDS" in upper_rest:
                            h1 = (
                                b"Date: Thu, 18 Dec 2026 09:00:00 +0000\r\n"
                                b"From: Billing <billing@example.com>\r\n"
                                b"To: user@example.com\r\n"
                                b"Subject: December Invoice\r\n\r\n"
                            )
                            h2 = (
                                b"Date: Fri, 19 Dec 2026 10:30:00 +0000\r\n"
                                b"From: Team <team@example.com>\r\n"
                                b"To: user@example.com\r\n"
                                b"Subject: =?utf-8?q?Weekly_Sync_=F0=9F=93=85?=\r\n\r\n"
                            )
                            if "101" in rest:
                                conn.sendall(
                                    f"* 1 FETCH (UID 101 FLAGS (\\Seen) RFC822.SIZE 1234 BODY[HEADER.FIELDS (DATE FROM TO SUBJECT MESSAGE-ID)] {{{len(h1)}}}\r\n".encode()
                                    + h1
                                    + b")\r\n"
                                )
                            if "102" in rest:
                                conn.sendall(
                                    f"* 2 FETCH (UID 102 FLAGS () RFC822.SIZE 2345 BODY[HEADER.FIELDS (DATE FROM TO SUBJECT MESSAGE-ID)] {{{len(h2)}}}\r\n".encode()
                                    + h2
                                    + b")\r\n"
                                )
                            conn.sendall(f"{tag} OK UID FETCH completed\r\n".encode())
                        elif "(RFC822.SIZE" in upper_rest:
                            if "999" in rest:
                                conn.sendall(f"{tag} OK UID FETCH completed\r\n".encode())
                            else:
                                conn.sendall(b"* 2 FETCH (UID 102 RFC822.SIZE 512 FLAGS ())\r\n")
                                conn.sendall(f"{tag} OK UID FETCH completed\r\n".encode())
                        elif "BODY.PEEK[]" in upper_rest:
                            raw_email = (
                                b"Date: Fri, 19 Dec 2026 10:30:00 +0000\r\n"
                                b"From: Team <team@example.com>\r\n"
                                b"To: user@example.com\r\n"
                                b"Subject: HTML Update\r\n"
                                b"MIME-Version: 1.0\r\n"
                                b'Content-Type: multipart/mixed; boundary="b1"\r\n\r\n'
                                b"--b1\r\n"
                                b"Content-Type: text/html; charset=utf-8\r\n\r\n"
                                b"<html><head><style>body{color:red}</style></head>"
                                b"<body><p>Hello <b>world</b></p><script>evil()</script></body></html>\r\n"
                                b"--b1\r\n"
                                b'Content-Type: application/pdf; name="report.pdf"\r\n'
                                b'Content-Disposition: attachment; filename="report.pdf"\r\n\r\n'
                                b"%PDF-mock\r\n"
                                b"--b1--\r\n"
                            )
                            conn.sendall(
                                f"* 2 FETCH (UID 102 BODY[] {{{len(raw_email)}}}\r\n".encode()
                                + raw_email
                                + b")\r\n"
                            )
                            conn.sendall(f"{tag} OK UID FETCH completed\r\n".encode())
                        else:
                            conn.sendall(f"{tag} BAD Unsupported FETCH\r\n".encode())
                elif cmd == "LOGOUT":
                    conn.sendall(b"* BYE Logging out\r\n")
                    conn.sendall(f"{tag} OK LOGOUT completed\r\n".encode())
                    break
                else:
                    conn.sendall(f"{tag} BAD Unsupported command\r\n".encode())

    def close(self) -> None:
        self._stop.set()
        try:
            self._sock.close()
        except OSError:
            pass
        self._thread.join(timeout=2)


class _MockSMTPServer:
    """Takes mail over TLS or STARTTLS and keeps it."""

    def __init__(self, cert: Path, key: Path, *, user: str, password: str, starttls: bool = False) -> None:
        self.kept: list[tuple[str, list[str], str]] = []
        self.seen: list[str] = []
        self.refuse_data = False
        self._login = base64.b64encode(f"\0{user}\0{password}".encode()).decode()
        self._starttls = starttls
        self._ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self._ctx.load_cert_chain(certfile=str(cert), keyfile=str(key))
        self._sock = socket.create_server(("127.0.0.1", 0))
        self.port = self._sock.getsockname()[1]
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self) -> None:
        while True:
            try:
                raw, _ = self._sock.accept()
            except OSError:
                return
            try:
                self._talk(raw if self._starttls else self._ctx.wrap_socket(raw, server_side=True), secure=not self._starttls)
            except (OSError, ssl.SSLError):
                raw.close()

    def _talk(self, conn: socket.socket, secure: bool, greet: bool = True) -> None:
        def say(text: str) -> None:
            conn.sendall(text.encode() + b"\r\n")

        if greet:
            say("220 mock")
        lines = conn.makefile("rb", buffering=0)
        sender, people, signed_in = "", [], False
        while line := lines.readline().decode().rstrip():
            verb = line.split()[0].upper()
            self.seen.append(("" if secure else "plain ") + verb)
            if verb == "EHLO":
                say("250-mock\r\n250 " + ("AUTH PLAIN" if secure else "STARTTLS"))
            elif verb == "STARTTLS":
                say("220 go")
                self._talk(self._ctx.wrap_socket(conn, server_side=True), True, greet=False)
                return
            elif verb == "AUTH":
                signed_in = secure and line.split()[2] == self._login
                say("235 ok" if signed_in else "535 no")
            elif verb == "MAIL":
                sender = line
                say("250 ok" if signed_in else "530 sign in")
            elif verb == "RCPT":
                people.append(line.split("<")[1].split(">")[0])
                say("250 ok")
            elif verb == "DATA":
                say("354 go")
                text = b""
                while not text.endswith(b"\r\n.\r\n"):
                    text += lines.readline()
                if self.refuse_data:
                    say("554 spam secret-detail")
                    continue
                self.kept.append((sender, people, text.decode()))
                say("250 ok")
            elif verb == "QUIT":
                say("221 bye")
                conn.close()
                return
            else:
                say("250 ok")

    def close(self) -> None:
        self._sock.close()


class _MockCalendarServer:
    """iCloud's CalDAV with one calendar of files, one that is shared, and reminders."""

    def __init__(self, cert: Path, key: Path, *, user: str, password: str) -> None:
        outer = self
        self.files: dict[str, str] = {}
        self.versions: dict[str, int] = {}
        self.seen: list[tuple[str, str]] = []
        self.move_to = ""
        auth = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()

        def multi(*responses: str) -> str:
            return f'<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">{"".join(responses)}</d:multistatus>'

        def response(href: str, props: str) -> str:
            return f"<d:response><d:href>{href}</d:href><d:propstat><d:prop>{props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"

        def calendar(name: str, title: str, comp: str, right: str) -> str:
            return response(f"/1001/calendars/{name}/", (
                f"<d:displayname>{title}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>"
                f"<d:current-user-privilege-set><d:privilege><d:{right}/></d:privilege></d:current-user-privilege-set>"
                f'<c:supported-calendar-component-set><c:comp name="{comp}"/></c:supported-calendar-component-set>'))

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                return

            def _say(self, status: int, body: str = "", **headers: str) -> None:
                raw = body.encode()
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _any(self) -> None:
                outer.seen.append((self.command, self.path))
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
                path = self.path
                if self.headers.get("Authorization") != auth:
                    return self._say(401)
                if outer.move_to:
                    return self._say(302, Location=outer.move_to)
                if self.command == "PROPFIND":
                    return self._say(207, {
                        "/": multi(response("/", "<d:current-user-principal><d:href>/1001/principal/</d:href></d:current-user-principal>")),
                        "/1001/principal/": multi(response(path, "<c:calendar-home-set><d:href>/1001/calendars/</d:href></c:calendar-home-set>")),
                        "/1001/calendars/": multi(
                            response(path, "<d:resourcetype><d:collection/></d:resourcetype>"),
                            response(path + "inbox/", "<d:resourcetype><c:schedule-inbox/></d:resourcetype><c:schedule-default-calendar-URL><d:href>/1001/calendars/work/</d:href></c:schedule-default-calendar-URL>"),
                            calendar("family", "Family", "VEVENT", "read"), calendar("home", "Home", "VEVENT", "write"),
                            calendar("work", "Work", "VEVENT", "write"), calendar("tasks", "Reminders", "VTODO", "write")),
                    }[path])
                if self.command == "REPORT":
                    return self._say(207, multi(*(response(p, f'<d:getetag>"{outer.versions[p]}"</d:getetag><c:calendar-data>{html.escape(t)}</c:calendar-data>')
                                                  for p, t in outer.files.items() if p.startswith(path))))
                if self.command == "PUT":
                    if self.headers.get("If-None-Match") == "*" and path in outer.files:
                        return self._say(412)
                    if "If-Match" in self.headers and self.headers["If-Match"] != f'"{outer.versions.get(path)}"':
                        return self._say(412)
                    outer.put(path, body)
                    return self._say(201)
                if path not in outer.files:
                    return self._say(404)
                if self.command == "DELETE":
                    if self.headers.get("If-Match") != f'"{outer.versions[path]}"':
                        return self._say(412)
                    del outer.files[path]
                    return self._say(204)
                return self._say(200, outer.files[path], ETag=f'"{outer.versions[path]}"')

            do_PROPFIND = do_REPORT = do_PUT = do_DELETE = do_GET = _any

        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(certfile=str(cert), keyfile=str(key))
        self._httpd.socket = ctx.wrap_socket(self._httpd.socket, server_side=True)
        threading.Thread(target=self._httpd.serve_forever, daemon=True).start()

    def put(self, path: str, text: str) -> None:
        self.files[path], self.versions[path] = text, self.versions.get(path, 0) + 1

    def writes(self) -> list[tuple[str, str]]:
        return [s for s in self.seen if s[0] in ("PUT", "DELETE")]

    def close(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()


class SecurityPolicyTests(unittest.TestCase):
    def test_public_ip_filtering(self) -> None:
        for blocked in (
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.5",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "192.0.2.1",
            "::1",
            "fe80::1",
            "fc00::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "2001:db8::1",
            "not-an-ip",
        ):
            self.assertFalse(mc.is_public_ip(blocked), f"should block {blocked}")
        for allowed in ("17.56.10.2", "1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"):
            self.assertTrue(mc.is_public_ip(allowed), f"should allow {allowed}")

    def test_icloud_url_validation(self) -> None:
        self.assertEqual(
            mc.validate_icloud_url("https://caldav.icloud.com/"),
            "https://caldav.icloud.com/",
        )
        self.assertEqual(
            mc.validate_icloud_url("https://p42-caldav.icloud.com/12345/calendars/"),
            "https://p42-caldav.icloud.com/12345/calendars/",
        )
        for bad in (
            "http://caldav.icloud.com/",
            "https://caldav.icloud.com:8443/",
            "https://evil.com/",
            "https://caldav.icloud.com.evil.com/",
            "https://user:pass@caldav.icloud.com/",
            "https://127.0.0.1/",
            "https://p42-caldav.icloud.com/#frag",
            "https://mail.icloud.com/",
            "https://caldav.icloud.com/\r\nX-Inject: 1",
        ):
            with self.assertRaises(mc.BlockedAddressError, msg=f"should block {bad}"):
                mc.validate_icloud_url(bad)

    def test_resolve_public_ips_rejects_split_horizon(self) -> None:
        def fake_resolver(host: str, port: int, family: int, socktype: int) -> list[object]:
            return [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("17.56.10.2", port)),
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port)),
            ]

        with self.assertRaises(mc.BlockedAddressError):
            mc.resolve_public_ips("imap.mail.me.com", 993, resolver=fake_resolver)

    def test_mail_servers_must_be_public(self) -> None:
        for host in ("127.0.0.1", "10.0.0.8", "169.254.169.254"):
            for kind in (mc._PinnedIMAP4, mc._PinnedSMTP):
                for security in ("tls", "starttls"):
                    with self.assertRaises(mc.BlockedAddressError):
                        kind(mc.MailServer(host, 993, security))

    def test_xml_blocks_doctype_and_entity(self) -> None:
        with self.assertRaises(mc.SafeToolError):
            mc._safe_parse_xml(b'<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><a/>')

class MailTests(unittest.TestCase):
    starttls = False

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        cert, key = _make_localhost_cert(Path(self._tmp.name))
        self.ctx = ssl.create_default_context(cafile=str(cert))
        self.imap = _MockIMAPServer(cert, key, expected_user="alex@example.com", expected_pass="app-pass-1234", starttls=self.starttls)
        self.smtp = _MockSMTPServer(cert, key, user="alex@example.com", password="app-pass-1234", starttls=self.starttls)

    def tearDown(self) -> None:
        self.imap.close()
        self.smtp.close()
        self._tmp.cleanup()

    def run_tool(self, tool: str, args: dict, approved: bool = False, cmd: str = "call", **creds: str) -> dict:
        security = "starttls" if self.starttls else "tls"
        saved = {"provider": "custom", "email": "alex@example.com", "password": "app-pass-1234", "name": "Alex Doe",
                 "imap_host": "127.0.0.1", "imap_port": str(self.imap.port), "imap_security": security,
                 "smtp_host": "127.0.0.1", "smtp_port": str(self.smtp.port), "smtp_security": security, **creds}
        out = mc.answer(cmd, "email", {"creds": saved, "tool": tool, "args": args, "approved": approved}, ssl_context=self.ctx, allow_insecure_net=True)
        self.assertNotIn(saved["password"], json.dumps(out))
        return out

    def ok(self, *args: object, **kwargs: object) -> dict:
        out = self.run_tool(*args, **kwargs)
        self.assertTrue(out["ok"], out)
        return json.loads(out["text"])

    def test_check_signs_in_to_both(self) -> None:
        out = self.run_tool("", {}, cmd="check")
        self.assertEqual((out["ok"], out["message"]), (True, "Signed in to read and send as alex@example.com."))
        self.assertIn("AUTH", self.smtp.seen)
        self.assertEqual(self.smtp.kept, [])
        if self.starttls:  # no sign-in before the connection is private
            self.assertIn("plain STARTTLS", self.smtp.seen)
            self.assertIn("plain STARTTLS", self.imap.commands_seen)
            self.assertFalse([s for s in self.smtp.seen + self.imap.commands_seen if s in ("plain AUTH", "plain LOGIN", "plain MAIL")])

    def test_a_wrong_password_is_said_plainly(self) -> None:
        out = self.run_tool("", {}, cmd="check", password="wrong-secret-pass")
        self.assertTrue(out["refused"])
        self.assertIn("refused this sign-in", out["message"])

    def test_reading(self) -> None:
        self.assertEqual([f["name"] for f in self.ok("email_list_folders", {})["folders"]], ["INBOX", "Sent Messages"])
        recent = self.ok("email_recent", {"limit": 5})
        self.assertEqual([(m["uid"], m["unread"]) for m in recent["messages"]], [("102", True), ("101", False)])
        self.assertIn("Weekly Sync", recent["messages"][0]["subject"])
        self.assertEqual([m["uid"] for m in self.ok("email_recent", {"unread_only": True})["messages"]], ["102"])
        self.assertEqual([m["uid"] for m in self.ok("email_search", {"query": "invoice", "from": "billing", "since": "2026-12-01"})["messages"]], ["101"])
        self.assertIn('UID SEARCH SINCE 01-Dec-2026 FROM "billing" TEXT "invoice"', self.imap.commands_seen)
        message = self.ok("email_read", {"uid": "102"})
        self.assertIn("Hello world", message["body"])
        self.assertNotIn("evil()", message["body"])
        self.assertEqual(message["attachments"], [{"number": 1, "filename": "report.pdf", "content_type": "application/pdf", "size_bytes": 9}])
        self.assertTrue(any(c.startswith("EXAMINE ") for c in self.imap.commands_seen))
        self.assertFalse(any(c.startswith("SELECT ") for c in self.imap.commands_seen))

    def test_sending_asks_first(self) -> None:
        mail = {"to": "Bo Lee <bo@example.com>, cy@example.com", "bcc": "di@example.com", "subject": "Lunch – Friday", "body": "Hi Bo,\n\nnoon?\n"}
        ask = self.run_tool("email_send", mail)
        self.assertEqual(ask["ask"], "Send this email?")
        self.assertEqual(ask["detail"], "From: Alex Doe <alex@example.com>\nTo: Bo Lee <bo@example.com>, cy@example.com\nBcc: di@example.com\nSubject: Lunch – Friday\n\nHi Bo,\n\nnoon?\n")
        self.assertEqual((self.smtp.kept, self.smtp.seen), ([], []))
        # A hidden copy is named even when its address stands somewhere else too.
        sneaky = self.run_tool("email_send", {"to": "aa@example.com", "bcc": "a@example.co, x@example.org", "subject": "x@example.org", "body": "hi"})
        self.assertIn("\nBcc: a@example.co, x@example.org\n", sneaky["detail"])

        done = self.ok("email_send", mail, approved=True)
        self.assertEqual(done, {"sent": True, "from": "alex@example.com", "to": ["bo@example.com", "cy@example.com", "di@example.com"]})
        (_, people, text), = self.smtp.kept
        self.assertEqual(people, ["bo@example.com", "cy@example.com", "di@example.com"])
        self.assertNotIn("di@example.com", text)
        (folder, copy), = self.imap.kept
        self.assertEqual(folder, '"Sent Messages"')
        self.assertIn(b"Subject:", copy)

    def test_saving_an_attachment(self) -> None:
        for which in ({}, {"attachment": "1"}, {"attachment": 1}, {"attachment": "report.pdf"}):
            out = self.run_tool("email_save_attachment", {"uid": "102", **which})
            self.assertEqual(out, {"ok": True, "file": {"name": "report.pdf", "data": base64.b64encode(b"%PDF-mock").decode()}})
        for bad, said in (({"uid": "102", "attachment": "2"}, "1 is report.pdf"), ({"uid": "999"}, "not found"), ({"uid": "1 BODY[]"}, "numeric")):
            out = self.run_tool("email_save_attachment", bad)
            self.assertFalse(out["ok"])
            self.assertIn(said, out["message"])
        with mock.patch.object(mc, "MAX_MESSAGE_BYTES", 100):
            self.assertIn("too big", self.run_tool("email_save_attachment", {"uid": "102"})["message"])
        self.assertFalse(any(c.startswith("SELECT ") for c in self.imap.commands_seen))

    def test_a_message_that_is_only_a_file(self) -> None:
        raw = b"Subject: Scan\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERg==\r\n"
        body, files = mc._extract_email_body(mc.email.message_from_bytes(raw, policy=mc.default_email_policy))
        self.assertEqual((body, [(f["filename"], f["size_bytes"]) for f in files]), ("", [("attachment", 4)]))

    def test_sending_files(self) -> None:
        def file(name: str, data: bytes) -> dict:
            return {"name": name, "data": base64.b64encode(data).decode()}

        blob = bytes(range(256)) * 20
        mail = {"to": "bo@example.com", "subject": "Plan", "body": "Here it is.",
                "attachments": [file("Plan – März.pdf", blob), file("notes.txt", "Grüße\n".encode()), file("old.eml", b"Subject: x\r\n\r\nhi"), file("a.tar.gz", b"zip")]}
        ask = self.run_tool("email_send", mail)
        self.assertEqual(ask["ask"], "Send this email with its attachments?")
        self.assertIn("\nAttached: Plan – März.pdf (5.1 KB), notes.txt (8 bytes), old.eml (16 bytes), a.tar.gz (3 bytes)\n\nHere it is.\n", ask["detail"])
        self.assertEqual(self.smtp.kept, [])
        self.ok("email_send", mail, approved=True)
        sent = mc.email.message_from_string(self.smtp.kept[0][2].removesuffix(".\r\n"), policy=mc.default_email_policy)
        got = [(row["filename"], row["content_type"], part.get_payload(decode=True)) for row, part in mc._files(sent)]
        self.assertEqual(got, [("Plan – März.pdf", "application/pdf", blob), ("notes.txt", "text/plain", "Grüße\n".encode()),
                               ("old.eml", "application/octet-stream", b"Subject: x\r\n\r\nhi"), ("a.tar.gz", "application/octet-stream", b"zip")])
        self.assertIn(b"notes.txt", self.imap.kept[0][1])

        self.assertEqual(self.run_tool("email_reply", {"uid": "102", "body": "Thanks!", "attachments": mail["attachments"]})["ask"], "Send this reply with its attachments?")
        for bad in (["/etc/passwd"], [{"name": "a\r\nBcc: x@example.com", "data": ""}], [{"name": "a", "data": "%%"}], [{"name": "a"}]):
            self.assertFalse(self.run_tool("email_send", {**mail, "attachments": bad}, approved=True)["ok"], bad)
        with mock.patch.object(mc, "MAX_FILES_BYTES", 100):
            self.assertIn("25 MB", self.run_tool("email_send", mail, approved=True)["message"])
        self.assertEqual(len(self.smtp.kept), 1)

    def test_a_reply_stays_in_its_thread(self) -> None:
        self.assertEqual(self.run_tool("email_reply", {"uid": "102", "body": "Thanks!"})["ask"], "Send this reply?")
        self.ok("email_reply", {"uid": "102", "body": "Thanks!"}, approved=True)
        self.ok("email_reply", {"uid": "102", "body": "Thanks all!", "reply_all": True}, approved=True)
        one, everyone = self.smtp.kept
        self.assertEqual(one[1], ["team@example.com"])
        self.assertEqual(everyone[1], ["team@example.com", "bo@example.com", "cy@example.com"])
        for line in ("Subject: Re: HTML Update", "In-Reply-To: <m102@example.com>", "References: <m1@example.com> <m102@example.com>", "Thanks!", "> Hello world"):
            self.assertIn(line, one[2])

    def test_no_header_can_be_smuggled_in(self) -> None:
        for bad in ({"to": "bo@example.com\nBcc: evil@example.com"}, {"to": "bo@example.com", "subject": "x\r\nBcc: evil@example.com"},
                    {"to": "bo"}, {"to": ""}, {"to": "bo@example.com", "cc": ["not an address"]}, {"to": ",".join(f"p{i}@example.com" for i in range(51))}):
            out = self.run_tool("email_send", {"subject": "s", "body": "b", **bad}, approved=True)
            self.assertFalse(out["ok"], bad)
        for bad in ({"folder": 'INBOX"\r\nA1 DELETE "x'}, {"folder": "Missing"}):
            self.assertFalse(self.run_tool("email_recent", bad)["ok"])
        self.assertFalse(self.run_tool("email_search", {"query": 'x"\r\nA1 STORE'})["ok"])
        self.assertEqual(self.smtp.kept, [])

    def test_a_refusal_is_not_quoted(self) -> None:
        self.smtp.refuse_data = True
        out = self.run_tool("email_send", {"to": "bo@example.com", "subject": "s", "body": "b"}, approved=True)
        self.assertEqual(out, {"ok": False, "message": "The mail server refused this email (code 554), so nothing was sent."})
        self.assertEqual(self.imap.kept, [])


class StartTLSMailTests(MailTests):
    starttls = True


NY = ZoneInfo("America/New_York")


def _event(*lines: str) -> str:
    return "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", *lines, "END:VEVENT", "END:VCALENDAR", ""])


class RepeatTests(unittest.TestCase):
    def days(self, rule: str, start: str = "20261201T090000", begin: str = "2026-12-01", end: str = "2027-12-31", *more: str) -> list[str]:
        data = mc.parse_ical(_event("UID:x", "SUMMARY:s", f"DTSTART;TZID=America/New_York:{start}", "DURATION:PT1H", f"RRULE:{rule}", *more))
        found, odd = mc.occurrences(data, mc._instant(date.fromisoformat(begin), NY), mc._instant(date.fromisoformat(end), NY), NY)
        self.assertFalse(odd)
        return [o.id for o in found]

    def test_rules(self) -> None:
        cases = {  # 2026-12-01 is a Tuesday
            "FREQ=DAILY;COUNT=3": ["2026-12-01", "2026-12-02", "2026-12-03"],
            "FREQ=DAILY;INTERVAL=10;UNTIL=20261225T000000Z": ["2026-12-01", "2026-12-11", "2026-12-21"],
            "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=4": ["2026-12-01", "2026-12-03", "2026-12-08", "2026-12-10"],
            "FREQ=WEEKLY;INTERVAL=2;COUNT=3": ["2026-12-01", "2026-12-15", "2026-12-29"],
            "FREQ=WEEKLY;BYDAY=FR;COUNT=3": ["2026-12-01", "2026-12-04", "2026-12-11"],
            "FREQ=MONTHLY;BYDAY=1TU;COUNT=3": ["2026-12-01", "2027-01-05", "2027-02-02"],
            "FREQ=MONTHLY;BYDAY=-1FR;COUNT=3": ["2026-12-01", "2026-12-25", "2027-01-29"],
            "FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3": ["2026-12-01", "2026-12-31", "2027-01-31"],
            "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1;COUNT=3": ["2026-12-01", "2027-01-01", "2027-02-01"],
            "FREQ=YEARLY;BYMONTH=3;BYDAY=2SU;UNTIL=20271231": ["2026-12-01", "2027-03-14"],
        }
        for rule, want in cases.items():
            self.assertEqual([d[:10] for d in self.days(rule)], want, rule)
        self.assertEqual([d[:10] for d in self.days("FREQ=MONTHLY;COUNT=3", "20261231T090000")], ["2026-12-31", "2027-01-31", "2027-03-31"])

    def test_the_clock_time_stays_through_a_clock_change(self) -> None:
        got = self.days("FREQ=WEEKLY", "20261020T090000", "2026-10-20", "2026-11-10")
        self.assertEqual(got, ["2026-10-20T09:00-04:00", "2026-10-27T09:00-04:00", "2026-11-03T09:00-05:00"])

    def test_skipped_and_odd(self) -> None:
        got = self.days("FREQ=DAILY;COUNT=3", "20261201T090000", "2026-12-01", "2027-01-01", "EXDATE;TZID=America/New_York:20261202T090000")
        self.assertEqual([d[:10] for d in got], ["2026-12-01", "2026-12-03"])
        data = mc.parse_ical(_event("UID:x", "DTSTART;VALUE=DATE:20261201", "RRULE:FREQ=HOURLY"))
        found, odd = mc.occurrences(data, mc._instant(date(2026, 12, 1), NY), mc._instant(date(2026, 12, 9), NY), NY)
        self.assertEqual((len(found), odd), (1, True))

    def test_lines_survive_a_round_trip(self) -> None:
        text = _event("UID:x", "SUMMARY:" + "é" * 90 + "\\, \\; x", 'ORGANIZER;CN="A: B; C":mailto:a@example.com', "X-APPLE-THING;VALUE=URI:geo:1\\,2")
        again = mc.parse_ical(mc.parse_ical(text).render())
        self.assertTrue(all(len(line.encode()) <= 75 for line in mc.parse_ical(text).render().split("\r\n")))
        self.assertEqual(again.render(), mc.parse_ical(text).render())
        self.assertEqual(again.parts[0].text("SUMMARY"), "é" * 90 + ", ; x")
        self.assertEqual(again.parts[0].get("ORGANIZER"), ({"CN": '"A: B; C"'}, "mailto:a@example.com"))

    def test_zone_rules(self) -> None:
        text = mc._timezone_part(NY, 2026).render()
        self.assertIn("BEGIN:DAYLIGHT\r\nDTSTART:20260308T020000\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0400\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", text)
        self.assertIn("BEGIN:STANDARD\r\nDTSTART:20261101T020000", text)
        self.assertIn("TZOFFSETTO:+0900", mc._timezone_part(ZoneInfo("Asia/Tokyo"), 2026).render())


class CalendarTests(unittest.TestCase):
    STANDUP = "/1001/calendars/work/standup.ics"

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        cert, key = _make_localhost_cert(Path(self._tmp.name))
        self.ctx = ssl.create_default_context(cafile=str(cert))
        self.server = _MockCalendarServer(cert, key, user="alex@example.com", password="abcd-efgh-ijkl-mnop")
        self.server.put(self.STANDUP, _event(
            "UID:standup", "SUMMARY:Standup\\, team", "DTSTART;TZID=America/New_York:20261207T090000", "DTEND;TZID=America/New_York:20261207T093000",
            "RRULE:FREQ=WEEKLY;BYDAY=MO", "LOCATION:Room A", "X-KEEP:me", "BEGIN:VALARM", "ACTION:DISPLAY", "SUMMARY:not this", "TRIGGER:-PT5M", "END:VALARM"))
        self.server.put("/1001/calendars/work/trip.ics", _event("UID:trip", "SUMMARY:Trip", "DTSTART;VALUE=DATE:20261215", "DTEND;VALUE=DATE:20261218"))
        self.server.put("/1001/calendars/family/party.ics", _event("UID:party", "SUMMARY:Party", "DTSTART:20261216T230000Z", "DTEND:20261217T010000Z", "TRANSP:TRANSPARENT"))

    def tearDown(self) -> None:
        self.server.close()
        self._tmp.cleanup()

    def run_tool(self, tool: str, approved: bool = False, cmd: str = "call", password: str = "abcd-efgh-ijkl-mnop", **args: object) -> dict:
        req = {"creds": {"email": "alex@example.com", "password": password}, "tool": f"apple_calendar_{tool}", "args": {"time_zone": "America/New_York", **args}, "approved": approved}
        out = mc.answer(cmd, "apple_calendar", req, root_url=f"https://127.0.0.1:{self.server.port}/", ssl_context=self.ctx, allow_insecure_net=True)
        self.assertNotIn(password, json.dumps(out))
        return out

    def ok(self, tool: str, **args: object) -> dict:
        out = self.run_tool(tool, **args)
        self.assertTrue(out["ok"], out)
        return json.loads(out["text"])

    def test_check(self) -> None:
        self.assertEqual(self.run_tool("", cmd="check")["message"], "Signed in. 3 calendars found.")
        self.assertIn("app-specific password", self.run_tool("", cmd="check", password="wrong-secret-pass")["message"])

    def test_never_leaves_apple(self) -> None:
        self.server.move_to = "https://evil.example.com/steal"
        strict = mc.AppleCalendar(mc.CalDAVCredentials("a@example.com", "abcd"), ssl_context=self.ctx)
        with self.assertRaises(mc.BlockedAddressError):
            strict._url("https://caldav.icloud.com/", self.server.move_to)
        with self.assertRaises(mc.BlockedAddressError):
            mc.AppleCalendar(mc.CalDAVCredentials("a@example.com", "abcd"), root_url=f"https://127.0.0.1:{self.server.port}/")

    def test_reading(self) -> None:
        self.assertEqual(self.ok("list_calendars")["calendars"], [
            {"id": "family", "name": "Family", "read_only": True}, {"id": "home", "name": "Home"}, {"id": "work", "name": "Work", "default": True}])
        rows = self.ok("list_events", start="2026-12-14", end="2026-12-21")["events"]
        self.assertEqual([(r["title"], r["start"], r["end"]) for r in rows], [
            ("Standup, team", "2026-12-14T09:00-05:00", "2026-12-14T09:30-05:00"), ("Trip", "2026-12-15", "2026-12-17"),
            ("Party", "2026-12-16T18:00-05:00", "2026-12-16T20:00-05:00"), ("Standup, team", "2026-12-21T09:00-05:00", "2026-12-21T09:30-05:00")])
        self.assertEqual((rows[0]["event_id"], rows[0]["occurrence"]), ("work/standup.ics", "2026-12-14T09:00-05:00"))
        self.assertEqual(len(self.ok("list_events", start="2026-12-14", end="2026-12-21", calendar="family")["events"]), 1)
        self.assertEqual(len(self.ok("list_events", start="2026-12-14", end="2026-12-21", search="room a")["events"]), 2)
        one = self.ok("get_event", event_id="work/standup.ics", occurrence="2026-12-21T09:00-05:00")
        self.assertEqual((one["start"], one["repeat_rule"], one["alerts"]), ("2026-12-21T09:00-05:00", "FREQ=WEEKLY;BYDAY=MO", ["-PT5M"]))
        for bad in ("../../1002/x.ics", "work/../x", "nope/x.ics", "work/", ""):
            self.assertFalse(self.run_tool("get_event", event_id=bad)["ok"], bad)
        self.assertEqual({m for m, _ in self.server.seen}, {"PROPFIND", "REPORT", "GET"})

    def test_free_time(self) -> None:
        out = self.ok("free_busy", start="2026-12-14", end="2026-12-16", day_start="08:00", day_end="17:00")
        self.assertEqual(out["busy"], [{"start": "2026-12-14T09:00-05:00", "end": "2026-12-14T09:30-05:00"}, {"start": "2026-12-15T00:00-05:00", "end": "2026-12-17T00:00-05:00"}])
        self.assertEqual(out["free"], [{"start": "2026-12-14T08:00-05:00", "end": "2026-12-14T09:00-05:00"}, {"start": "2026-12-14T09:30-05:00", "end": "2026-12-14T17:00-05:00"}])

    def test_adding(self) -> None:
        event = {"title": "Dentist; bring card", "start": "2026-12-18T15:00", "duration_minutes": 45, "location": "Main St, 4", "alert_minutes_before": [30]}
        ask = self.run_tool("create_event", **event)
        self.assertEqual(ask["ask"], "Add this event?")
        self.assertEqual(ask["detail"], "Title: Dentist; bring card\nWhen: Fri Dec 18, 2026, 3:00 PM to 3:45 PM (America/New_York)\nCalendar: Work\nWhere: Main St, 4\nAlerts: 30 minutes before")
        self.assertEqual(self.server.writes(), [])
        done = self.ok("create_event", approved=True, **event)
        self.assertTrue(done["added"])
        (_, path), = self.server.writes()
        text = self.server.files[path]
        for line in ("SUMMARY:Dentist\\; bring card", "DTSTART;TZID=America/New_York:20261218T150000", "DTEND;TZID=America/New_York:20261218T154500", "BEGIN:VTIMEZONE", "TRIGGER:-PT30M"):
            self.assertIn(line, text)
        self.assertEqual(self.ok("get_event", event_id=done["event"]["event_id"])["title"], "Dentist; bring card")
        self.assertFalse(self.ok("create_event", approved=True, **event)["added"])  # once is enough
        self.assertIn("viewing only", self.run_tool("create_event", approved=True, calendar="Family", **event)["message"])
        for bad in ({"start": "2026-12-18T15:00", "end": "2026-12-18T14:00"}, {"start": "soon"}, {"start": "2026-12-18", "repeat_rule": "FREQ=SOMETIMES"}, {"start": "2026-12-18", "alert_minutes_before": ["x"]}):
            self.assertFalse(self.run_tool("create_event", approved=True, title="x", **bad)["ok"], bad)
        self.assertEqual(len(self.server.writes()), 1)

    def test_all_day(self) -> None:
        done = self.ok("create_event", approved=True, title="Fair", start="2026-12-28", end="2026-12-29", calendar="home")
        self.assertEqual((done["event"]["start"], done["event"]["end"], done["event"]["all_day"]), ("2026-12-28", "2026-12-29", True))
        self.assertIn("DTEND;VALUE=DATE:20261230", self.server.files[self.server.writes()[0][1]])

    def test_changing_one_of_a_series(self) -> None:
        change = {"event_id": "work/standup.ics", "occurrence": "2026-12-21T09:00-05:00", "start": "2026-12-21T11:00"}
        ask = self.run_tool("update_event", **change)
        self.assertEqual(ask["ask"], "Change this event?")
        self.assertIn("Only this one of a repeating event.", ask["detail"])
        self.assertIn("New time: Mon Dec 21, 2026, 11:00 AM to 11:30 AM", ask["detail"])
        self.ok("update_event", approved=True, **change)
        rows = self.ok("list_events", start="2026-12-14", end="2026-12-29", search="standup")["events"]
        self.assertEqual([r["start"][:16] for r in rows], ["2026-12-14T09:00", "2026-12-21T11:00", "2026-12-28T09:00"])
        self.assertEqual(rows[1]["occurrence"], "2026-12-21T09:00-05:00")
        self.ok("update_event", approved=True, event_id="work/standup.ics", occurrence="2026-12-21T09:00-05:00", title="Moved")
        self.ok("delete_event", approved=True, event_id="work/standup.ics", occurrence="2026-12-21T09:00-05:00")
        self.ok("delete_event", approved=True, event_id="work/standup.ics", occurrence="2026-12-28T09:00-05:00")
        rows = self.ok("list_events", start="2026-12-14", end="2027-01-04", calendar="work")["events"]
        self.assertEqual([r["start"][:10] for r in rows], ["2026-12-14", "2026-12-15", "2027-01-04"])

    def test_changing_a_series(self) -> None:
        self.ok("delete_event", approved=True, event_id="work/standup.ics", occurrence="2026-12-21T09:00-05:00")
        change = {"event_id": "work/standup.ics", "start": "2026-12-08T10:00", "notes": "Bring notes"}
        self.assertIn("Every time it repeats", self.run_tool("update_event", **change)["detail"])
        self.ok("update_event", approved=True, **change)
        text = self.server.files[self.STANDUP]
        for line in ("RRULE:FREQ=WEEKLY;BYDAY=TU", "EXDATE;TZID=America/New_York:20261222T100000", "X-KEEP:me", "DESCRIPTION:Bring notes", "DTEND;TZID=America/New_York:20261208T103000"):
            self.assertIn(line, text)
        self.assertNotIn("DESCRIPTION", text.split("BEGIN:VALARM")[1])

    def test_deleting(self) -> None:
        ask = self.run_tool("delete_event", event_id="work/standup.ics")
        self.assertIn("The whole series", ask["detail"])
        self.assertIn("can't be undone", ask["ask"])
        self.assertEqual(self.server.writes(), [])
        self.assertIn("viewing only", self.run_tool("delete_event", approved=True, event_id="family/party.ics")["message"])
        self.ok("delete_event", approved=True, event_id="work/standup.ics")
        self.assertEqual(self.server.writes(), [("DELETE", self.STANDUP)])

    def test_a_change_meanwhile_is_not_overwritten(self) -> None:
        real = mc.AppleCalendar.open

        def slow(self_, event_id):
            event = real(self_, event_id)
            self.server.put(self.STANDUP, self.server.files[self.STANDUP])
            return event

        with mock.patch.object(mc.AppleCalendar, "open", slow):
            self.assertIn("changed in the meantime", self.run_tool("update_event", approved=True, event_id="work/standup.ics", title="x")["message"])


class ProtocolTests(unittest.TestCase):
    def test_one_call_per_run(self) -> None:
        script = str(Path(__file__).resolve().parent / "mail_calendar.py")

        def run(*args: str, stdin: str = "{}") -> subprocess.CompletedProcess:
            return subprocess.run([sys.executable, "-I", "-B", script, *args], input=stdin, capture_output=True, text=True, timeout=30)

        for service, count in (("email", 7), ("apple_calendar", 7)):
            tools = json.loads(run("tools", service).stdout)["tools"]
            self.assertEqual(len(tools), count)
            for t in tools:
                asks = "asked before it runs" in t["description"]
                self.assertEqual(t["annotations"]["readOnlyHint"], not asks)
                self.assertTrue(t["name"].startswith(service + "_"))
        self.assertEqual(json.loads(run("call", "email", stdin='{"tool": "email_send", "approved": true}').stdout)["ok"], False)
        self.assertEqual(run("call", "slack").returncode, 2)
        self.assertEqual(run("call", "email", stdin="nope").returncode, 2)


if __name__ == "__main__":
    unittest.main()
