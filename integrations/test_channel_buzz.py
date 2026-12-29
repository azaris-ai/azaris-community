"""Offline tests for channel_buzz.py (stdlib unittest; no network, no real credentials).

Run: python -m unittest integrations/test_channel_buzz.py
The end-to-end cases drive the real script as a subprocess against a fake ``buzz`` CLI.
"""

import asyncio
import base64
import json
import os
import signal
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import channel_buzz as cb  # noqa: E402

SCRIPT = Path(__file__).resolve().parent / "channel_buzz.py"
BOT_HEX = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d"
BOT_NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6"
OWNER_HEX = "a" * 64
OTHER_HEX = "b" * 64
CHANNEL = "0f8e2b6c-4a1d-4c3e-9b7a-2d5e6f708192"
OTHER = "11111111-2222-3333-4444-555555555555"
DM = "22222222-2222-3333-4444-555555555555"
TOKEN = "nsec1testonlynotarealkeyxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
RELAY = "https://example.communities.buzz.xyz"


def config(**over):
    cfg = {"channel": "buzz", "token": TOKEN, "address": RELAY, "places": [CHANNEL]}
    cfg.update(over)
    return json.dumps(cfg)


def event(eid, text, *, author=OWNER_HEX, ts=None, kind=9, tags=None):
    return {"id": eid, "pubkey": author, "created_at": int(time.time()) if ts is None else ts, "kind": kind,
            "content": text, "tags": tags if tags is not None else [["h", CHANNEL]]}


class ConfigTests(unittest.TestCase):
    def test_npub_round_trip_matches_nip19_vector(self):
        self.assertEqual(cb.normalize_pubkey(BOT_NPUB), BOT_HEX)
        self.assertEqual(cb.to_npub(BOT_HEX), BOT_NPUB)
        self.assertIsNone(cb.normalize_pubkey(BOT_NPUB[:-1] + "q"))  # bad checksum
        self.assertEqual(cb.normalize_pubkey(BOT_HEX.upper()), BOT_HEX)
        self.assertIsNone(cb.normalize_pubkey("nsec1abc"))

    def test_relay_allowlist(self):
        ok = ["https://acme.communities.buzz.xyz", "https://acme.communities.buzz.xyz/",
              "https://ACME.communities.buzz.xyz:443", "https://a-b.communities.buzz.xyz."]
        for url in ok:
            self.assertTrue(cb.validate_relay_url(url).endswith(".communities.buzz.xyz"), url)
        bad = ["http://acme.communities.buzz.xyz", "wss://acme.communities.buzz.xyz",
               "https://communities.buzz.xyz", "https://.communities.buzz.xyz",
               "https://acme.communities.buzz.xyz.evil.com", "https://evilcommunities.buzz.xyz",
               "https://acme.communities.buzz.xyz:8443", "https://user:pw@acme.communities.buzz.xyz",
               "https://acme.communities.buzz.xyz/path", "https://acme.communities.buzz.xyz/?q=1",
               "https://localhost", "https://127.0.0.1", "https://acme_x.communities.buzz.xyz", "", None, 5]
        for url in bad:
            with self.assertRaises(cb.BridgeError, msg=url) as ctx:
                cb.validate_relay_url(url)
            self.assertEqual(ctx.exception.code, "connection")

    def test_private_resolution_rejected(self):
        for addrs in (["10.0.0.5"], ["127.0.0.1"], ["169.254.169.254"], ["::1"], ["fd00::1"], ["8.8.8.8", "192.168.1.1"], []):
            with self.assertRaises(cb.BridgeError, msg=addrs):
                cb.check_public_host("x.communities.buzz.xyz", lambda _h, a=addrs: a)
        cb.check_public_host("x.communities.buzz.xyz", lambda _h: ["93.184.216.34", "2606:2800:220:1::1"])

        def fail(_h):
            raise OSError("no network")
        with self.assertRaises(cb.BridgeError):
            cb.check_public_host("x.communities.buzz.xyz", fail)

    def test_parse_config_errors(self):
        cases = {"not json": "auth", config(channel="slack"): "auth", config(token=""): "auth",
                 config(token="has space"): "auth", config(places="general"): "permissions",
                 config(places=["general"]): "permissions", config(places=[5]): "permissions", config(address="https://evil.example"): "connection"}
        for line, code in cases.items():
            with self.assertRaises(cb.BridgeError, msg=line) as ctx:
                cb.parse_config(line)
            self.assertEqual(ctx.exception.code, code, line)
        cfg = cb.parse_config(config(places=[CHANNEL.upper()]))
        self.assertEqual((cfg["places"], cfg["relay"]), ([CHANNEL], RELAY))
        self.assertEqual(cb.parse_config(config(places=None))["places"], [])

    def test_reason_never_contains_secret(self):
        with self.assertRaises(cb.BridgeError) as ctx:
            cb.parse_config(config(token=TOKEN + " x"))
        self.assertNotIn(TOKEN, ctx.exception.reason)


class FakeCLI:
    def __init__(self, responses=None):
        self.calls = []
        self.responses = responses or {}

    async def run(self, args, input_text=None):
        self.calls.append((list(args), input_text))
        key = " ".join(args[:2])
        if key in self.responses:
            r = self.responses[key]
            return r(args) if callable(r) else r
        if args[:2] == ["users", "get"] and len(args) == 2:
            return 0, json.dumps([{"pubkey": BOT_HEX, "display_name": "Chip"}]), ""
        if args[:2] == ["users", "get"]:
            return 0, json.dumps([{"pubkey": OWNER_HEX, "display_name": "Owner"}]), ""
        if args[:2] == ["channels", "get"]:
            return 0, json.dumps({"channel_id": CHANNEL, "name": "general", "archived": False}), ""
        if args[:2] in (["messages", "get"], ["dms", "list"], ["channels", "list"]):
            return 0, "[]", ""
        if args[:2] == ["messages", "send"]:
            return 0, json.dumps({"event_id": "e" * 64, "accepted": True}), ""
        return 4, "", ""


def said(eid, text, **more):
    return {"type": "message", "id": eid, "text": text, "sender": OWNER_HEX, "name": "Owner", "place": CHANNEL,
            "placeName": "#general", **more}


class BridgeTests(unittest.TestCase):
    def make(self, cli=None, **over):
        out = []

        async def emit(m):
            out.append(m)
        bridge = cb.Bridge(cb.parse_config(config(**over)), cli or FakeCLI(), emit, poll_interval=0)
        asyncio.run(bridge.connect())
        return bridge, out

    def accept(self, bridge, ev, channel=CHANNEL):
        return asyncio.run(bridge.accept(channel, ev))

    def test_connect_seeds_history(self):
        hist = [event("h1", "@Chip old", ts=int(time.time()) - 5)]
        bridge, _ = self.make(FakeCLI({"messages get": (0, json.dumps(hist), "")}))
        self.assertIn("h1", bridge.seen)
        self.assertIsNone(self.accept(bridge, hist[0]))  # replay of history

    def test_accept_rules(self):
        bridge, _ = self.make()
        now = int(time.time())
        self.assertEqual(self.accept(bridge, event("m1", "@Chip what's up?")), said("m1", "what's up?", mentioned=True))
        self.assertIsNone(self.accept(bridge, event("m1", "@Chip what's up?")))  # duplicate
        self.assertEqual(self.accept(bridge, event("m2", f"hey nostr:{BOT_NPUB} ping")), said("m2", f"hey nostr:{BOT_NPUB} ping", mentioned=True))
        self.assertEqual(self.accept(bridge, event("m3", "ping", tags=[["h", CHANNEL], ["p", BOT_HEX]])), said("m3", "ping", mentioned=True))
        # Heard, and left for the server to judge.
        self.assertEqual(self.accept(bridge, event("m4", "hello everyone")), said("m4", "hello everyone"))
        self.assertNotIn("mentioned", self.accept(bridge, event("m5", "mail me@Chip.test")))
        self.assertEqual(self.accept(bridge, event("m6", "@Chip hi", author=OTHER_HEX))["sender"], OTHER_HEX)
        self.assertEqual(self.accept(bridge, event("m7", "thanks", tags=[["h", CHANNEL], ["e", "x" * 64, "", "reply"], ["p", BOT_HEX]])),
                         said("m7", "thanks", thread="x" * 64))
        rejected = {
            "self": event("r4", "@Chip hi", author=BOT_HEX),
            "history": event("r5", "@Chip hi", ts=now - 3600),
            "other kind": event("r6", "@Chip hi", kind=7),
            "other channel": event("r7", "@Chip hi", tags=[["h", OTHER]]),
            "agent-signed": event("r8", "@Chip hi", tags=[["h", CHANNEL], ["auth", "a", "b", "c"]]),
            "mention only": event("r10", "@Chip"),
            "too long": event("r11", "@Chip " + "x" * 200_000),
            "non-string": {"id": "r12", "pubkey": OWNER_HEX, "created_at": now, "kind": 9, "content": None, "tags": []},
            "no id": event("", "@Chip hi"),
        }
        for name, ev in rejected.items():
            self.assertIsNone(self.accept(bridge, ev), name)

    def test_threads_and_files(self):
        bridge, _ = self.make()
        asyncio.run(bridge.handle({"id": "r1", "op": "send", "place": CHANNEL, "text": "hi"}))
        reply = event("m1", "and this?", tags=[
            ["h", CHANNEL], ["e", "c" * 64, "", "root"], ["e", "e" * 64, "", "reply"],
            ["imeta", f"url {RELAY}/media/a.png", "m image/png", "size 5", "filename a.png"], ["imeta", "url https://elsewhere.example/b"]])
        self.assertEqual(self.accept(bridge, reply), said("m1", "and this?", thread="c" * 64, mentioned=True, files=[
            {"name": "a.png", "type": "image/png", "size": 5, "url": f"{RELAY}/media/a.png"}]))

    def test_an_answer_to_somebody_else(self):
        bridge, _ = self.make()
        for eid, parent, aside in (("m1", "d" * 64, True), ("m2", "c" * 64, None)):
            got = self.accept(bridge, event(eid, "yes", tags=[["h", CHANNEL], ["e", "c" * 64, "", "root"], ["e", parent, "", "reply"]]))
            self.assertEqual(got.get("aside"), aside)

    def test_the_owner_chooses_other_channels(self):
        known = lambda a: (0, json.dumps({"channel_id": a[3], "name": "room"}) if a[3] != DM else "null", "")  # noqa: E731
        bridge, _ = self.make(FakeCLI({"channels get": known}))
        look = lambda places: asyncio.run(bridge.handle({"id": "r1", "op": "places", "places": places}))["code"]  # noqa: E731
        self.assertEqual(look([CHANNEL, OTHER]), "")
        self.assertEqual(set(bridge.watched), {CHANNEL, OTHER})
        self.assertEqual(look([OTHER, DM]), "refused")  # one it can't read: nothing changes
        self.assertEqual(set(bridge.watched), {CHANNEL, OTHER})
        self.assertEqual(look([OTHER]), "")
        self.assertEqual((set(bridge.watched), bridge.cfg["places"]), ({OTHER}, [OTHER]))
        self.assertEqual(look("general"), "refused")

    def test_bots_are_ignored(self):
        cli = FakeCLI({"users get": lambda a: (0, json.dumps(
            [{"pubkey": BOT_HEX, "display_name": "Chip"}] if len(a) == 2 else [{"pubkey": OWNER_HEX, "bot": True}]), "")})
        bridge, _ = self.make(cli)
        self.assertIsNone(self.accept(bridge, event("m1", "@Chip hi")))

    def test_follows_private_chats_and_every_channel(self):
        cli = FakeCLI({"dms list": (0, json.dumps([{"dm_id": DM, "participants": [BOT_HEX, OWNER_HEX]}]), ""),
                       "channels list": (0, json.dumps([{"channel_id": CHANNEL, "name": "general"}, {"channel_id": OTHER, "name": "DM"}]), "")})
        bridge, _ = self.make(cli, places=[])
        self.assertEqual({c: (w["dm"], w["name"]) for c, w in bridge.watched.items()}, {DM: (True, ""), OTHER: (True, ""), CHANNEL: (False, "general")})
        got = self.accept(bridge, event("m1", "hello", tags=[["h", DM]]), DM)
        self.assertTrue(got["private"])
        chosen, _ = self.make(cli)
        self.assertEqual(set(chosen.watched), {CHANNEL, DM, OTHER})  # private chats are always followed

    def test_connect_errors(self):
        cases = [
            ({"users get": (3, "", '{"error":"auth_error","message":"bad"}')}, "auth"),
            ({"users get": (2, "", '{"error":"network_error"}')}, "connection"),
            ({"users get": (0, "[]", "")}, "auth"),
            ({"channels get": (0, "null", "")}, "permissions"),
            ({"channels get": (3, "", '{"error":"auth_error"}')}, "permissions"),
            ({"channels get": (0, json.dumps({"channel_id": CHANNEL, "archived": True}), "")}, "permissions"),
            ({"messages get": (1, "", '{"error":"not_found"}')}, "permissions"),
        ]
        for responses, code in cases:
            with self.assertRaises(cb.BridgeError, msg=responses) as ctx:
                self.make(FakeCLI(responses))
            self.assertEqual(ctx.exception.code, code, responses)

    def test_send_threads_escapes_mentions_and_attaches(self):
        attached = []

        def send(args):
            path = Path(args[args.index("--file") + 1]) if "--file" in args else None
            attached.append((path.name, path.read_bytes()) if path else None)
            return 0, json.dumps({"event_id": "e" * 64, "accepted": True}), ""
        cli = FakeCLI({"messages send": send})
        bridge, _ = self.make(cli)
        got = asyncio.run(bridge.handle({"id": "r1", "op": "send", "place": CHANNEL, "replyTo": "m1", "text": "hi @everyone, email a@b.c"}))
        self.assertEqual(got, {"type": "answer", "id": "r1", "code": "", "event": "e" * 64})
        self.assertEqual(cli.calls[-1], (["messages", "send", "--channel", CHANNEL, "--content", "-", "--reply-to", "m1"], "hi @\u200beveryone, email a@b.c"))
        self.assertIn("e" * 64, bridge.seen)
        asyncio.run(bridge.handle({"id": "r2", "op": "send", "place": CHANNEL, "file": {"name": "../a.txt", "data": base64.b64encode(b"hi").decode()}}))
        self.assertEqual(attached, [None, ("a.txt", b"hi")])
        self.assertEqual(asyncio.run(bridge.handle({"id": "r3", "op": "send", "place": "../x", "text": "x"}))["code"], "missing")
        self.assertEqual(asyncio.run(bridge.handle({"id": "r4", "op": "else"}))["code"], "missing")

    def test_send_to_a_person(self):
        cli = FakeCLI({"dms list": (0, json.dumps([{"dm_id": DM, "participants": [BOT_HEX, OWNER_HEX]}]), ""),
                       "dms open": (0, json.dumps({"accepted": True, "message": 'response:{"channel_id":"' + OTHER + '"}'}), "")})
        bridge, _ = self.make(cli)
        for person, place in ((OWNER_HEX, DM), (OTHER_HEX, OTHER)):
            self.assertEqual(asyncio.run(bridge.handle({"id": "r", "op": "send", "place": "dm:" + person, "text": "x"}))["code"], "")
            self.assertEqual([c[0] for c in cli.calls if c[0][:2] == ["messages", "send"]][-1][3], place)

    def test_send_errors(self):
        for rc, err, code, tries in ((3, "auth_error", "refused", 1), (2, "delivery_unknown", "connection", 1), (2, "network_error", "connection", 2)):
            cli = FakeCLI({"messages send": (rc, "", json.dumps({"error": err}))})
            bridge, _ = self.make(cli)
            delay, cb.REPLY_RETRY_DELAY = cb.REPLY_RETRY_DELAY, 0
            try:
                got = asyncio.run(bridge.handle({"id": "r1", "op": "send", "place": CHANNEL, "text": "x"}))
            finally:
                cb.REPLY_RETRY_DELAY = delay
            self.assertEqual(got["code"], code, err)
            self.assertEqual(sum(c[0][:2] == ["messages", "send"] for c in cli.calls), tries, err)

    def test_fetch_only_from_the_relay(self):
        def get(args):
            Path(args[args.index("-o") + 1]).write_bytes(b"hi")
            return 0, "", ""
        bridge, _ = self.make(FakeCLI({"media get": get}))
        self.assertEqual(asyncio.run(bridge.handle({"id": "r1", "op": "fetch", "url": f"{RELAY}/media/a"})),
                         {"type": "answer", "id": "r1", "code": "", "data": base64.b64encode(b"hi").decode()})
        for url in ("https://elsewhere.example/a", "http://example.communities.buzz.xyz/a", "file:///etc/passwd", ""):
            self.assertEqual(asyncio.run(bridge.handle({"id": "r1", "op": "fetch", "url": url}))["code"], "missing", url)

    def test_poll_uses_since_and_fails_after_repeated_network_errors(self):
        cli = FakeCLI()
        bridge, out = self.make(cli)
        cli.responses["messages get"] = (0, json.dumps([event("p1", "@Chip go")]), "")
        asyncio.run(bridge.poll_once())
        self.assertEqual(out, [said("p1", "go", mentioned=True)])
        args = next(c[0] for c in reversed(cli.calls) if c[0][:2] == ["messages", "get"])
        self.assertIn("--since", args)
        self.assertEqual(args[args.index("--kinds") + 1], "9")
        cli.responses["messages get"] = (2, "", '{"error":"network_error"}')
        with self.assertRaises(cb.BridgeError) as ctx:
            asyncio.run(bridge.poll_forever())
        self.assertEqual(ctx.exception.code, "connection")
        cli.responses["messages get"] = (3, "", '{"error":"auth_error"}')
        with self.assertRaises(cb.BridgeError) as ctx:
            asyncio.run(bridge.poll_forever())
        self.assertEqual(ctx.exception.code, "permissions")


FAKE_CLI = textwrap.dedent('''\
    #!/usr/bin/env python3
    import json, os, sys, time
    here = os.path.dirname(os.path.abspath(__file__))
    state = json.load(open(os.path.join(here, "state.json")))
    args = sys.argv[1:]
    data = sys.stdin.read() if "-" in args and args[:2] == ["messages", "send"] else None
    with open(os.path.join(here, "calls.jsonl"), "a") as f:
        f.write(json.dumps({"args": args, "stdin": data, "env": sorted(os.environ),
                            "key_ok": os.environ.get("BUZZ_PRIVATE_KEY") == state["token"],
                            "relay": os.environ.get("BUZZ_RELAY_URL")}) + "\\n")
    key = " ".join(args[:2]) + (" self" if args == ["users", "get"] else "")
    rc, out, err = state["responses"].get(key, [0, "[]", ""])
    if key == "messages get" and "--since" in args:
        out = json.dumps(state.get("live", []))
    sys.stdout.write(out); sys.stderr.write(err); sys.exit(rc)
''')

HARNESS = textwrap.dedent('''\
    import sys
    sys.path.insert(0, sys.argv[1])
    import channel_buzz as cb
    cb.default_resolver = lambda host: ["93.184.216.34"]
    cb.POLL_INTERVAL = 0.2
    sys.exit(cb.main())
''')


class EndToEndTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.cli = self.dir / "buzz"
        self.cli.write_text(FAKE_CLI)
        self.cli.chmod(0o755)
        self.harness = self.dir / "harness.py"
        self.harness.write_text(HARNESS)
        self.state = {"token": TOKEN, "live": [], "responses": {
            "users get self": [0, json.dumps([{"pubkey": BOT_HEX, "display_name": "Chip"}]), ""],
            "users get": [0, json.dumps([{"pubkey": OWNER_HEX, "display_name": "Owner"}]), ""],
            "channels get": [0, json.dumps({"channel_id": CHANNEL, "name": "general"}), ""],
            "messages get": [0, json.dumps([event("old", "@Chip from history", ts=int(time.time()) - 30)]), ""],
            "messages send": [0, json.dumps({"event_id": "f" * 64, "accepted": True}), ""],
        }}
        self.save()

    def tearDown(self):
        self.tmp.cleanup()

    def save(self):
        tmp = self.dir / "state.tmp"
        tmp.write_text(json.dumps(self.state))
        tmp.replace(self.dir / "state.json")

    def spawn(self, harness=True, cli=True):
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LEAK_CHECK": "should-not-reach-cli"}
        if cli:
            env["BUZZ_CLI_PATH"] = str(self.cli)
        argv = [sys.executable, "-u", str(self.harness), str(SCRIPT.parent)] if harness else [sys.executable, "-u", str(SCRIPT)]
        return subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env=env, text=True)

    def read_json(self, proc, timeout=10):
        deadline = time.time() + timeout
        line = ""
        while time.time() < deadline:
            line = proc.stdout.readline()
            if line:
                return json.loads(line)
        self.fail("timed out waiting for stdout")

    def calls(self):
        path = self.dir / "calls.jsonl"
        return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []

    def finish(self, proc, timeout=10):
        out, err = proc.communicate(timeout=timeout)
        self.assertNotIn(TOKEN, out + err)
        self.assertNotIn("from history", err)
        return proc.returncode, out, err

    def test_ready_message_reply_and_clean_eof(self):
        proc = self.spawn()
        proc.stdin.write(config() + "\n")
        proc.stdin.flush()
        self.assertEqual(self.read_json(proc), {"type": "ready"})
        self.state["live"] = [
            event("old", "@Chip from history", ts=int(time.time()) - 30),
            event("n2", "@Chip summarize today"),
        ]
        self.save()
        self.assertEqual(self.read_json(proc), said("n2", "summarize today", mentioned=True))
        proc.stdin.write(json.dumps({"id": "r1", "op": "send", "place": CHANNEL, "replyTo": "n2", "text": "Here is the summary."}) + "\n")
        proc.stdin.flush()
        self.assertEqual(self.read_json(proc), {"type": "answer", "id": "r1", "code": "", "event": "f" * 64})
        proc.stdin.close()
        rc, out, err = self.finish(proc)
        self.assertEqual(rc, 0, err)
        self.assertEqual(out, "")  # nothing else (no replays of history or non-owner messages)
        self.assertNotIn("summarize", err)
        self.assertNotIn("summary", err)
        calls = self.calls()
        sends = [c for c in calls if c["args"][:2] == ["messages", "send"]]
        self.assertEqual(len(sends), 1)
        self.assertEqual(sends[0]["args"], ["messages", "send", "--channel", CHANNEL, "--content", "-", "--reply-to", "n2"])
        self.assertEqual(sends[0]["stdin"], "Here is the summary.")
        for c in calls:
            self.assertTrue(c["key_ok"])
            self.assertEqual(c["relay"], RELAY)
            self.assertNotIn("LEAK_CHECK", c["env"])
            self.assertNotIn(TOKEN, json.dumps(c["args"]))

    def test_startup_errors_report_and_exit(self):
        cases = [("users get self", [3, "", '{"error":"auth_error","message":"invalid key ' + TOKEN + '"}'], "auth"),
                 ("users get self", [2, "", '{"error":"network_error"}'], "connection"),
                 ("channels get", [0, "null", ""], "permissions")]
        for key, response, code in cases:
            self.state["responses"][key] = response
            self.save()
            proc = self.spawn()
            proc.stdin.write(config() + "\n")
            proc.stdin.flush()
            self.assertEqual(self.read_json(proc), {"type": "error", "code": code})
            rc, out, err = self.finish(proc)
            self.assertEqual((rc, out), (1, ""), key)
            self.tearDown()
            self.setUp()

    def test_bad_address_never_runs_cli(self):
        proc = self.spawn()
        proc.stdin.write(config(address="https://10.0.0.1") + "\n")
        proc.stdin.flush()
        self.assertEqual(self.read_json(proc), {"type": "error", "code": "connection"})
        self.assertEqual(self.finish(proc)[0], 1)
        self.assertEqual(self.calls(), [])

    def test_unresolvable_host_without_harness(self):
        proc = self.spawn(harness=False)  # real resolver; offline container -> connection
        proc.stdin.write(config() + "\n")
        proc.stdin.flush()
        msg = self.read_json(proc, timeout=30)
        rc = self.finish(proc, timeout=30)[0]
        if msg == {"type": "ready"}:  # pragma: no cover - only with network + a real community
            self.skipTest("network available")
        self.assertEqual((msg, rc), ({"type": "error", "code": "connection"}, 1))

    def test_missing_cli(self):
        proc = self.spawn(cli=False)
        proc.stdin.write(config() + "\n")
        proc.stdin.close()
        out, err = proc.communicate(timeout=10)
        if shutil_which_buzz():  # pragma: no cover
            self.skipTest("a buzz CLI is installed")
        self.assertEqual((json.loads(out), proc.returncode), ({"type": "error", "code": "connection"}, 1))

    def test_sigterm_exits_cleanly(self):
        proc = self.spawn()
        proc.stdin.write(config() + "\n")
        proc.stdin.flush()
        self.assertEqual(self.read_json(proc), {"type": "ready"})
        proc.send_signal(signal.SIGTERM)
        rc, out, _ = self.finish(proc)
        self.assertEqual((rc, out), (0, ""))

    def test_eof_before_config(self):
        proc = self.spawn()
        proc.stdin.close()
        rc, out, _ = self.finish(proc)
        self.assertEqual((rc, out), (0, ""))


def shutil_which_buzz():
    import shutil
    return shutil.which("buzz") or os.path.isfile("/opt/azaris/bin/buzz")


if __name__ == "__main__":
    unittest.main()
