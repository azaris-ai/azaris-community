#!/usr/bin/env python3
"""Listens for messages on Slack (Socket Mode) and Discord.

The Go server runs one copy per agent and channel:

    python -u /opt/azaris/integrations/channel_chat.py

stdin, first line (config):
    {"channel": "slack"|"discord", "token": "...", "appToken": "..."}
stdin after that: nothing. Its end stops the bridge.
stdout (newline-delimited JSON, nothing else):
    {"type": "ready"}
    {"type": "error", "code": "auth"|"connection"|"permissions"}   then exit 1
    {"type": "message", ...}   the fields of channelEvent in services/local/channel_session.go

This only reports what people wrote and where. Whether anyone gets an answer is
decided in Go, which also sends it. Bots, edits, system messages and anything
older than the process are dropped here.

Tokens and message text are never written to stdout or stderr outside the
protocol, and SDK loggers are silenced because their debug and error lines can
contain payloads or connection URLs.
"""

from __future__ import annotations

import asyncio
import collections
import json
import logging
import os
import queue
import re
import signal
import sys
import threading
import time
import unicodedata
from typing import Any, Callable, Optional

MAX_CONFIG_BYTES = 16 * 1024
MAX_INBOUND_TEXT = 100_000
OUT_QUEUE_SIZE = 256
SEEN_LIMIT = 2048
HISTORY_GRACE_SECONDS = 5.0
CONNECT_TIMEOUT_SECONDS = 45.0
OFFLINE_LIMIT_SECONDS = 300.0
WATCHDOG_INTERVAL_SECONDS = 15.0

LOOKUP_TIMEOUT_SECONDS = 5.0
NAME_LIMIT = 2000
SLACK_REQUIRED_SCOPES = ("chat:write", "im:history")
SLACK_AUTH_ERRORS = frozenset(
    {
        "invalid_auth",
        "not_authed",
        "account_inactive",
        "token_revoked",
        "token_expired",
        "not_allowed_token_type",
        "invalid_token",
        "ekm_access_denied",
        "team_access_not_granted",
    }
)
SLACK_PERMISSION_ERRORS = frozenset({"missing_scope", "no_permission", "restricted_action"})

_err = sys.stderr


def log(msg: str) -> None:
    """Fixed diagnostic strings only: never pass tokens or message text."""
    try:
        print(f"channel_chat: {msg}", file=_err, flush=True)
    except Exception:
        pass


# Look like a quotation mark, or like nothing at all.
_QUOTE_LIKE = frozenset("\u2033\u2036\u2034\u2037\u02ba\u02dd\u02ee\u05f4\u3003\uff02\u275b\u275c\u275d\u275e\U0001f676\U0001f677\U0001f678")
_BLANK = frozenset("\u115f\u1160\u3164\uffa0")


def mention_name(name: str, ref: str) -> str:
    """A person's name as it stands in somebody else's message. They chose it
    themselves, so it can't pass for what the writer says: it stands in quotes
    it can't end. mentionName in turn_access.go does the same for Telegram."""
    out = []
    for c in name:
        kind = unicodedata.category(c)
        if kind == "Cf" or c in _BLANK:
            continue
        if c in "[]<>\"`\u2800" or kind in ("Cc", "Zl", "Zp"):
            c = " "
        elif c in _QUOTE_LIKE or kind in ("Pi", "Pf") or (kind in ("Ps", "Pe") and c not in "()\uff08\uff09"):
            c = "'"
        out.append(c)
    return '@"' + (" ".join("".join(out).split())[:60].strip() or ref) + '"'


class AdapterError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# --------------------------------------------------------------------------- output


class Emitter:
    """Writes protocol lines from one thread through a bounded queue, so a slow
    reader never blocks the event loop's heartbeats."""

    def __init__(self, stream, maxsize: int = OUT_QUEUE_SIZE):
        self._stream = stream
        self._q: "queue.Queue[Optional[str]]" = queue.Queue(maxsize=maxsize)
        self._thread = threading.Thread(target=self._run, name="emitter", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while True:
            line = self._q.get()
            if line is None:
                return
            try:
                self._stream.write(line)
                self._stream.flush()
            except Exception:
                return

    def emit(self, obj: dict, block: bool = False) -> bool:
        line = json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n"
        try:
            if block:
                self._q.put(line, timeout=10)
            else:
                self._q.put_nowait(line)
            return True
        except queue.Full:
            return False

    def close(self, timeout: float = 5.0) -> None:
        try:
            self._q.put(None, timeout=timeout)
        except queue.Full:
            return
        self._thread.join(timeout)


# --------------------------------------------------------------------------- shared state


class BoundedSet:
    def __init__(self, limit: int):
        self._limit = limit
        self._d: "collections.OrderedDict[str, None]" = collections.OrderedDict()

    def __contains__(self, key: str) -> bool:
        return key in self._d

    def add(self, key: str) -> None:
        self._d[key] = None
        self._d.move_to_end(key)
        while len(self._d) > self._limit:
            self._d.popitem(last=False)


class Bridge:
    """Passes each new message on once."""

    def __init__(self, emitter: Emitter, now: Callable[[], float] = time.time):
        self.emitter = emitter
        self.started = now()
        self.seen = BoundedSet(SEEN_LIMIT)

    def fresh(self, key: str, sent_at: float) -> bool:
        """False for a message seen before, or sent before this started."""
        if not key or key in self.seen:
            return False
        self.seen.add(key)
        return sent_at >= self.started - HISTORY_GRACE_SECONDS

    def report(self, event: dict) -> bool:
        event["text"] = (event.get("text") or "").strip()[:MAX_INBOUND_TEXT]
        if not event["text"] and not event.get("files"):
            return False
        line = {"type": "message", **{k: v for k, v in event.items() if v}}
        line["text"] = event["text"]
        if not self.emitter.emit(line):
            log("output queue full; message dropped")
            return False
        return True


def slack_unescape(text: str) -> str:
    return text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")


def quiet_sdk_loggers() -> None:
    for name in ("slack_sdk", "slack_bolt", "discord", "aiohttp", "asyncio", "websockets"):
        lg = logging.getLogger(name)
        lg.handlers[:] = [logging.NullHandler()]
        lg.propagate = False
        lg.setLevel(logging.CRITICAL + 1)
    root = logging.getLogger()
    root.handlers[:] = [logging.NullHandler()]


# --------------------------------------------------------------------------- Slack


class SlackAdapter:
    name = "slack"

    def __init__(self, cfg: dict, bridge: Bridge, web_client=None, socket_factory=None):
        self.token = cfg["token"]
        self.app_token = cfg.get("appToken") or ""
        self.bridge = bridge
        self._names: dict[str, str] = {}
        self._web = web_client
        self._socket_factory = socket_factory
        self.socket = None
        self.bot_user_id = ""
        self._hello = asyncio.Event()
        self._offline_since: Optional[float] = None

    def _code_for(self, exc: BaseException) -> str:
        try:
            from slack_sdk.errors import SlackApiError
        except Exception:  # pragma: no cover
            SlackApiError = ()  # type: ignore
        if isinstance(exc, SlackApiError):
            err = ""
            try:
                err = str(exc.response.get("error") or "")
            except Exception:
                pass
            if err in SLACK_AUTH_ERRORS:
                return "auth"
            if err in SLACK_PERMISSION_ERRORS:
                return "permissions"
            return "connection"
        return "connection"

    async def connect(self) -> None:
        if not self.token.startswith("xoxb-") or not self.app_token.startswith("xapp-"):
            raise AdapterError("auth")
        if self._web is None:
            from slack_sdk.web.async_client import AsyncWebClient
            from slack_sdk.http_retry.builtin_async_handlers import AsyncRateLimitErrorRetryHandler

            quiet = logging.getLogger("slack_sdk.channel_chat")
            self._web = AsyncWebClient(token=self.token, logger=quiet, timeout=20)
            self._web.retry_handlers.append(AsyncRateLimitErrorRetryHandler(max_retry_count=2))
        try:
            resp = await asyncio.wait_for(self._web.auth_test(), CONNECT_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except BaseException as exc:  # noqa: BLE001
            raise AdapterError(self._code_for(exc)) from None
        self.bot_user_id = str(resp.get("user_id") or "")
        scopes = _header(resp, "x-oauth-scopes")
        if scopes is not None:
            have = {s.strip() for s in scopes.split(",")}
            if any(s not in have for s in SLACK_REQUIRED_SCOPES):
                raise AdapterError("permissions")

        if self._socket_factory is None:
            from slack_sdk.socket_mode.aiohttp import SocketModeClient

            def factory(app_token, web_client):
                return SocketModeClient(
                    app_token=app_token,
                    web_client=web_client,
                    logger=logging.getLogger("slack_sdk.channel_chat"),
                    auto_reconnect_enabled=True,
                    ping_interval=10,
                    trace_enabled=False,
                )

            self._socket_factory = factory
        self.socket = self._socket_factory(self.app_token, self._web)
        self.socket.message_listeners.append(self._on_raw)
        self.socket.socket_mode_request_listeners.append(self._on_request)
        # SocketModeClient.connect() retries forever on errors, so validate the
        # app token ourselves first and hand it the issued URL.
        try:
            self.socket.wss_uri = await asyncio.wait_for(
                self.socket.issue_new_wss_url(), CONNECT_TIMEOUT_SECONDS
            )
            await asyncio.wait_for(self.socket.connect(), CONNECT_TIMEOUT_SECONDS)
            await asyncio.wait_for(self._hello.wait(), CONNECT_TIMEOUT_SECONDS)
        except asyncio.CancelledError:
            raise
        except BaseException as exc:  # noqa: BLE001
            raise AdapterError(self._code_for(exc)) from None

    async def _on_raw(self, client, message: dict, raw: str = "") -> None:
        if isinstance(message, dict) and message.get("type") == "hello":
            self._hello.set()

    async def _on_request(self, client, req) -> None:
        envelope_id = getattr(req, "envelope_id", None)
        if envelope_id:
            try:
                from slack_sdk.socket_mode.response import SocketModeResponse

                await client.send_socket_mode_response(SocketModeResponse(envelope_id=envelope_id))
            except Exception:
                log("slack ack failed")
        if getattr(req, "type", None) != "events_api":
            return
        payload = getattr(req, "payload", None) or {}
        await self.handle_event(payload.get("event") or {})

    async def _name(self, kind: str, ref: str) -> str:
        """What a person or channel is called, or ""."""
        if ref in self._names:
            return self._names[ref]
        name = ""
        try:
            if kind == "user":
                got = (await asyncio.wait_for(self._web.users_info(user=ref), LOOKUP_TIMEOUT_SECONDS)).get("user") or {}
                profile = got.get("profile") or {}
                name = str(profile.get("display_name") or got.get("real_name") or got.get("name") or "")
            else:
                got = (await asyncio.wait_for(self._web.conversations_info(channel=ref), LOOKUP_TIMEOUT_SECONDS)).get("channel") or {}
                name = str(got.get("name") or "")
        except asyncio.CancelledError:
            raise
        except BaseException:  # noqa: BLE001  a missing scope only costs the name
            pass
        if len(self._names) >= NAME_LIMIT:
            self._names.clear()
        self._names[ref] = name
        return name

    async def _plain(self, text: str) -> str:
        """Slack's own markup as the person saw it."""
        text = re.sub(rf"<@{re.escape(self.bot_user_id)}(\|[^>]*)?>[:,]?\s*", "", text) if self.bot_user_id else text
        for ref in set(re.findall(r"<@([UW][A-Z0-9]+)(?:\|[^>]*)?>", text)):
            text = re.sub(rf"<@{ref}(\|[^>]*)?>", lambda _m, n=mention_name(await self._name("user", ref), ref): n, text)
        text = re.sub(r"<#[A-Z0-9]+\|([^>]*)>", r"#\1", text)
        text = re.sub(r"<([a-z]+:[^|>]+)\|([^>]*)>", lambda m: m[1] if m[2] in m[1] else f"{m[2]} ({m[1]})", text)
        text = re.sub(r"<([a-z]+:[^|>]+)>", r"\1", text)
        return slack_unescape(text)

    async def handle_event(self, ev: dict) -> bool:
        kind = ev.get("type")
        if kind not in ("message", "app_mention"):
            return False
        if ev.get("subtype") not in (None, "file_share", "thread_broadcast") or ev.get("hidden") or ev.get("edited"):
            return False
        if ev.get("bot_id") or ev.get("bot_profile") or ev.get("app_id"):
            return False
        user, channel, ts = str(ev.get("user") or ""), str(ev.get("channel") or ""), str(ev.get("ts") or "")
        if not user or user == self.bot_user_id or not channel or not ts:
            return False
        try:
            sent_at = float(ts)
        except ValueError:
            return False
        # A mention arrives twice: as a message and as a mention.
        if not self.bridge.fresh(f"{channel}:{ts}", sent_at):
            return False
        private = channel.startswith("D")
        text = str(ev.get("text") or "")
        files = [
            {"name": f.get("name") or f.get("title") or "file", "type": f.get("mimetype") or "", "size": f.get("size") or 0,
             "url": f.get("url_private_download") or f.get("url_private"), "voice": f.get("subtype") == "slack_audio"}
            for f in ev.get("files") or [] if isinstance(f, dict) and (f.get("url_private_download") or f.get("url_private"))
        ]
        place = "" if private else await self._name("channel", channel)
        return self.bridge.report({
            "id": ts, "text": await self._plain(text), "sender": user, "name": await self._name("user", user),
            "place": channel, "placeName": "#" + place if place else "", "private": private,
            "thread": str(ev.get("thread_ts") or ""),
            "mentioned": kind == "app_mention" or bool(self.bot_user_id and f"<@{self.bot_user_id}" in text),
            "files": files,
        })

    async def healthy(self, now: float) -> None:
        """Raise AdapterError if the socket stays down too long."""
        sock = self.socket
        try:
            connected = sock is not None and await sock.is_connected()
        except Exception:
            connected = False
        if connected:
            self._offline_since = None
            return
        if self._offline_since is None:
            self._offline_since = now
            return
        if now - self._offline_since >= OFFLINE_LIMIT_SECONDS:
            try:
                await asyncio.wait_for(self._web.auth_test(), 20)
            except asyncio.CancelledError:
                raise
            except BaseException as exc:  # noqa: BLE001
                raise AdapterError(self._code_for(exc)) from None
            raise AdapterError("connection")

    async def wait_failed(self) -> None:
        await asyncio.Event().wait()

    async def close(self) -> None:
        if self.socket is not None:
            try:
                await asyncio.wait_for(self.socket.close(), 5)
            except BaseException:  # noqa: BLE001
                pass
        session = getattr(self.socket, "aiohttp_client_session", None)
        if session is not None:
            try:
                await session.close()
            except BaseException:  # noqa: BLE001
                pass


def _header(resp, name: str) -> Optional[str]:
    headers = getattr(resp, "headers", None) or {}
    try:
        items = headers.items()
    except Exception:
        return None
    for k, v in items:
        if str(k).lower() == name:
            return v if isinstance(v, str) else ",".join(v)
    return None


# --------------------------------------------------------------------------- Discord


class DiscordAdapter:
    name = "discord"

    def __init__(self, cfg: dict, bridge: Bridge, client_factory=None):
        self.token = cfg["token"]
        self.bridge = bridge
        self._client_factory = client_factory
        self.client = None
        self._task: Optional[asyncio.Task] = None
        self._ready = asyncio.Event()
        self._connected = False
        self._offline_since: Optional[float] = None

    @staticmethod
    def code_for(exc: BaseException) -> str:
        import discord

        if isinstance(exc, discord.LoginFailure):
            return "auth"
        if isinstance(exc, discord.PrivilegedIntentsRequired):
            return "permissions"
        if isinstance(exc, discord.ConnectionClosed):
            if exc.code == 4004:
                return "auth"
            if exc.code in (4013, 4014):
                return "permissions"
            return "connection"
        if isinstance(exc, discord.Forbidden):
            return "permissions"
        if isinstance(exc, discord.HTTPException) and getattr(exc, "status", 0) == 401:
            return "auth"
        return "connection"

    def _make_client(self):
        import discord

        intents = discord.Intents.none()
        intents.guilds = True  # names of channels and threads
        intents.dm_messages = True
        intents.guild_messages = True
        intents.message_content = True  # Azaris switches it on for the bot when it connects
        client = discord.Client(
            intents=intents,
            allowed_mentions=discord.AllowedMentions.none(),
            max_messages=None,
            chunk_guilds_at_startup=False,
        )
        return client

    async def connect(self) -> None:
        if not self.token or any(c.isspace() for c in self.token):
            raise AdapterError("auth")
        self.client = (self._client_factory or self._make_client)()
        adapter = self

        async def on_ready():
            adapter._connected = True
            adapter._ready.set()

        async def on_resumed():
            adapter._connected = True

        async def on_disconnect():
            adapter._connected = False

        async def on_message(message):
            adapter.handle_message(message)

        for fn in (on_ready, on_resumed, on_disconnect, on_message):
            self.client.event(fn)

        self._task = asyncio.ensure_future(self.client.start(self.token, reconnect=True))
        ready = asyncio.ensure_future(self._ready.wait())
        try:
            done, _ = await asyncio.wait(
                {self._task, ready},
                timeout=CONNECT_TIMEOUT_SECONDS,
                return_when=asyncio.FIRST_COMPLETED,
            )
        finally:
            if not ready.done():
                ready.cancel()
        if self._ready.is_set():
            return
        if self._task in done:
            exc = self._task.exception()
            raise AdapterError(self.code_for(exc) if exc else "connection")
        raise AdapterError("connection")

    def handle_message(self, message) -> bool:
        import discord

        author = getattr(message, "author", None)
        me = getattr(self.client, "user", None)
        if author is None or getattr(author, "bot", False) or getattr(author, "system", False):
            return False
        if getattr(message, "webhook_id", None) or (me is not None and author.id == me.id):
            return False
        if message.type not in (discord.MessageType.default, discord.MessageType.reply):
            return False
        channel, guild = message.channel, getattr(message, "guild", None)
        private = guild is None
        if private and not isinstance(channel, discord.DMChannel):
            return False
        created = getattr(message, "created_at", None)
        if not self.bridge.fresh(str(message.id), created.timestamp() if created is not None else 0.0):
            return False
        text, mentioned = message.content or "", False
        if me is not None:
            mine = [f"<@{me.id}>", f"<@!{me.id}>"]
            my_roles = {r.id for r in getattr(getattr(guild, "me", None), "roles", None) or []}
            mine += [f"<@&{r.id}>" for r in message.role_mentions if r.id in my_roles]
            for mark in mine:
                if mark in text:
                    mentioned, text = True, text.replace(mark, "")
        for person in message.mentions:
            text = re.sub(rf"<@!?{person.id}>", lambda _m, n=mention_name(str(person.display_name or ""), str(person.id)): n, text)
        quote, quote_id, aside, others = "", "", getattr(message, "type", None) == discord.MessageType.reply, False
        replied = getattr(getattr(message, "reference", None), "resolved", None)
        if isinstance(replied, discord.Message):
            quote = replied.content or ""
            if me is not None and replied.author.id == me.id:
                mentioned, aside, quote_id = True, False, str(replied.id)
            elif replied.author.id == author.id and not getattr(replied, "webhook_id", None):
                aside = False  # people also go on from what they wrote themselves
            others = bool(quote) and aside
        parent, place_name = "", ""
        if not private:
            place_name = "#" + str(getattr(channel, "name", "") or "")
            if isinstance(channel, discord.Thread):
                parent = str(channel.parent_id)
        voice = bool(getattr(getattr(message, "flags", None), "voice", False))
        return self.bridge.report({
            "id": str(message.id), "text": text, "sender": str(author.id), "name": str(getattr(author, "display_name", "") or ""),
            "roles": [str(r.id) for r in getattr(author, "roles", None) or []] if not private else [],
            "place": str(channel.id), "placeName": place_name, "private": private, "parent": parent,
            "mentioned": mentioned, "quote": quote, "quoteId": quote_id, "aside": aside, "others": others,
            "files": [{"name": a.filename, "type": a.content_type or "", "size": a.size, "url": a.url, "voice": voice}
                      for a in message.attachments],
        })

    async def healthy(self, now: float) -> None:
        if self._task is not None and self._task.done():
            exc = None if self._task.cancelled() else self._task.exception()
            raise AdapterError(self.code_for(exc) if exc else "connection")
        if self._connected:
            self._offline_since = None
            return
        if self._offline_since is None:
            self._offline_since = now
        elif now - self._offline_since >= OFFLINE_LIMIT_SECONDS:
            raise AdapterError("connection")

    async def wait_failed(self) -> None:
        if self._task is None:
            await asyncio.Event().wait()
        try:
            await asyncio.shield(self._task)
        except asyncio.CancelledError:
            if not self._task.done():
                raise
        except BaseException:  # noqa: BLE001
            pass
        exc = None if self._task.cancelled() else self._task.exception()
        raise AdapterError(self.code_for(exc) if exc else "connection")

    async def close(self) -> None:
        if self.client is not None:
            try:
                await asyncio.wait_for(self.client.close(), 5)
            except BaseException:  # noqa: BLE001
                pass
        if self._task is not None and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except BaseException:  # noqa: BLE001
                pass


# --------------------------------------------------------------------------- stdin


def read_line(stream, limit: int) -> Optional[bytes]:
    """Read one line of at most `limit` bytes; oversized lines are discarded
    and returned as b"". Returns None on EOF."""
    line = stream.readline(limit + 1)
    if not line:
        return None
    if len(line) > limit and not line.endswith(b"\n"):
        while True:
            rest = stream.readline(65536)
            if not rest or rest.endswith(b"\n"):
                break
        return b""
    return line


def parse_config(raw: Optional[bytes]) -> dict:
    """Raises AdapterError('auth') for missing credentials, ValueError for an
    unusable config."""
    if not raw:
        raise ValueError("missing config")
    cfg = json.loads(raw.decode("utf-8"))
    if not isinstance(cfg, dict):
        raise ValueError("config must be an object")
    channel = cfg.get("channel")
    if channel not in ("slack", "discord"):
        raise ValueError("unknown channel")
    for key in ("token", "appToken"):
        v = cfg.get(key)
        if v is not None and not isinstance(v, str):
            raise ValueError("bad token type")
        if isinstance(v, str):
            cfg[key] = v.strip()
    if not cfg.get("token") or (channel == "slack" and not cfg.get("appToken")):
        raise AdapterError("auth")
    return cfg


def watch_stdin(stream, loop: asyncio.AbstractEventLoop, stop: asyncio.Event) -> threading.Thread:
    """Sets stop when the server closes our input, or is gone."""

    def run():
        try:
            while stream.read(65536):
                pass
        except Exception:
            log("stdin read failed")
        finally:
            try:
                loop.call_soon_threadsafe(stop.set)
            except RuntimeError:
                pass

    t = threading.Thread(target=run, name="stdin", daemon=True)
    t.start()
    return t


# --------------------------------------------------------------------------- main loop


def make_adapter(cfg: dict, bridge: Bridge):
    if cfg["channel"] == "slack":
        return SlackAdapter(cfg, bridge)
    return DiscordAdapter(cfg, bridge)


async def serve(adapter, stop: asyncio.Event,
                now: Callable[[], float] = time.monotonic,
                watchdog_interval: float = WATCHDOG_INTERVAL_SECONDS) -> Optional[str]:
    """Run until stop is set (returns None) or the adapter fails (returns the
    error code). The caller emits ready/error."""

    async def watchdog():
        while True:
            await asyncio.sleep(watchdog_interval)
            await adapter.healthy(now())

    tasks = {
        asyncio.ensure_future(stop.wait()),
        asyncio.ensure_future(watchdog()),
        asyncio.ensure_future(adapter.wait_failed()),
    }
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in done:
            if t.cancelled():
                continue
            exc = t.exception()
            if isinstance(exc, AdapterError):
                return exc.code
            if exc is not None:
                log(f"internal error ({type(exc).__name__})")
                return "connection"
        return None
    finally:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def run(cfg: dict, emitter: Emitter, stdin, adapter_factory=make_adapter) -> int:
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop.set)
        except (NotImplementedError, RuntimeError, ValueError):
            pass
    bridge = Bridge(emitter)
    adapter = adapter_factory(cfg, bridge)
    watch_stdin(stdin, loop, stop)
    try:
        connect = asyncio.ensure_future(adapter.connect())
        stopper = asyncio.ensure_future(stop.wait())
        done, _ = await asyncio.wait({connect, stopper}, return_when=asyncio.FIRST_COMPLETED)
        if connect not in done:
            connect.cancel()
            await asyncio.gather(connect, return_exceptions=True)
            return 0
        stopper.cancel()
        exc = connect.exception()
        if exc is not None:
            code = exc.code if isinstance(exc, AdapterError) else "connection"
            emitter.emit({"type": "error", "code": code}, block=True)
            return 1
        emitter.emit({"type": "ready"}, block=True)
        code = await serve(adapter, stop)
        if code:
            emitter.emit({"type": "error", "code": code}, block=True)
            return 1
        return 0
    finally:
        await adapter.close()


def main(stdin=None, stdout=None) -> int:
    stdin = stdin if stdin is not None else sys.stdin.buffer
    out = stdout if stdout is not None else sys.stdout
    # Keep stray prints from libraries off the protocol stream.
    if stdout is None:
        sys.stdout = sys.stderr
    quiet_sdk_loggers()
    emitter = Emitter(out)
    try:
        try:
            cfg = parse_config(read_line(stdin, MAX_CONFIG_BYTES))
        except AdapterError as e:
            emitter.emit({"type": "error", "code": e.code}, block=True)
            return 1
        except (ValueError, UnicodeDecodeError):
            log("invalid config line")
            return 2
        try:
            return asyncio.run(run(cfg, emitter, stdin))
        except KeyboardInterrupt:
            return 0
    finally:
        emitter.close()


if __name__ == "__main__":
    _code = main()
    # The stdin reader thread may still be blocked in readline(); a normal
    # interpreter shutdown would abort on its buffer lock. Output is already
    # flushed by Emitter.close(), so leave immediately.
    try:
        sys.stderr.flush()
    finally:
        os._exit(_code)
