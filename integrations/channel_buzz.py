#!/usr/bin/env python3
"""Buzz channel bridge for Azaris Community (supervised by the Go service).

Protocol (newline-delimited JSON):
  stdin, first line : {"channel":"buzz","token":"<nsec|hex>","address":"https://<community>.communities.buzz.xyz",
                       "places":["<channel UUID>", ...]}   no places means every channel the agent is in
  stdout            : {"type":"ready"} once, after the identity is authenticated and the channels are readable
                      {"type":"error","code":"auth"|"connection"|"permissions"} then exit (Go retries)
                      {"type":"message", ...} for each live message from a person: the fields of channelEvent
                      in services/local/channel_session.go. Go decides whether it gets an answer.
  stdin, later lines: {"id":"r1","op":"send","place":"<channel UUID>"|"dm:<hex key>","replyTo":"<event id>",
                       "text":"...","file":{"name":"...","data":"<base64>"}}
                      {"id":"r2","op":"fetch","url":"<relay media URL>"}
                      {"id":"r3","op":"places","places":["<channel UUID>", ...]}   listen in these from now on
  stdout            : {"type":"answer","id":"r1","code":"","event":"<event id>"} or "data":"<base64>" for fetch;
                      code is "" when it worked, or refused, connection or missing

Relay I/O goes through Block's official ``buzz`` CLI (github.com/block/buzz, crates/buzz-cli), the same
binary the Hermes Buzz platform plugin drives. The CLI does all Nostr signing with the ``nostr`` crate;
this file holds no cryptography. The private key reaches the CLI through its environment only and is
never written to stdout, stderr or disk. Message content is never logged.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import ipaddress
import json
import os
import re
import shutil
import signal
import socket
import sys
import tempfile
import time
from collections import OrderedDict
from typing import Any, Awaitable, Callable, Optional
from urllib.parse import urlsplit

ALLOWED_RELAY_SUFFIX = ".communities.buzz.xyz"
CHAT_KIND = 9
POLL_INTERVAL = 3.0
FETCH_LIMIT = 50
CLI_TIMEOUT = 45.0
MAX_POLL_FAILURES = 10  # consecutive transient failures (~30 s+) before reporting a connection error
CLOCK_SKEW = 120  # seconds an event may predate startup and still count as live
SEEN_CAP = 2000
WATCH_CAP = 60  # channels and private chats followed at once
POLLS_AT_ONCE = 6
DISCOVERY_INTERVAL = 30.0
FILE_LIMIT = 20 * 1024 * 1024
STDIN_LINE_LIMIT = 32 * 1024 * 1024  # a request may hold a whole file
MAX_INBOUND_CHARS = 100_000
SHUTDOWN_GRACE = 20.0
REPLY_RETRY_DELAY = 2.0

EXIT_USER, EXIT_NETWORK, EXIT_AUTH = 1, 2, 3

_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_HEX64_RE = re.compile(r"[0-9a-f]{64}")
_LABEL_RE = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
# Unresolved "@token" prose fails the CLI's mention preflight; Buzz p-tags whitespace-prefixed @tokens, so a
# zero-width space after "@" keeps the text readable without tagging anyone (same approach as the plugin).
_AT_TOKEN_RE = re.compile(r"(?<!\S)@(?=\S)")
_ZWSP = "​"


class BridgeError(Exception):
    def __init__(self, code: str, reason: str):
        super().__init__(reason)
        self.code = code
        self.reason = reason


def log(reason: str) -> None:
    """Operational notes only: never secrets, never message content."""
    print(f"buzz: {reason}", file=sys.stderr, flush=True)


# ── configuration ─────────────────────────────────────────────────────────────

def _bech32_decode_npub(value: str) -> Optional[str]:
    """BIP-173 decode of an ``npub1…`` public identifier to lowercase hex (an encoding, not a key operation)."""
    if value.lower() != value and value.upper() != value:
        return None
    value = value.lower()
    sep = value.rfind("1")
    if value[:sep] != "npub" or len(value) - sep - 1 < 7:
        return None
    try:
        data = [_BECH32.index(c) for c in value[sep + 1:]]
    except ValueError:
        return None
    gens = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
    chk = 1
    for v in [ord(c) >> 5 for c in "npub"] + [0] + [ord(c) & 31 for c in "npub"] + data:
        top = chk >> 25
        chk = ((chk & 0x1FFFFFF) << 5) ^ v
        for i, g in enumerate(gens):
            if (top >> i) & 1:
                chk ^= g
    if chk != 1:
        return None
    acc = bits = 0
    out = bytearray()
    for v in data[:-6]:
        acc = (acc << 5) | v
        bits += 5
        while bits >= 8:
            bits -= 8
            out.append((acc >> bits) & 0xFF)
    if bits >= 5 or acc & ((1 << bits) - 1) or len(out) != 32:
        return None
    return out.hex()


def normalize_pubkey(ref: Any) -> Optional[str]:
    if not isinstance(ref, str):
        return None
    ref = ref.strip()
    if ref.lower().startswith("npub1"):
        return _bech32_decode_npub(ref)
    ref = ref.lower()
    return ref if _HEX64_RE.fullmatch(ref) else None


def to_npub(pubkey_hex: str) -> str:
    raw = bytes.fromhex(pubkey_hex)
    acc = bits = 0
    data = []
    for b in raw:
        acc = (acc << 8) | b
        bits += 8
        while bits >= 5:
            bits -= 5
            data.append((acc >> bits) & 31)
    if bits:
        data.append((acc << (5 - bits)) & 31)
    gens = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
    chk = 1
    for v in [ord(c) >> 5 for c in "npub"] + [0] + [ord(c) & 31 for c in "npub"] + data + [0] * 6:
        top = chk >> 25
        chk = ((chk & 0x1FFFFFF) << 5) ^ v
        for i, g in enumerate(gens):
            if (top >> i) & 1:
                chk ^= g
    chk ^= 1
    return "npub1" + "".join(_BECH32[d] for d in data + [(chk >> 5 * (5 - i)) & 31 for i in range(6)])


def validate_relay_url(raw: Any) -> str:
    """Only ``https://<community>.communities.buzz.xyz`` (port 443, no credentials, path or query)."""
    if not isinstance(raw, str) or not raw.strip() or len(raw) > 300:
        raise BridgeError("connection", "address must be a Buzz community URL")
    parts = urlsplit(raw.strip())
    try:
        port = parts.port
    except ValueError:
        port = -1
    host = (parts.hostname or "").rstrip(".")
    if (
        parts.scheme.lower() != "https" or parts.username is not None or parts.password is not None
        or port not in (None, 443) or parts.query or parts.fragment or parts.path not in ("", "/")
        or "%" in parts.netloc or not host.endswith(ALLOWED_RELAY_SUFFIX)
    ):
        raise BridgeError("connection", f"address must be https://<community>{ALLOWED_RELAY_SUFFIX}")
    sub = host[: -len(ALLOWED_RELAY_SUFFIX)]
    if not sub or not all(_LABEL_RE.fullmatch(label) for label in sub.split(".")):
        raise BridgeError("connection", f"address must be https://<community>{ALLOWED_RELAY_SUFFIX}")
    return f"https://{host}"


def parse_config(line: str) -> dict:
    try:
        cfg = json.loads(line)
    except ValueError:
        raise BridgeError("auth", "first stdin line is not JSON") from None
    if not isinstance(cfg, dict) or cfg.get("channel") != "buzz":
        raise BridgeError("auth", "config is not a buzz channel config")
    token = cfg.get("token")
    if not isinstance(token, str) or not token.strip() or len(token) > 200 or any(c.isspace() for c in token.strip()):
        raise BridgeError("auth", "token must be the bot's nsec or hex private key")
    return {"token": token.strip(), "relay": validate_relay_url(cfg.get("address")), "places": parse_places(cfg.get("places"))}


def parse_places(places: Any) -> list[str]:
    places = places or []
    if not isinstance(places, list) or len(places) > 200:
        raise BridgeError("permissions", "places must be channel UUIDs")
    places = [p.strip().lower() if isinstance(p, str) else "" for p in places]
    if not all(_UUID_RE.fullmatch(p) for p in places):
        raise BridgeError("permissions", "places must be channel UUIDs")
    return places


def default_resolver(host: str) -> list[str]:
    return [info[4][0] for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]


def check_public_host(host: str, resolver: Callable[[str], list[str]]) -> None:
    try:
        addrs = resolver(host)
    except OSError:
        raise BridgeError("connection", "relay host did not resolve") from None
    if not addrs:
        raise BridgeError("connection", "relay host did not resolve")
    for addr in addrs:
        try:
            ip = ipaddress.ip_address(addr.split("%", 1)[0])
        except ValueError:
            raise BridgeError("connection", "relay host resolved to an invalid address") from None
        if not ip.is_global or ip.is_multicast:
            raise BridgeError("connection", "relay host resolved to a non-public address")


def find_cli() -> str:
    configured = os.environ.get("BUZZ_CLI_PATH", "").strip()
    candidates = [configured] if configured else [shutil.which("buzz") or "", "/opt/azaris/bin/buzz"]
    for path in candidates:
        if path and os.path.isabs(path) and os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    raise BridgeError("connection", "buzz CLI binary not installed (github.com/block/buzz crates/buzz-cli)")


# ── buzz CLI ──────────────────────────────────────────────────────────────────

class BuzzCLI:
    """Runs ``buzz`` with argv (never a shell) and a minimal environment holding only its own settings."""

    def __init__(self, path: str, relay: str, token: str, home: str):
        self.path = path
        self._env = {
            "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
            # Fresh HOME: never inherit a desktop pairing or another identity's credentials.
            "HOME": home, "XDG_CONFIG_HOME": home, "LANG": "C.UTF-8",
            "BUZZ_RELAY_URL": relay, "BUZZ_PRIVATE_KEY": token, "BUZZ_OUTPUT_FORMAT": "json",
            "BUZZ_CONNECT_TIMEOUT_SECS": "15", "BUZZ_TIMEOUT_SECS": "30",
        }

    async def run(self, args: list[str], input_text: Optional[str] = None) -> tuple[int, str, str]:
        try:
            proc = await asyncio.create_subprocess_exec(
                self.path, *args, env=self._env,
                stdin=asyncio.subprocess.PIPE if input_text is not None else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            )
        except OSError:
            return 4, "", ""
        try:
            out, err = await asyncio.wait_for(
                proc.communicate(input_text.encode() if input_text is not None else None), CLI_TIMEOUT)
        except (TimeoutError, asyncio.TimeoutError):
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()
            return EXIT_NETWORK, "", '{"error":"network_error","retryable":true}'
        except asyncio.CancelledError:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(proc.wait(), 2)
            raise
        return (proc.returncode if proc.returncode is not None else 4,
                out.decode("utf-8", "replace"), err.decode("utf-8", "replace"))


def error_category(stderr: str) -> str:
    """Category from the CLI's ``{"error": ..., "message": ...}`` stderr line (message is never surfaced)."""
    for line in reversed((stderr or "").strip().splitlines()):
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict) and isinstance(data.get("error"), str):
            return data["error"][:40]
    return ""


def classify(rc: int, stderr: str, *, stage: str) -> str:
    """Map a failed CLI call onto the supervisor's error codes."""
    if rc == EXIT_AUTH:
        return "auth" if stage == "identity" else "permissions"
    if rc == EXIT_NETWORK:
        return "connection"
    if rc == EXIT_USER:
        return "auth" if stage == "identity" else "permissions"
    return "connection"


def json_list(text: str) -> list[dict]:
    try:
        data = json.loads(text or "[]")
    except ValueError:
        return []
    return [d for d in data if isinstance(d, dict)] if isinstance(data, list) else []


def json_obj(text: str) -> Optional[dict]:
    try:
        data = json.loads(text or "null")
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


# ── bridge ────────────────────────────────────────────────────────────────────

class Bridge:
    def __init__(self, cfg: dict, cli: Any, emit: Callable[[dict], Awaitable[None]], *,
                 poll_interval: float = POLL_INTERVAL, clock: Callable[[], float] = time.time, home: str = ""):
        self.cfg = cfg
        self.cli = cli
        self.emit = emit
        self.poll_interval = poll_interval
        self.clock = clock
        self.home = home or tempfile.gettempdir()
        self.self_pubkey = ""
        self.self_npub = ""
        self.display_name = ""
        self.start_ts = 0
        self.watched: dict[str, dict] = {}  # channel -> {"name", "dm", "last_ts"}
        self.seen: OrderedDict[str, None] = OrderedDict()
        self.mine: OrderedDict[str, None] = OrderedDict()  # events this agent posted
        self.people: dict[str, tuple[str, bool]] = {}  # key -> (name, is a bot)
        self.discovered = 0.0

    async def _call(self, args: list[str], *, stage: str, input_text: Optional[str] = None) -> str:
        rc, out, err = await self.cli.run(args, input_text)
        if rc != 0:
            cat = error_category(err)
            log(f"{args[0]} {args[1] if len(args) > 1 else ''} failed (exit {rc}{', ' + cat if cat else ''})")
            raise BridgeError(classify(rc, err, stage=stage), f"exit {rc}")
        return out

    async def connect(self) -> None:
        profiles = json_list(await self._call(["users", "get"], stage="identity"))
        me = normalize_pubkey(profiles[0].get("pubkey")) if profiles else None
        if me is None:
            raise BridgeError("auth", "relay returned no profile for this key")
        self.self_pubkey, self.self_npub = me, to_npub(me)
        self.display_name = str(profiles[0].get("display_name") or profiles[0].get("name") or "").strip()
        self.start_ts = int(self.clock())
        for place in self.cfg["places"]:
            await self._watch(place, await self._channel_name(place), dm=False, seed=True)
        await self.discover(seed=True)

    async def _channel_name(self, place: str) -> str:
        channel = json_obj(await self._call(["channels", "get", "--channel", place], stage="channel"))
        if channel is None or str(channel.get("channel_id") or "").lower() != place or channel.get("archived"):
            raise BridgeError("permissions", "channel not found, archived, or not visible to the bot")
        return str(channel.get("name") or "")

    async def _look_in(self, places: list[str]) -> None:
        """The owner chose other channels. Nothing changes when one can't be read."""
        names = {place: await self._channel_name(place) for place in places if place not in self.watched}
        self.cfg["places"] = places
        for channel, state in list(self.watched.items()):
            if places and not state["dm"] and channel not in places:
                del self.watched[channel]
        for place, name in names.items():
            await self._watch(place, name, dm=False, seed=True)
        await self.discover()

    async def _watch(self, channel: str, name: str, *, dm: bool, seed: bool) -> None:
        if channel in self.watched or len(self.watched) >= WATCH_CAP:
            return
        state = self.watched[channel] = {"name": name, "dm": dm, "last_ts": self.start_ts - CLOCK_SKEW}
        if not seed:
            return
        try:
            events = json_list(await self._call(
                ["messages", "get", "--channel", channel, "--limit", str(FETCH_LIMIT)], stage="channel"))
        except BridgeError as exc:
            if exc.code == "permissions" and channel not in self.cfg["places"]:
                del self.watched[channel]  # listed, but not ours to read
                return
            raise
        for event in events:  # history is never reported
            self._mark_seen(event)
            self._remember(event)
        state["last_ts"] = max([state["last_ts"]] + [_int(e.get("created_at")) for e in events])

    async def _list(self, kind: str) -> list[dict]:
        try:
            return json_list(await self._call([kind, "list"], stage="poll"))
        except BridgeError as exc:
            if exc.code == "connection":
                raise
            return []  # not every relay offers it

    async def discover(self, *, seed: bool = False) -> None:
        """Private chats, and every channel when none were chosen. Some relays list private chats only
        among the channels, named "DM" without a description."""
        self.discovered = self.clock()
        for dm in await self._list("dms"):
            if channel := str(dm.get("dm_id") or "").lower():
                await self._watch(channel, "", dm=True, seed=seed)
        for ch in await self._list("channels"):
            channel, name = str(ch.get("channel_id") or "").lower(), str(ch.get("name") or "").strip()
            if not channel or ch.get("archived"):
                continue
            if name == "DM" and not str(ch.get("description") or "").strip():
                await self._watch(channel, "", dm=True, seed=seed)
            elif not self.cfg["places"]:
                await self._watch(channel, name, dm=False, seed=True)

    def _mark_seen(self, event: dict) -> bool:
        event_id = str(event.get("id") or "")
        if not event_id or event_id in self.seen:
            return False
        _note(self.seen, event_id)
        return True

    def _remember(self, event: dict) -> None:
        if normalize_pubkey(event.get("pubkey")) == self.self_pubkey:
            _note(self.mine, str(event.get("id") or ""))

    async def _person(self, pubkey: str) -> tuple[str, bool]:
        if pubkey not in self.people:
            try:
                found = json_list(await self._call(["users", "get", "--pubkey", pubkey], stage="poll"))
            except BridgeError:
                return "", False  # asked again next time
            profile = found[0] if found else {}
            self.people[pubkey] = (str(profile.get("display_name") or profile.get("name") or "").strip(), profile.get("bot") is True)
        return self.people[pubkey]

    def _is_mentioned(self, text: str) -> bool:
        lowered = text.lower()
        if re.search(rf"(?<![0-9a-f]){self.self_pubkey}(?![0-9a-f])", lowered):
            return True
        if re.search(rf"(?<![a-z0-9]){self.self_npub}(?![a-z0-9])", lowered):
            return True
        if self.display_name:
            name = re.escape(self.display_name.lower())
            return bool(re.search(rf"(?<![\w@])@{name}(?=$|[\s,;.!?:)\]}}])", lowered))
        return False

    def _strip_mention(self, text: str) -> str:
        cands = [rf"(?:nostr:)?@?{self.self_npub}(?![a-z0-9])", rf"@?{self.self_pubkey}(?![0-9a-f])"]
        if self.display_name:
            cands.insert(0, rf"@{re.escape(self.display_name)}(?=$|[\s,;.!?:)\]}}])")
        return re.sub(rf"^\s*(?:{'|'.join(cands)})[\s:,]*", "", text, count=1, flags=re.IGNORECASE).strip()

    async def accept(self, channel: str, event: dict) -> Optional[dict]:
        """What to report for a live message from a person; None for anything else."""
        state = self.watched[channel]
        if not self._mark_seen(event):
            return None
        self._remember(event)
        created = _int(event.get("created_at"))
        state["last_ts"] = max(state["last_ts"], created)
        if created < self.start_ts - CLOCK_SKEW or _int(event.get("kind")) != CHAT_KIND:  # history / backdated / replayed
            return None
        if _channel_of(event) not in (None, channel):
            return None
        author = normalize_pubkey(event.get("pubkey"))
        if author is None or author == self.self_pubkey:
            return None
        tags = [t for t in event.get("tags") or [] if isinstance(t, list) and t] if isinstance(event.get("tags"), list) else []
        if any(t[0] == "auth" for t in tags):  # NIP-OA: agent-authored event
            return None
        text = event.get("content")
        if not isinstance(text, str) or len(text) > MAX_INBOUND_CHARS:
            return None
        name, is_bot = await self._person(author)
        if is_bot:
            return None
        root = parent = ""
        for tag in tags:
            if tag[0] == "e" and len(tag) > 1:
                marker = tag[3] if len(tag) > 3 else ""
                if marker == "root":
                    root = str(tag[1])
                else:
                    parent = str(tag[1])
        p_tagged = any(t[0] == "p" and len(t) > 1 and str(t[1]).lower() == self.self_pubkey for t in tags)
        # Named in the text, p-tagged by a message that isn't a reply (a reply p-tags its parent's author), or an
        # answer to something this agent posted.
        mentioned = self._is_mentioned(text) or (p_tagged and not (root or parent)) or parent in self.mine
        files = self._files(tags)
        text = self._strip_mention(text)
        if not text and not files:
            return None
        out = {"type": "message", "id": str(event["id"]), "text": text, "sender": author, "name": name, "place": channel,
               "placeName": "#" + state["name"] if state["name"] else "", "private": state["dm"], "thread": root or parent,
               "mentioned": mentioned, "aside": bool(root and parent and parent != root) and parent not in self.mine, "files": files}
        return {k: v for k, v in out.items() if v or k == "text"}

    def _files(self, tags: list) -> list[dict]:
        """NIP-94 attachments, only from this community's own relay."""
        found = []
        for tag in tags:
            if tag[0] != "imeta":
                continue
            fields = {}
            for field in tag[1:]:
                key, sep, value = str(field).partition(" ")
                if sep:
                    fields.setdefault(key, value.strip())
            if self._own_url(fields.get("url", "")):
                found.append({"name": fields.get("filename") or urlsplit(fields["url"]).path.rsplit("/", 1)[-1] or "file",
                              "type": fields.get("m", ""), "size": _int(fields.get("size")), "url": fields["url"]})
        return found[:20]

    def _own_url(self, url: str) -> bool:
        try:
            parts = urlsplit(url)
            return (parts.scheme == "https" and parts.hostname == urlsplit(self.cfg["relay"]).hostname
                    and parts.port in (None, 443) and not parts.username and not parts.password)
        except ValueError:
            return False

    async def poll_once(self) -> None:
        if self.clock() - self.discovered >= DISCOVERY_INTERVAL:
            await self.discover()
        gate = asyncio.Semaphore(POLLS_AT_ONCE)

        async def one(channel: str) -> tuple[str, list[dict]]:
            async with gate:
                state = self.watched.get(channel)
                if state is None:  # the owner took it off the list meanwhile
                    return channel, []
                args = ["messages", "get", "--channel", channel, "--limit", str(FETCH_LIMIT),
                        "--kinds", str(CHAT_KIND), "--since", str(state["last_ts"])]
                try:
                    return channel, json_list(await self._call(args, stage="poll"))
                except BridgeError as exc:
                    if exc.code == "permissions" and channel not in self.cfg["places"]:
                        self.watched.pop(channel, None)  # the agent left it
                        return channel, []
                    raise

        for channel, events in await asyncio.gather(*(one(c) for c in list(self.watched))):
            for event in sorted(events, key=lambda e: _int(e.get("created_at"))):
                if channel in self.watched and (msg := await self.accept(channel, event)) is not None:
                    await self.emit(msg)

    async def poll_forever(self) -> None:
        failures = 0
        while True:
            # Each look at a channel starts a program, so many channels are looked at less often.
            await asyncio.sleep(self.poll_interval * (1 + len(self.watched) // POLLS_AT_ONCE))
            try:
                await self.poll_once()
                failures = 0
            except BridgeError as exc:
                if exc.code != "connection":
                    raise
                failures += 1
                if failures >= MAX_POLL_FAILURES:
                    raise

    async def _dm(self, person: str) -> str:
        """The private chat with one person, opened when there is none yet."""
        for again in (False, True):
            for dm in await self._list("dms"):
                others = {normalize_pubkey(p if isinstance(p, str) else (p or {}).get("pubkey")) for p in dm.get("participants") or []}
                if others - {self.self_pubkey} == {person}:
                    return str(dm.get("dm_id") or "").lower()
            if not again:
                opened = _UUID_RE.search(await self._call(["dms", "open", "--pubkey", person], stage="poll"))
                if opened:
                    return opened.group(0)
        return ""

    async def handle(self, req: dict) -> dict:
        """Runs one request from the server."""
        answer = {"type": "answer", "id": str(req.get("id") or ""), "code": ""}
        try:
            if req.get("op") == "send":
                answer["event"] = await self._send(req)
            elif req.get("op") == "fetch":
                answer["data"] = await self._fetch(str(req.get("url") or ""))
            elif req.get("op") == "places":
                await self._look_in(parse_places(req.get("places")))
            else:
                answer["code"] = "missing"
        except BridgeError as exc:
            answer["code"] = {"permissions": "refused", "missing": "missing"}.get(exc.code, "connection")
        return answer

    async def _send(self, req: dict) -> str:
        place = str(req.get("place") or "")
        if place.startswith("dm:"):
            place = await self._dm(place[3:])
            if place:
                await self._watch(place, "", dm=True, seed=True)
        if not _UUID_RE.fullmatch(place):
            raise BridgeError("missing", "no such place")
        content = _AT_TOKEN_RE.sub("@" + _ZWSP, str(req.get("text") or ""))
        args = ["messages", "send", "--channel", place, "--content", "-"]
        if req.get("replyTo"):
            args += ["--reply-to", str(req["replyTo"])]
        with tempfile.TemporaryDirectory(dir=self.home) as folder:
            if isinstance(req.get("file"), dict):
                name = re.sub(r"[/\\\0]", "", str(req["file"].get("name") or "")).lstrip(".-") or "file"
                path = os.path.join(folder, name[-150:])
                with open(path, "wb") as f:
                    f.write(base64.b64decode(str(req["file"].get("data") or "")))
                args += ["--file", path]
            for attempt in range(2):
                rc, out, err = await self.cli.run(args, content)
                if rc == 0:
                    receipt = json_obj(out) or {}
                    if receipt.get("accepted") is True and isinstance(receipt.get("event_id"), str):
                        _note(self.seen, receipt["event_id"])
                        _note(self.mine, receipt["event_id"])
                        return receipt["event_id"]
                    raise BridgeError("permissions", "relay did not accept the message")
                cat = error_category(err)
                log(f"send failed (exit {rc}{', ' + cat if cat else ''})")
                if rc in (EXIT_AUTH, EXIT_USER):
                    raise BridgeError("permissions", "relay refused the message")
                if rc != EXIT_NETWORK or cat == "delivery_unknown" or attempt:
                    break  # never risk a duplicate post
                await asyncio.sleep(REPLY_RETRY_DELAY)
        raise BridgeError("connection", "the message was not sent")

    async def _fetch(self, url: str) -> str:
        if not self._own_url(url):
            raise BridgeError("missing", "not a file of this community")
        with tempfile.TemporaryDirectory(dir=self.home) as folder:
            path = os.path.join(folder, "file")
            await self._call(["media", "get", "-o", path, url], stage="poll")
            if not os.path.isfile(path) or os.path.getsize(path) > FILE_LIMIT:
                raise BridgeError("missing", "no file, or a large one")
            with open(path, "rb") as f:
                return base64.b64encode(f.read()).decode()


def _note(kept: "OrderedDict[str, None]", key: str) -> None:
    kept[key] = None
    while len(kept) > SEEN_CAP:
        kept.popitem(last=False)


def _int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _channel_of(event: dict) -> Optional[str]:
    """The event's ``h`` (NIP-29 group) tag, if the relay included it."""
    for tag in event.get("tags") or []:
        if isinstance(tag, list) and len(tag) > 1 and tag[0] == "h":
            return str(tag[1]).lower()
    return None


# ── process plumbing ──────────────────────────────────────────────────────────

class Output:
    def __init__(self, stream=None):
        self.stream = stream or sys.stdout
        self.lock = asyncio.Lock()

    async def __call__(self, obj: dict) -> None:
        async with self.lock:
            self.stream.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
            self.stream.flush()


async def stdin_reader() -> asyncio.StreamReader:
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=STDIN_LINE_LIMIT)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    return reader


async def read_line(reader: asyncio.StreamReader) -> Optional[str]:
    try:
        line = await reader.readline()
    except (ValueError, asyncio.LimitOverrunError):
        # Oversized line: drain it and report a skip rather than dying.
        with contextlib.suppress(Exception):
            await reader.readuntil(b"\n")
        return ""
    return line.decode("utf-8", "replace") if line else None


async def serve(reader: asyncio.StreamReader, emit: Callable[[dict], Awaitable[None]], *,
                cli_factory: Callable[[dict, str], Any], resolver: Optional[Callable[[str], list[str]]] = None,
                poll_interval: Optional[float] = None) -> int:
    resolver = resolver or default_resolver
    poll_interval = POLL_INTERVAL if poll_interval is None else poll_interval
    first = await read_line(reader)
    if not first:
        log("no configuration on stdin")
        return 0
    with tempfile.TemporaryDirectory(prefix="buzz-home-") as home:
        try:
            cfg = parse_config(first)
            del first
            host = urlsplit(cfg["relay"]).hostname or ""
            await asyncio.get_running_loop().run_in_executor(None, check_public_host, host, resolver)
            bridge = Bridge(cfg, cli_factory(cfg, home), emit, poll_interval=poll_interval, home=home)
            await bridge.connect()
        except BridgeError as exc:
            log(f"startup failed: {exc.reason}")
            await emit({"type": "error", "code": exc.code})
            return 1
        await emit({"type": "ready"})
        return await _run(bridge, reader, emit)


async def _run(bridge: Bridge, reader: asyncio.StreamReader, emit: Callable[[dict], Awaitable[None]]) -> int:
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with contextlib.suppress(NotImplementedError, RuntimeError, ValueError):
            loop.add_signal_handler(sig, stop.set)
    working: set[asyncio.Task] = set()
    fatal: list[BridgeError] = []

    async def requests() -> None:
        while True:
            line = await read_line(reader)
            if line is None:
                return  # EOF: supervisor is gone or stopping us
            if not line.strip():
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                log("ignored a malformed request")
                continue
            if not isinstance(msg, dict):
                continue
            task = asyncio.create_task(answer(msg))
            working.add(task)
            task.add_done_callback(done)

    async def answer(msg: dict) -> None:
        await emit(await bridge.handle(msg))

    def done(task: asyncio.Task) -> None:
        working.discard(task)
        if not task.cancelled() and task.exception() is not None:
            log(f"a request failed unexpectedly ({type(task.exception()).__name__})")

    poll = asyncio.create_task(bridge.poll_forever())
    inbound = asyncio.create_task(requests())
    stopper = asyncio.create_task(stop.wait())
    await asyncio.wait({poll, inbound, stopper}, return_when=asyncio.FIRST_COMPLETED)
    poll.cancel()
    inbound.cancel()
    stopper.cancel()
    if poll.done() and not poll.cancelled() and isinstance(poll.exception(), BridgeError):
        fatal.append(poll.exception())
    if working:  # let what is on its way land before exiting
        await asyncio.wait(working, timeout=SHUTDOWN_GRACE)
        for task in working:
            task.cancel()
    with contextlib.suppress(BaseException):
        await asyncio.gather(poll, inbound, stopper, return_exceptions=True)
    if fatal:
        log(f"stopping: {fatal[0].reason}")
        await emit({"type": "error", "code": fatal[0].code})
        return 1
    if poll.done() and not poll.cancelled() and poll.exception() is not None:
        log(f"stopping: unexpected {type(poll.exception()).__name__}")
        await emit({"type": "error", "code": "connection"})
        return 1
    return 0


def main() -> int:
    async def entry() -> int:
        # Until the bridge installs its own handlers, a termination signal cancels startup cleanly.
        loop, me = asyncio.get_running_loop(), asyncio.current_task()
        for sig in (signal.SIGTERM, signal.SIGINT):
            with contextlib.suppress(NotImplementedError, RuntimeError, ValueError):
                loop.add_signal_handler(sig, me.cancel)
        emit = Output()
        try:
            cli_path = find_cli()
        except BridgeError as exc:
            log(exc.reason)
            await emit({"type": "error", "code": exc.code})
            return 1
        reader = await stdin_reader()
        return await serve(reader, emit, cli_factory=lambda cfg, home: BuzzCLI(cli_path, cfg["relay"], cfg["token"], home))

    try:
        return asyncio.run(entry())
    except (KeyboardInterrupt, asyncio.CancelledError, BrokenPipeError):
        return 0


if __name__ == "__main__":
    sys.exit(main())
