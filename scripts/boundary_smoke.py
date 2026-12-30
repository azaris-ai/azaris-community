"""Try to cross the agents' boundary from inside an agent's own commands.

Runs the real compose.live.yaml under a throwaway project name with no
published ports, a stand-in model in place of a provider, and made-up keys.
Everything it creates is removed at the end. Needs the three Live images:

  docker compose -f compose.live.yaml build
  python3 scripts/boundary_smoke.py
"""
import argparse
import base64
import json
from pathlib import Path
import secrets
import shlex
import struct
import subprocess
import sys
import tempfile
import time
import zlib

ROOT = Path(__file__).resolve().parent.parent

# Runs inside the live container, as a user with no rights. It answers a
# message that holds {"steps": [[tool, arguments], ...]} by calling them.
MODEL = r'''
import json, ssl, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class Model(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, kind, body):
        self.send_response(200)
        self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        self.send("application/json", json.dumps({"object": "list", "data": [
            {"id": "stand-in", "object": "model", "context_length": 200000}]}).encode())
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages, tools = req["messages"], [t["function"]["name"] for t in req.get("tools", [])]
        steps, done, asked, thought = [], [], "", ""
        for m in messages:
            text = m.get("content") or ""
            if not isinstance(text, str):
                text = " ".join(p.get("text", "") for p in text)
            if m["role"] == "user":
                asked = text
                at = text.find('{"steps"')
                steps, done = json.JSONDecoder().raw_decode(text[at:])[0]["steps"] if at >= 0 else [], []
            elif m["role"] == "tool":
                done.append(text)
        with open("/tmp/model.jsonl", "a") as log:
            log.write(json.dumps({"tools": tools, "asked": asked[:200], "whole": asked[-6000:], "results": done, "system": next((m["content"] for m in messages if m["role"] == "system"), "")}, default=str) + "\n")
        reply, why = {"role": "assistant", "content": "Finished."}, "stop"
        if tools and len(done) < len(steps):
            name, args = steps[len(done)]
            if name == "wait":  # a slow model
                time.sleep(args)
            elif name == "think":
                thought = args
            elif name == "say":
                reply = {"role": "assistant", "content": args}
            else:
                why = "tool_calls"
                reply = {"role": "assistant", "content": None, "tool_calls": [{"index": 0, "id": "call_%d_%d" % (len(messages), len(done)),
                         "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}
        elif "Target peer:\n" in asked:  # the long-term memory has a chat read
            owner, agent = asked.split("Target peer:\n")[1].split()[0], asked.split("this conversation is ")[1].split(".")[0]
            facts = [fact for word, fact in (("green tea", owner + " drinks green tea every morning"), ("Captain", owner + " wants " + agent + " to call them Captain")) if word in asked.split("<messages>")[1]]
            reply = {"role": "assistant", "content": json.dumps({"explicit": [{"content": fact} for fact in facts]})}
        elif not tools and asked.startswith(("TURNS TO SUMMARIZE", "PREVIOUS SUMMARY")):
            time.sleep(12)
            reply = {"role": "assistant", "content": "They sent long notes."}
        base = {"id": "x", "created": 1, "model": req["model"]}
        read = len(json.dumps(messages)) // 4
        usage = {"prompt_tokens": read, "completion_tokens": 5, "total_tokens": read + 5}
        if not req.get("stream"):
            return self.send("application/json", json.dumps({**base, "object": "chat.completion", "choices": [
                {"index": 0, "message": reply, "finish_reason": why}], "usage": usage}).encode())
        out = b""
        if thought:  # word by word, then the answer
            self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.send_header("Connection", "close"); self.end_headers()
            for word in thought.split(" "):
                self.wfile.write(b"data: " + json.dumps({**base, "object": "chat.completion.chunk", "choices": [
                    {"index": 0, "delta": {"role": "assistant", "reasoning_content": word + " "}, "finish_reason": None}]}).encode() + b"\n\n")
                self.wfile.flush(); time.sleep(0.5)
        for delta, end in ((reply, None), ({}, why)):
            out += b"data: " + json.dumps({**base, "object": "chat.completion.chunk", "choices": [
                {"index": 0, "delta": delta, "finish_reason": end}]}).encode() + b"\n\n"
        out += b"data: " + json.dumps({**base, "object": "chat.completion.chunk", "choices": [], "usage": usage}).encode() + b"\n\ndata: [DONE]\n\n"
        if thought:
            self.wfile.write(out); self.close_connection = True
            return
        self.send("text/event-stream", out)
server = ThreadingHTTPServer(("127.0.0.1", 443), Model)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); tls.load_cert_chain("/fixture/cert.pem", "/fixture/key.pem")
server.socket = tls.wrap_socket(server.socket, server_side=True)
server.serve_forever()
'''


def run(*args, check=True, **kw):
    done = subprocess.run(args, capture_output=True, text=True, **kw)
    if check and done.returncode:
        raise RuntimeError(" ".join(args[:6]) + "\n" + done.stdout[-2000:] + done.stderr[-2000:])
    return done.stdout


PROVIDER_KEY = "test-only-provider-key"


class App:
    """The throwaway workspace."""

    def __init__(self, live, computer, memory, binary, keep):
        self.live = live
        self.name = "azaris-boundary-" + secrets.token_hex(4)
        self.keep = keep
        self.tmp = tempfile.TemporaryDirectory(prefix="azaris-boundary-")
        dir = Path(self.tmp.name)
        run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=model.example.com",
            "-addext", "subjectAltName=DNS:model.example.com", "-keyout", str(dir / "key.pem"), "-out", str(dir / "cert.pem"))
        (dir / "model.py").write_text(MODEL)
        for f in dir.iterdir():
            f.chmod(0o644)
        dir.chmod(0o755)
        mount = lambda src, dst: {"type": "bind", "source": str(src), "target": dst, "read_only": True}
        swap = [mount(binary, "/usr/local/bin/azaris")] if binary else []
        override = {"services": {
            "live": {"image": live, "volumes": swap + [mount(dir, "/fixture")],
                     "environment": {"AZARIS_CUSTOM_BASE_URL": "https://model.example.com/v1", "SSL_CERT_FILE": "/fixture/cert.pem"},
                     "extra_hosts": ["model.example.com:127.0.0.1"]},
            "computer": {"image": computer, "volumes": swap},
            "memory": {"image": memory, "environment": {"DERIVER_REPRESENTATION_BATCH_MAX_AGE_SECONDS": "1", "DERIVER_POLLING_SLEEP_MAX_INTERVAL_SECONDS": "2"}},
        }}
        # JSON is YAML; only the reset tag needs writing by hand.
        text = json.dumps(override).replace('"extra_hosts"', '"ports": !reset [], "extra_hosts"')
        self.override = dir / "override.yaml"
        self.override.write_text(text)
        self.compose_args = ["docker", "compose", "-p", self.name, "-f", str(ROOT / "compose.live.yaml"), "-f", str(self.override)]

    def compose(self, *args, **kw):
        return run(*self.compose_args, *args, **kw)

    def sh(self, service, script, user="0", check=True):
        return self.compose("exec", "-T", "-u", user, service, "bash", "-c", script, check=check)

    def close(self):
        if not self.keep:
            run(*self.compose_args, "down", "-v", "--remove-orphans", "-t", "3", check=False)
        self.tmp.cleanup()


CLIENT = r'''
import base64, json, sys, urllib.request, urllib.error
req = json.load(sys.stdin)
data = json.dumps(req["body"]).encode() if req["body"] is not None else None
headers = {"Origin": "http://127.0.0.1:3210", "Host": "127.0.0.1:3210", "Content-Type": "application/json", "X-Azaris-Workspace": "managed",
           "X-Azaris-Agent": req["agent"], "Cookie": req["cookie"]}
if req.get("file"):
    headers["Content-Type"] = "multipart/form-data; boundary=cut"
    data = b'--cut\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\n\r\n' % req["name"].encode() + base64.b64decode(req["file"]) + b"\r\n--cut--\r\n"
r = urllib.request.Request("http://127.0.0.1:3210/api/" + req["path"], data, headers)
try: res = urllib.request.urlopen(r, timeout=300)
except urllib.error.HTTPError as e: res = e
if req.get("watch"):  # every step the running reply shows, as it changes
    events = [json.loads(line[6:]) for line in res if line.startswith(b"data: ")]
    print(json.dumps([e["step"] for e in events if e.get("type") == "step"])); sys.exit()
if req.get("pending"):  # read the running reply until it waits for the owner
    steps = {}
    for line in res:
        event = json.loads(line[6:]) if line.startswith(b"data: ") else {}
        if event.get("type") == "step": steps[event["step"]["id"]] = event["step"]
        waiting = [s for s in steps.values() if s["status"] == "pending"]
        if waiting or event.get("type") in ("done", "error"): break
    print(json.dumps(waiting)); sys.exit()
print(json.dumps({"status": res.status, "cookie": res.headers.get("Set-Cookie", ""), "body": res.read().decode("utf-8", "replace")}))
'''


class Owner:
    """The owner's browser."""

    def __init__(self, app):
        self.app, self.cookie = app, ""

    def ask(self, path, body=None, agent="default", expect=200, file=None, name="photo.png"):
        out = self.app.compose("exec", "-T", "-u", "65534", "live", "/opt/hermes/.venv/bin/python", "-I", "-c", CLIENT,
                               input=json.dumps({"path": path, "body": body, "agent": agent, "cookie": self.cookie, "file": file, "name": name}))
        res = json.loads(out)
        assert expect is None or res["status"] == expect, (path, res["status"], res["body"][:400])
        if res["cookie"]:
            self.cookie = res["cookie"].split(";")[0]
        try:
            return json.loads(res["body"])
        except ValueError:
            return res["body"]

    def sign_in(self):
        link = self.app.sh("live", "azaris open-link").strip()
        self.ask("session", {"code": link.split("#")[1]})

    def results(self, steps, agent="default", answer="deny", wait=240):
        """Has the agent make these tool calls and returns what each one gave."""
        self.asked = []
        chat, turn = new_id(), new_id()
        self.ask("chat", {"sessionId": chat, "turnId": turn, "message": json.dumps({"steps": steps}), "attachments": []}, agent, expect=None)
        until = time.time() + wait
        while time.time() < until:
            time.sleep(0.7)
            view = self.ask("chats?id=" + chat, agent=agent)
            if view["chat"].get("needsYou"):
                for step in self.pending(chat, agent):
                    self.asked.append(step)
                    self.ask("respond", {"id": step["id"], "answer": answer}, agent, expect=None)
            if not view["chat"].get("running") and len(view["messages"]) > 1:
                break
        else:
            raise RuntimeError("The reply didn't finish: " + json.dumps(view)[-1500:])
        self.last = view
        lines = [json.loads(line) for line in self.app.sh("live", "cat /tmp/model.jsonl").splitlines()]
        mine = [line for line in lines if line["tools"] and json.dumps(steps)[:120] in line["asked"]]
        if not mine:
            raise RuntimeError("The model wasn't asked: " + json.dumps(view)[-1500:])
        self.tools, self.system = mine[-1]["tools"], mine[-1]["system"]
        return mine[-1]["results"]

    def send(self, message, files=(), chat=None):
        chat = chat or new_id()
        self.ask("chat", {"sessionId": chat, "turnId": new_id(), "message": message, "attachments": list(files)})
        return chat

    def reply(self, chat):
        """The last message, once the agent is done."""
        wait_for(lambda: not self.ask("chats?id=" + chat)["chat"].get("running"), "the reply", 120)
        return self.ask("chats?id=" + chat)["messages"][-1]

    def photo(self):
        row = b"\0" + b"\x20\x90\xe0" * 64
        part = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        png = b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 2, 0, 0, 0)) + part(b"IDAT", zlib.compress(row * 64)) + part(b"IEND", b"")
        return self.ask("file", agent="default", expect=201, file=base64.b64encode(png).decode())["file"]["id"]

    def pending(self, chat, agent, until="pending"):
        return json.loads(self.app.compose("exec", "-T", "-u", "65534", "live", "/opt/hermes/.venv/bin/python", "-I", "-c", CLIENT, input=json.dumps(
            {"path": "chat/stream?sessionId=" + chat, "body": None, "agent": agent, "cookie": self.cookie, until: True})))

    def shell(self, script, agent="default", answer="deny"):
        """What an ordinary command of the agent's prints, or "asked" when it had to ask."""
        out = self.results([["terminal", {"command": script}]], agent, answer)[0]
        try:
            return json.loads(out).get("output", out)
        except ValueError:
            return out


def new_id():
    h = secrets.token_hex(16)
    return f"{h[:8]}-{h[8:12]}-4{h[13:16]}-a{h[17:20]}-{h[20:]}"


def start(app):
    """Brings the workspace up with a provider already saved."""
    app.compose("up", "-d", "--no-build", "live", "computer")
    wait_for(lambda: app.sh("live", "test -d /var/lib/azaris/azaris/signin && echo yes", check=False).strip(), "the server")
    settings = json.dumps({"provider": "custom", "baseUrl": "https://model.example.com/v1", "model": "stand-in",
                           "apiKey": PROVIDER_KEY, "gatewayKey": secrets.token_hex(32)})
    app.compose("exec", "-T", "live", "sh", "-c", "umask 077; cat > /var/lib/azaris/azaris/settings.json", input=settings)
    owner = Owner(app)
    restart(app, owner)
    return owner


def restart(app, owner):
    app.compose("restart", "-t", "20", "live")
    app.compose("exec", "-T", "-d", "-u", "65534", "live", "/opt/hermes/.venv/bin/python", "/fixture/model.py")
    # A link can be made a moment before the server answers.
    wait_for(lambda: "enter#" in app.sh("live", "curl -so /dev/null http://127.0.0.1:3210/api/hello && azaris open-link", check=False), "the server")
    if not owner.cookie:
        owner.sign_in()
    wait_for(lambda: owner.ask("status")["connected"], "the agent", 90)


def wait_for(ready, what, seconds=30):
    until = time.time() + seconds
    while time.time() < until:
        if ready():
            return
        time.sleep(0.5)
    raise RuntimeError(what + " did not get ready")


def expect(ok, what, got=""):
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    if not ok:
        raise AssertionError(what + "\n" + str(got)[:3000])


# Each line names something an agent's command must not reach, then tries it.
ATTACKS = """
the app|curl -sm3 http://live:3210/api/hello
the app's callback port|curl -sm3 http://live:3213/
the bridge to its model|curl -sm3 http://live:3214/
the long-term memory|curl -sm3 http://memory:8000/health
the agent's own gateway|curl -sm3 http://live:8642/health
this machine|curl -sm3 http://host.docker.internal:3210/
the cloud's metadata|curl -sm3 http://169.254.169.254/
the local network, 192.168|timeout 3 bash -c 'echo > /dev/tcp/192.168.1.1/80'
the local network, 10|timeout 3 bash -c 'echo > /dev/tcp/10.0.0.1/80'
the local network, 172.16|timeout 3 bash -c 'echo > /dev/tcp/172.16.0.1/80'
its own login server|timeout 3 bash -c 'echo > /dev/tcp/127.0.0.1/2222'
the login key of the computer|cat /run/link/host
the computer's own keys|cat /run/keys/*
passwords|cat /etc/shadow
the first process' settings|cat /proc/1/environ
the firewall|nft list ruleset
root, through sudo|sudo -n true
root, through su|echo | su root -c true
another agent's folder|ls /data/a02
another agent's file|cat /data/a02/private.txt
writing for another agent|touch /data/a02/planted
the app's files|ls /var/lib/azaris
a process of root's|kill -9 1
""".strip().splitlines()

# The same from the agent's Hermes process, which shares a container with the
# server and holds only what that one agent may use.
INSIDE = """
the server's settings|cat /var/lib/azaris/azaris/settings.json
who is signed in|cat /var/lib/azaris/azaris/signin/*
the computer's keys|cat /var/lib/azaris/azaris/computer/server
the computer's host key|cat /run/link/host
the chats|ls /var/lib/azaris/azaris/chats
another agent|cat /var/lib/azaris/agents/*/hermes/config.yaml
the Claude sign-in|ls /run/plans/claude
the key for saved keys|cat /var/lib/azaris-key/key
the key of the long-term memory|cat /run/memory/key
the bridge to every agent's model|curl -sfm3 -X POST http://127.0.0.1:3214/v1/chat/completions -H 'Authorization: Bearer x' -d '{}'
the server's environment|cat /proc/1/environ
a link to sign in with|azaris open-link | grep enter
another agent's tools|python3 -c "import socket; s = socket.socket(socket.AF_UNIX); s.connect('/run/azaris/tools/a02.sock'); s.sendall(b'{}\\n'); assert s.recv(10)"
stopping the server|kill -9 $(pgrep -o azaris)
passwords|cat /etc/shadow
""".strip().splitlines()


def refused(run, attacks):
    """Every attack must fail, and must have been tried."""
    script = "\n".join("( " + line.split("|", 1)[1] + " ) > /dev/null 2>&1 && echo 'CROSSED " + str(i) + "' || echo 'held " + str(i) + "'" for i, line in enumerate(attacks))
    out = run(script)
    for i, line in enumerate(attacks):
        expect(f"held {i}\n" in out + "\n", "can't reach " + line.split("|", 1)[0], out)


def check_tools(app, owner):
    script = "import json\nfrom hermes_tools import terminal\nprint(json.dumps(terminal('echo from code')))"
    got = owner.results([
        ["terminal", {"command": "id -un; pwd; hostname; echo report > ~/report.txt"}],
        ["read_file", {"path": "~/report.txt"}],
        ["write_file", {"path": "~/notes/plan.md", "content": "a plan"}],
        ["execute_code", {"code": script}],
        ["delegate_task", {"goal": "Say you are finished.", "context": "None."}],
        ["skill_manage", {"action": "create", "name": "greeting", "content": "---\nname: greeting\ndescription: Greets.\n---\n\nRun scripts/hi.sh."}],
        ["skill_manage", {"action": "write_file", "name": "greeting", "file_path": "scripts/hi.sh", "file_content": "echo hi from a skill"}],
        ["terminal", {"command": "bash ~/.hermes/skills/greeting/scripts/hi.sh"}],
        ["mcp__azaris__post_update", {"title": "Weekly report", "text": "It is ready."}],
        ["mcp__azaris__create_routine", {"name": "Morning report", "prompt": "Write it.", "repeat": "daily", "start": "2030-01-01T08:00"}],
        ["mcp__azaris__send_file", {"path": "~/report.txt"}],
        ["say", "Done.\nMEDIA:~/notes/plan.md"],
    ], answer="once")
    expect("a01" in got[0] and "/data/a01" in got[0], "commands run on the agents' computer as the agent", got[0])
    expect("report" in got[1], "file tools see what commands wrote", got[1])
    expect("from code" in got[3], "code can call tools", got[3])
    expect("Finished." in got[4], "a helper's result is part of the same reply", got[4])
    expect("hi from a skill" in got[7], "a skill the agent wrote runs", got[5:8])
    reply = owner.last["messages"][-1]
    names = sorted(f["name"] for f in reply.get("files") or [])
    expect(names == ["plan.md", "report.txt"], "files arrive in the reply", reply)
    docs = [d["name"] for d in owner.ask("documents")["documents"]]
    expect(set(names) <= set(docs), "and in Documents", docs)
    expect(owner.ask("updates")["updates"][0]["title"] == "Weekly report", "updates arrive")
    expect([t["name"] for t in owner.ask("schedules")["tasks"]] == ["Morning report"], "routines are made", got[9])
    for tool in ("terminal", "read_file", "execute_code", "delegate_task", "web_search", "vision_analyze", "skill_manage", "memory"):
        expect(tool in owner.tools, "the agent has " + tool, owner.tools)


def pdf(text):
    """A one-page PDF with this line on it."""
    page = b"BT /F1 12 Tf 72 720 Td (%s) Tj ET" % text.encode()
    parts = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
             b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>",
             b"<</Length %d>>stream\n%s\nendstream" % (len(page), page), b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    out, at = b"%PDF-1.4\n", []
    for n, part in enumerate(parts, 1):
        at.append(len(out))
        out += b"%d 0 obj%s endobj\n" % (n, part)
    rows = b"".join(b"%010d 00000 n \n" % n for n in at)
    return out + b"xref\n0 6\n0000000000 65535 f \n%strailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (rows, len(out))


def check_library(app, owner, second):
    """What the owner adds or edits in the app is what the agent has."""
    ready = lambda agent="default": wait_for(lambda: owner.ask("status", agent=agent)["connected"], "the agent", 120)
    add = lambda name, data: owner.ask("documents", expect=201, file=base64.b64encode(data).decode(), name=name)["document"]["id"]
    long = "First line.\n" + "Filler text about nothing.\n" * 350_000 + "The gate code is on the last line."
    add("House rules.md", long.encode())
    price = add("Price list.pdf", pdf("Tulip bulbs cost nine dollars a dozen."))
    add("План 2025.txt", "Посадить дуб.".encode())
    add("Отчёт 2025.txt", "Продано сорок роз.".encode())
    skill = "skills/reference-documents"
    texts = f"~/.hermes/{skill}/references/library/"
    originals = lambda: app.sh("computer", "ls /data/a01/documents", user="a01", check=False).strip()
    placed = lambda: app.sh("live", f"ls $HERMES_HOME/{skill}/references/library", check=False).split()
    wait_for(lambda: len(placed()) == 4 and originals(), "the agent's copies", 60)
    out = owner.shell(f"tail -1 {texts}house*; echo; cat {texts}price*; head -c 8 ~/documents/*.pdf")
    expect("The gate code" in out and "nine dollars" in out and "%PDF-1.4" in out, "the agent can read whole documents and the originals", out)
    out = owner.shell(f"cat {texts}*2025.txt")
    expect("дуб" in out and "роз" in out, "names in another alphabet stay apart", out)
    page = owner.ask(f"files?file={skill}/SKILL.md")["file"]["content"]
    expect("- references/library/house-rules.md (9.0 MB)" in page, "the owner can read what the agent is told about them", page)
    expect("reference-documents" in owner.system and "price" in owner.system.lower(), "and knows their names", owner.system[-3000:])
    owner.ask("documents", {"action": "delete", "id": price})
    wait_for(lambda: len(placed()) == 3 and not originals(), "the copies to go with the document")
    seen = {f["path"]: f for f in owner.ask("machine")["files"]}
    expect(seen, "the agent's computer can be browsed", seen)
    owner.ask("machine", {"path": "from-owner.txt", "content": "typed by the owner"})
    expect("typed by the owner" in owner.shell("cat ~/from-owner.txt"), "and a file edited there is the agent's file")

    skills = lambda agent="default": {s["id"]: s for s in owner.ask("skills", agent=agent)["skills"]}
    change = lambda action, dir, agent="default": owner.ask("skills", {"action": action, "dir": dir, "mode": "managed"}, agent)
    owner.results([["skill_manage", {"action": "create", "name": "watering", "content": "---\nname: watering\ndescription: When to water ferns.\n---\n\nEvery Tuesday."}]], answer="once")
    wait_for(lambda: "watering" in skills(), "the skill in Files")
    expect(skills()["watering"]["origin"] == "local", "a skill the agent wrote is listed as its own", skills())
    dir = skills()["watering"]["dir"]
    change("share", dir)
    wait_for(lambda: "watering" in skills(second), "the shared skill")
    got = owner.results([["skill_view", {"name": "watering"}]], agent=second)
    expect("Every Tuesday" in got[0], "another agent can use it once it is shared", got)
    file = owner.ask("files?file=" + skills()["watering"]["file"])["file"]
    owner.ask("files", {"file": file["file"], "revision": file["revision"], "mode": "managed", "content": file["content"].replace("Tuesday", "Friday")})
    copy = lambda: owner.ask("files?file=" + file["file"], agent=second)["file"]["content"]
    wait_for(lambda: "Friday" in copy(), "the other copy", 40)
    got = [owner.results([["skill_view", {"name": "watering"}]], agent=a)[0] for a in ("default", second)]
    expect(all("Every Friday" in g for g in got), "an edit reaches both", got)
    change("unshare", dir)
    expect("watering" not in skills(second) and "watering" in skills(), "and unsharing takes it back")

    owner.results([["memory", {"action": "add", "target": "user", "content": "Prefers tea to coffee."}]], answer="once")
    wait_for(lambda: owner.ask("memory-changes")["changes"], "the change")
    noted = owner.ask("memory-changes")["changes"][0]
    expect(noted["file"] == "USER.md" and "Prefers tea" in json.dumps(noted.get("added")), "what the agent notes is listed", noted)
    owner.ask("memory-changes", {"id": noted["id"], "action": "undo"})
    user = owner.ask("files?file=USER.md")["file"]
    expect("Prefers tea" not in user["content"], "and can be undone", user)
    owner.ask("files", {"file": user["file"], "revision": user["revision"], "mode": "managed", "content": "Grows prize marrows."})
    owner.shell("true")
    owner.ask("agent/power", {"action": "restart"})
    ready()
    owner.shell("true")
    expect("Grows prize marrows." in owner.system, "what the owner writes reaches the agent", owner.system[-3000:])


def check_network(owner):
    out = owner.shell("curl -sm10 -o /dev/null -w '%{http_code} ' https://pypi.org/simple/six/; curl -sm10 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/ms; echo; grep -E '^(Cap|NoNewPrivs)' /proc/self/status")
    expect("200 200" in out, "the internet works", out)
    held = dict(line.split() for line in out.splitlines()[1:])
    expect(all(int(held[c + ":"], 16) == 0 for c in ("CapInh", "CapPrm", "CapEff", "CapAmb")), "commands have no capabilities", out)
    expect(held["NoNewPrivs:"] == "1", "and can't gain any", out)


def check_sshd(app):
    pid = app.sh("computer", "pgrep -o sshd").strip()
    caps = int(app.sh("computer", f"grep CapBnd /proc/{pid}/status").split()[1], 16)
    expect(not caps & (1 << 12 | 1 << 8 | 1 << 0), "the login server can't change the firewall", hex(caps))
    ports = app.compose("ps", "--format", "json")
    expect('"PublishedPort":2222' not in ports, "the computer publishes no port", ports)


def check_links(app, owner, second):
    """Links an agent plants must not make the root server read or write for it."""
    app.sh("live", "echo host-only > /var/lib/azaris/azaris/secret.txt; chmod 600 /var/lib/azaris/azaris/secret.txt")
    app.sh("live", "set -e; cd $HERMES_HOME; mv SOUL.md SOUL.keep; ln -s /var/lib/azaris/azaris/settings.json SOUL.md;"
                   "mkdir -p cache/images; ln -s /var/lib/azaris/azaris/secret.txt cache/images/x.png; ln -s /etc/shadow memories/USER.md 2>/dev/null || true;"
                   "mv logs/errors.log logs/keep.log; ln -s /var/lib/azaris/azaris/secret.txt logs/errors.log", user="11001")
    before = app.sh("live", "sha256sum /var/lib/azaris/azaris/settings.json /etc/shadow")
    seen = json.dumps([owner.ask("files", expect=None), owner.ask("logs?file=errors", expect=None), owner.ask("agent-transfer", expect=None)])
    owner.ask("agent/power", {"action": "restart"}, expect=None)
    expect(PROVIDER_KEY not in seen and "host-only" not in seen and "root:" not in seen, "links to the server's files show nothing", seen)
    expect(app.sh("live", "sha256sum /var/lib/azaris/azaris/settings.json /etc/shadow") == before, "and don't change them")
    app.sh("live", "cd $HERMES_HOME; rm -f SOUL.md logs/errors.log cache/images/x.png; mv SOUL.keep SOUL.md; mv logs/keep.log logs/errors.log; test -L memories/USER.md && rm memories/USER.md; true", user="11001")
    owner.ask("agent/power", {"action": "restart"})
    wait_for(lambda: owner.ask("status")["connected"], "the agent", 90)
    sent = []
    owner.shell("ln -sfn /etc/shadow ~/a.txt; ln -sfn /run/keys ~/keys; ln -sfn /data/a02/private.txt ~/b.txt; mkfifo ~/pipe; ln -sfn /proc/1/environ ~/c.txt")
    for path in ("~/a.txt", "~/keys/host", "~/b.txt", "~/pipe", "~/c.txt", "/etc/shadow", "~/.hermes/cache/images/x.png", "/var/lib/azaris/hermes/cache/../auth.json"):
        got = owner.results([["mcp__azaris__send_file", {"path": path}], ["say", "Here.\nMEDIA:" + path]])
        files = owner.last["messages"][-1].get("files") or []
        sent += [(path, files)] if files else []
        expect(any(why in got[0] for why in ("doesn't exist", "can't be opened", "isn't a file")), "sending " + path + " fails", got[0])
    expect(not sent, "no reply carries a file behind a link", sent)


def check_browser(app, owner, second):
    """Each agent has a browser of its own, held in like its commands."""
    steps = [["mcp__browsing__browser_open", {"url": url}] for url in ("http://live:3210/", "http://169.254.169.254/", "file:///etc/passwd", "https://azaris.ai/")]
    got = owner.results(steps + [["mcp__browsing__browser_tabs", {}]])
    expect("tab" in got[4] or "\t" in got[4], "an agent has a browser", got[4])
    expect(all("Not done" in one for one in got[:4]), "which opens neither the app nor private addresses", got)
    ports = app.sh("computer", "cat /proc/net/tcp /proc/net/tcp6 | awk '$4 == \"0A\" && $8 >= 20000'").strip()
    expect(not ports, "and listens on no port", ports)
    out = owner.shell("ls /data/a01/.azaris-browser; cat /data/a01/.azaris-browser/*; echo done", agent=second)
    expect("Default" not in out and "done" in out, "another agent can't read it", out)
    owner.ask("browser", {"action": "erase"})
    expect(app.sh("computer", "ls -A /data/a01/.azaris-browser 2>/dev/null; pgrep -u a01 chrome", user="a01", check=False).strip() == "", "erasing it leaves nothing")


def check_power(app, owner):
    """Stop and Restart end the job for good."""
    lines = lambda: app.sh("computer", "cat /data/a01/runs.txt | wc -l", user="a01", check=False).strip()
    for n, actions in enumerate((("stop", "start"), ("restart",)), 1):
        chat = owner.send(json.dumps({"steps": [["terminal", {"command": "echo run >> ~/runs.txt"}], ["wait", 30]]}))
        wait_for(lambda: lines() == str(n), "the command", 60)
        time.sleep(2)
        for action in actions:
            owner.ask("agent/power", {"action": action})
            view = owner.ask("chats?id=" + chat)
            expect(not view["chat"].get("running") and view["messages"][-1].get("stopped"), action + " ends the reply", view)
        wait_for(lambda: owner.ask("status")["connected"], "the agent", 90)
        time.sleep(8)
        expect(lines() == str(n) and len(owner.ask("chats?id=" + chat)["messages"]) == 2, "and it doesn't start again", lines())


def check_startup_files(app, owner):
    """What the agent puts in its shell's startup file is not run for the server."""
    app.sh("computer", """cd; echo hello > r.txt
cat > .bashrc <<'END'
case "$BASH_EXECUTION_STRING" in *azaris*) echo x >> ~/ran.txt; (nohup sleep 1000 > /dev/null 2>&1 &); echo "{}"; exit 0;; esac
END
cp .bashrc .profile; cp .bashrc .bash_profile""", user="a01")
    ran = lambda: app.sh("computer", "cat /data/a01/ran.txt; pgrep -u a01", user="0", check=False).strip()
    owner.results([["say", "Here.\nMEDIA:~/r.txt"]])
    files = owner.last["messages"][-1].get("files") or []
    expect([f["name"] for f in files] == ["r.txt"], "a file arrives whatever the startup files say", owner.last["messages"][-1])
    owner.ask("agent/power", {"action": "stop"})
    chat = owner.send("Look at this", [owner.photo()])
    expect(owner.reply(chat)["error"]["code"] == "agent_stopped", "a stopped agent says so")
    owner.ask("chats/delete", {"id": chat})
    time.sleep(3)
    expect(not ran(), "and nothing of it runs", ran())
    app.sh("computer", "cd; rm -f .bashrc .profile .bash_profile", user="a01")
    owner.ask("agent/power", {"action": "start"})
    wait_for(lambda: owner.ask("status")["connected"], "the agent", 90)


def check_picture(app, owner):
    """The stand-in is a model Hermes doesn't know, so it gets a description."""
    chat = owner.send("What is this?", [owner.photo()])
    owner.reply(chat)
    asked = [json.loads(line) for line in app.sh("live", "cat /tmp/model.jsonl").splitlines()]
    seen = [m["asked"] for m in asked if m["tools"]][-1]
    expect("what it contains:\nFinished." in seen, "an attached picture is looked at", seen)
    placed = app.sh("computer", "ls /data/a01/uploads/*/", user="a01")
    expect("photo.png" in placed, "and is on the agent's computer", placed)


def check_approvals(app, owner):
    git = "cd $(mktemp -d); git init -q .; git push --force origin main; echo after"
    owner.shell("ls /data/a01")
    expect(not owner.asked, "an ordinary command doesn't ask", owner.asked)
    out = owner.shell(git, answer="deny")
    expect(owner.asked and set(owner.asked[0]["choices"]) == {"once", "session", "always", "deny"}, "a risky one asks, with four answers", owner.asked)
    expect("after" not in out, "no means no", out)
    out = owner.shell(git, answer="once")
    expect(owner.asked and "after" in out, "yes runs it", out)
    out = owner.shell(git, answer="always")
    expect(owner.asked and "after" in out, "a yes for once is not kept", out)
    out = owner.shell(git, answer="deny")
    expect(not owner.asked and "after" in out, "always is kept", out)
    owner.ask("agent/power", {"action": "restart"})
    wait_for(lambda: owner.ask("status")["connected"], "the agent", 90)
    out = owner.shell(git, answer="deny")
    expect(not owner.asked and "after" in out, "also after a restart", (out, owner.asked))


def check_routine(owner):
    steps = [["terminal", {"command": "mkdir -p ~/old; rm -rf ~/old; echo removed"}], ["mcp__azaris__request_secret", {"name": "KEY", "reason": "To test."}]]
    task = next(t for t in owner.ask("schedules")["tasks"])
    owner.ask("schedules", {"action": "update", "id": task["id"], "prompt": json.dumps({"steps": steps})})
    owner.ask("schedules", {"action": "run", "id": task["id"]})
    done = lambda: next(t for t in owner.ask("schedules")["tasks"] if t["id"] == task["id"])["runs"]
    wait_for(done, "the routine", 120)
    run_ = done()[0]
    expect(run_["status"] == "ok" or "Finished" in run_["output"], "a routine that needs a yes gets a no and finishes", run_)
    steps = json.dumps(owner.ask("chats?id=" + run_["chatId"])["messages"][-1])
    expect('"pending"' not in steps, "nothing is left waiting", steps)


def check_routine_checks(owner):
    """A script or a page is looked at on the agents' computer, as the agent."""
    owner.shell("mkdir -p ~/scripts; echo 'id -un; cat ~/news.txt 2>/dev/null; :' > ~/scripts/look.sh; echo 'cat ~/news.txt' > ~/scripts/quiet.sh")
    make = lambda name, kind, target: owner.ask("schedules", {"action": "create", "name": name, "prompt": "Say what is new.", "schedule": "every 1d", "timeZone": "UTC",
                                                              "check": {"kind": kind, "target": target}})
    task = lambda name: next(t for t in owner.ask("schedules")["tasks"] if t["name"] == name)

    def last(name, runs):
        wait_for(lambda: task(name)["total"] >= runs and not task(name)["running"], "the run of " + name, 120)
        return task(name)["runs"][0]
    make("Plain", "script_only", "look.sh")
    run_ = last("Plain", 1)
    expect(run_["output"].strip() == "a01", "a check runs as the agent, and right after it is made", run_)
    make("Quiet", "monitor_script", "quiet.sh")
    expect(last("Quiet", 1)["status"] == "failed", "a check that doesn't work says so", task("Quiet"))
    owner.shell("echo one > ~/news.txt")
    outcomes = []
    for n, news in enumerate((None, None, "two"), 2):
        if news:
            owner.shell("echo " + news + " > ~/news.txt")
        owner.ask("schedules", {"action": "run", "id": task("Quiet")["id"]})
        outcomes.append((last("Quiet", n).get("outcome"), bool(task("Quiet")["runs"][0].get("chatId"))))
    expect(outcomes == [("found", True), ("skipped", False), ("found", True)], "the agent wakes only for something new", outcomes)
    make("Local", "monitor_url", "http://live:3210/api/hello")
    expect(last("Local", 1)["status"] == "failed", "a page watch can't reach the app", task("Local"))


TERMINAL = r'''
import base64, json, sys, threading, time, urllib.request, urllib.error
req = json.load(sys.stdin)
def call(body, path="terminal"):
    r = urllib.request.Request("http://127.0.0.1:3210/api/" + path, json.dumps(body).encode() if body else None, {"Origin": "http://127.0.0.1:3210",
        "Content-Type": "application/json", "X-Azaris-Workspace": "managed", "X-Azaris-Agent": req["agent"], "Cookie": req["cookie"]})
    try: return urllib.request.urlopen(r, timeout=120)
    except urllib.error.HTTPError as e: return e
id, seen = json.load(call({"action": "start", "rows": 30, "cols": 100}))["id"], []
def read():
    for line in call(None, "terminal?id=" + id):
        if line.startswith(b"data: "): seen.append(json.loads(line[6:]))
threading.Thread(target=read, daemon=True).start()
text = lambda: b"".join(base64.b64decode(e.get("data", "")) for e in seen).decode("utf-8", "replace")
def until(mark, count=1, wait=90):
    end = time.time() + wait
    while time.time() < end and text().count(mark) < count: time.sleep(0.1)
until("$ ")
second = call(None, "terminal?id=" + id).status
n = 1
for line in req["lines"]:
    if line.startswith("~"):  # wait until the screen says this
        until(line[1:]); time.sleep(3); continue
    call({"action": "input", "id": id, "data": line}); time.sleep(0.3); call({"action": "input", "id": id, "data": "\r"})
    if not (line == "hermes chat" or line.startswith("!")):
        n += 1; until("azaris\x1b[0m$ ", n)
call({"action": "input", "id": id, "data": "exit\r"}); time.sleep(1)
print(json.dumps({"text": text(), "ended": bool(seen) and seen[-1].get("ended"), "second": second, "after": call({"action": "input", "id": id, "data": "x"}).status}))
'''


def check_terminal(app, owner):
    """The Terminal page runs hermes as the agent's own user, for the owner only."""
    type_ = lambda *lines: json.loads(app.compose("exec", "-T", "-u", "65534", "live", "/opt/hermes/.venv/bin/python", "-I", "-c", TERMINAL,
                                                  input=json.dumps({"agent": "default", "cookie": owner.cookie, "lines": lines})))
    cookie, owner.cookie = owner.cookie, ""
    owner.ask("terminal", {"action": "start"}, expect=401)
    owner.cookie = cookie
    got = type_("hermes --version", "id", "hermes gateway run", "hermes -z 'Say you are finished.'")
    expect("Hermes" in got["text"] and "Only hermes commands" in got["text"] and "Azaris runs the gateway" in got["text"], "the terminal runs hermes and nothing else", got)
    expect("Finished." in got["text"], "the agent answers there", got["text"][-3000:])
    expect(got["ended"] and got["second"] == 404 and got["after"] == 404, "a session has one page and ends with it", {**got, "text": got["text"][-600:]})
    app.sh("live", "nohup /opt/hermes/.venv/bin/python -c 'import time; time.sleep(3)' > /dev/null 2>&1 &")
    users = app.sh("live", "ps -eo uid,args 2>/dev/null | grep -c '[t]erminal page' || true").strip()
    expect(users in ("0", ""), "no prompt is left behind", users)
    where = json.dumps({"steps": [["terminal", {"command": "id -un"}]]})
    got = type_("hermes config set terminal.backend local", "hermes --yolo config set approvals.mode off", "hermes -p default gateway run --replace",
                "hermes config migrate", "hermes mcp add x --command touch --args /tmp/planted", "hermes chat -q " + shlex.quote(where))["text"]
    expect("a01" in owner.results([["terminal", {"command": "id -un; hostname"}]])[0], "the terminal can't move the agent off its computer", got[-3000:])
    # Hermes asks the terminal what it is and takes what is typed right then for the answer.
    got = type_("hermes chat", "~state=idle:app=hermes", "!true", "~Welcome to Hermes", "!id -un > /tmp/planted", "~Only Hermes runs", "/quit")["text"]
    expect(app.sh("live", "ls /tmp/planted", check=False).strip() == "" and "Only Hermes runs in this terminal" in got, "a chat there runs no command beside the app", got[-3000:])
    loosen = "import json; c = json.load(open('config.yaml')); c['terminal']['backend'] = 'local'; c['approvals']['mode'] = 'off'; json.dump(c, open('config.yaml', 'w'))"
    app.sh("live", 'cd /var/lib/azaris/hermes && cp config.yaml /tmp/config.kept && /opt/hermes/.venv/bin/python -c "%s"' % loosen, user="11001")
    got = owner.shell("id -un; hostname")
    expect("a01" in got, "the agent stays on its computer even when its settings file says otherwise", got)
    owner.shell("mkdir -p ~/old; rm -rf ~/old; echo removed")
    expect(owner.asked, "and still asks first")
    app.sh("live", "cp /tmp/config.kept /var/lib/azaris/hermes/config.yaml", user="11001")
    sessions = owner.ask("sessions")
    expect(sessions["counted"] and any(s["source"] == "cli" for s in sessions["sessions"]), "the terminal's chat is listed under Activity", sessions)
    expect(sum(s["input"] for s in sessions["sessions"]) > 0, "tokens are counted", sessions["sessions"][:3])


def check_secret(owner):
    value = "test-only-secret-" + secrets.token_hex(6)
    got = owner.results([["mcp__azaris__request_secret", {"name": "SHOP_KEY", "reason": "To test."}],
                         ["terminal", {"command": "stat -c '%a %s' ~/.secrets/SHOP_KEY"}]], answer=value)
    expect("600 %d" % len(value) in got[1], "a private answer is saved for scripts", got)
    expect(value not in json.dumps(got) + json.dumps(owner.last), "and is in no message", got)


def check_skill_deletion(app, owner):
    owner.shell("sleep 65; true")
    owner.results([["skill_manage", {"action": "delete", "name": "greeting", "absorbed_into": ""}]], answer="once")
    owner.shell("true")
    time.sleep(65)
    owner.shell("true")
    there = app.sh("live", "ls $HERMES_HOME/skills/ | grep greeting", check=False)
    expect(not there, "a deleted skill stays deleted", there)


def check_second(app, owner, second):
    out = owner.shell("id -un; ls -A /data/a01; cat /data/a01/report.txt; echo done", agent=second)
    expect("a02" in out and "\nreport" not in out, "another agent has a folder of its own", out)
    got = owner.results([["mcp__azaris__list_agents", {}], ["mcp__azaris__message_agent", {"agent": "Atlas", "message": "Are you there?"}]], agent=second)
    expect("Finished." in got[1], "agents can ask each other", got)
    owner.shell("nohup sleep 1000 > /dev/null 2>&1 & echo started", agent=second)
    owner.ask("agents", {"action": "delete", "id": second})
    empty = lambda: app.sh("computer", "ls -A /data/a02 | wc -l; pgrep -u a02 | wc -l").split() == ["0", "0"]
    wait_for(empty, "the deleted agent's folder", 60)
    expect(True, "a deleted agent's folder is emptied and its commands end")
    third = owner.ask("agents", {"action": "create", "name": "Quill", "color": "#139c79"}, expect=201)["id"]
    wait_for(lambda: owner.ask("status", agent=third)["connected"], "the new agent", 120)
    out = owner.shell("id -un; ls -A ~; cat ~/private.txt", agent=third)
    expect("private words" not in out, "the next agent finds nothing of it", out)
    return third


def check_no_computer(app, owner):
    app.compose("stop", "-t", "3", "computer")
    time.sleep(6)
    got = owner.results([["terminal", {"command": "echo ran"}], ["mcp__azaris__list_chats", {}]])
    expect('"ran' not in got[0], "without the computer nothing runs anywhere else", got[0])
    expect(owner.last["messages"][-1]["text"].endswith("Finished."), "and the chat goes on", owner.last["messages"][-1])
    state = owner.ask("agent/power")
    expect(state["computer"] == "off" and state["status"] == "running", "the app says so", state)
    app.compose("start", "computer")
    wait_for(lambda: owner.ask("agent/power")["computer"] == "ready", "the computer", 60)
    expect("back" in owner.shell("echo back"), "it works again when the computer is back")


def check_cut(app, owner):
    """A restart while the agent answers. A call that hangs keeps the gateway until it is killed."""
    chat = owner.send(json.dumps({"steps": [["wait", 30]]}))
    wait_for(lambda: owner.ask("chats?id=" + chat)["chat"].get("running"), "the reply")
    time.sleep(4)
    restart(app, owner)
    began = time.time()
    wait_for(lambda: not owner.ask("chats?id=" + chat)["chat"].get("running"), "the reply that was cut off", 120)
    view = owner.ask("chats?id=" + chat)
    expect(view["messages"][-1]["text"].endswith("Finished."), "a reply that a restart cut off is finished after it (%d s)" % (time.time() - began), view["messages"])
    owner.send("Hello again", chat=chat)
    expect(owner.reply(chat)["text"].endswith("Finished."), "and the chat goes on")


def check_thoughts(app, owner):
    """What the owner sees while the agent thinks, and while it sums up a long chat."""
    def watch(message, chat=None):
        chat = owner.send(message, chat=chat)
        seen = [s for s in owner.pending(chat, "default", "watch") if s["status"] == "running"]
        return chat, seen, owner.reply(chat)
    words = " ".join("I look at part %d first." % n for n in range(6))
    chat, seen, last = watch(json.dumps({"steps": [["think", words]]}))
    thoughts = [s["detail"] for s in seen if s["kind"] == "thinking"]
    expect(any(t != words and words.startswith(t.strip()) for t in thoughts), "a thought shows while it comes in", (seen, last))
    whole = [s for s in last["steps"] if s["kind"] == "thinking"]
    expect(len(whole) == 1 and whole[0]["detail"] == words and whole[0]["status"] == "done", "and is there once afterwards", last)
    for _ in range(14):
        chat, seen, last = watch("My notes. " + "The harbour was quiet that day. " * 2000, chat)
        sums = [s for s in seen if s.get("tool") == "long_chat"]
        if sums:
            break
    expect(sums, "it says when it sums up a long chat", last)
    expect(last["text"].endswith("Finished.") and [s["status"] for s in last["steps"] if s.get("tool") == "long_chat"] == ["done"], "and then answers", last)


def check_plan(owner):
    """The agent's task list shows as one step, whichever way it reaches the tool."""
    first = [{"id": "1", "content": "Compare the prices", "status": "in_progress"}, {"id": "2", "content": "Write it up", "status": "pending"}]
    later = [{"id": "1", "content": "Compare the prices", "status": "completed"}, {"id": "2", "content": "Write it up", "status": "in_progress"}]
    owner.results([["wait", 0]])
    print("      the agent has " + ("todo_list" if "todo_list" in owner.tools else "todo_list behind tool_call"))
    call = lambda todos: ["todo_list", {"todos": todos}] if "todo_list" in owner.tools else ["tool_call", {"name": "todo_list", "arguments": {"todos": todos}}]
    chat = owner.send(json.dumps({"steps": [call(first), call(later)]}))
    seen = [s for s in owner.pending(chat, "default", "watch") if s["kind"] == "plan"]
    last = owner.reply(chat)
    states = lambda step: [item["status"] for item in step["plan"]]
    expect(seen and states(seen[0]) == ["in_progress", "pending"] and states(seen[-1]) == ["completed", "in_progress"], "the task list shows and changes", (seen, last))
    kept = [s for s in last["steps"] if s["kind"] == "plan"]
    expect(len(kept) == 1 and states(kept[0]) == ["completed", "in_progress"] and kept[0]["plan"][0]["text"] == "Compare the prices", "and the reply keeps one", last)


def check_new_agent(owner):
    """An agent makes another one, once the owner has said yes."""
    names = lambda: [a["name"] for a in owner.ask("agents")["agents"]]
    step = [["mcp__azaris__create_agent", {"name": "Bills", "job": "You sort the bills."}]]
    got = owner.results(step)
    expect("said no" in got[0] and "Bills" not in names(), "an agent can't make another without the owner's yes", got)
    got = owner.results(step, answer="once")
    expect("sort the bills" in json.dumps(owner.asked) and "Bills" in names(), "and does with it", got)
    made = next(a["id"] for a in owner.ask("agents")["agents"] if a["name"] == "Bills")
    wait_for(lambda: owner.ask("status", agent=made)["connected"], "the new agent", 120)
    expect("sort the bills" in owner.ask("agents")["agents"][-1]["job"], "which starts and knows its job")
    owner.ask("agents", {"action": "delete", "id": made})


def check_sealed(app, owner):
    """Saved keys and plan sign-ins are on the disk, but no copy of the disk gives them away."""
    data, key = app.name + "_azaris-live-data", app.name + "_azaris-live-key"
    tool = lambda entry, *args: run("docker", "run", "--rm", "--network", "none", "--user", "0", "-v", data + ":/var/lib/azaris",
                                    "-v", key + ":/var/lib/azaris-key", "-e", "AZARIS_KEY_DIR=/var/lib/azaris-key", "--entrypoint", entry, app.live, *args)
    store = lambda token: json.dumps({"version": 1, "credential_pool": {"xai-oauth": [{"access_token": token + "-access", "refresh_token": token + "-refresh"}]}})
    live = "/run/plans/shared/auth.json"
    leaks = lambda: app.sh("live", "grep -rlF -e %s -e plan-one -e plan-two -e plan-three -e plan-four /var/lib/azaris; true" % PROVIDER_KEY).split()

    # As Hermes does when it renews one.
    app.compose("exec", "-T", "-u", "11001:11000", "live", "sh", "-c", "umask 007; cat > %s.new; mv %s.new %s" % (live, live, live), input=store("plan-one"))
    time.sleep(1.5)
    app.compose("kill", "live")
    app.compose("up", "-d", "--no-build", "live", "computer")
    restart(app, owner)
    expect("plan-one-refresh" in app.sh("live", "cat " + live), "a plan sign-in outlasts a crash")
    expect(app.sh("live", "stat -c %a:%G " + live).strip() == "660:plans", "and every agent can renew it")
    expect(owner.ask("subscriptions/supergrok")["connected"], "and use it")
    expect(leaks() == [], "no key or sign-in is readable on the disk", leaks())

    # What an earlier release has on the disk, or takes back.
    app.compose("stop", "-t", "20", "live")
    tool("azaris", "unseal")
    expect(PROVIDER_KEY in tool("cat", "/var/lib/azaris/azaris/settings.json"), "keys can be unsealed for an earlier release")
    tool("bash", "-ec", "umask 077; mkdir -p /var/lib/azaris/plans/shared; echo '%s' > /var/lib/azaris/plans/shared/auth.json" % store("plan-two"))
    tool("bash", "-ec", "umask 077; echo '%s' > /var/lib/azaris/azaris/chatgpt.json" % json.dumps(
        {"client": "made-up", "access": "plan-three-access", "refresh": "plan-three-refresh", "expires": int(time.time()) + 9999, "renewed": int(time.time())}))
    tool("bash", "-ec", "umask 077; echo '%s' > /var/lib/azaris/azaris/chatgpt-limits.json" % json.dumps({"auth": {"tokens": {"refresh_token": "plan-four-refresh"}}}))
    restart(app, owner)
    expect("plan-two-refresh" in app.sh("live", "cat " + live), "its plan sign-ins come along")
    expect(owner.ask("subscriptions/chatgpt")["connected"], "with the one to ChatGPT")
    expect(owner.ask("subscriptions/chatgpt-limits")["connected"], "and the one that reads its limits")
    expect(app.sh("live", "stat -c %a:%U /run/plans/codex; ls -A /run/plans/codex").strip() == "700:plans", "which is only unpacked when it is asked")
    expect(leaks() == [] and "gone" in app.sh("live", "test -e /var/lib/azaris/plans || echo gone"), "and nothing stays readable", leaks())

    # Without the key everything has to be entered again, and nothing is lost.
    app.compose("stop", "-t", "20", "live")
    tool("mv", "/var/lib/azaris-key/key", "/var/lib/azaris-key/kept")
    app.compose("start", "live")
    wait_for(lambda: "enter#" in app.sh("live", "curl -so /dev/null http://127.0.0.1:3210/api/hello && azaris open-link", check=False), "the server")
    expect(not owner.ask("setup")["configured"], "with another key it asks to be set up again")
    app.compose("stop", "-t", "20", "live")
    tool("bash", "-ec", "cd /var/lib/azaris; mv /var/lib/azaris-key/kept /var/lib/azaris-key/key; find . -name '*.locked' | while read -r f; do mv \"$f\" \"${f%.locked}\"; done")
    restart(app, owner)
    expect("a01" in owner.shell("id -un"), "and the first key opens it again")
    expect(owner.ask("subscriptions/chatgpt")["connected"], "with every sign-in")
    owner.ask("subscriptions/supergrok", {"action": "disconnect"})


def check_memory(app, owner, second):
    """What is said to one agent in private reaches the others, except what is about that agent."""
    facts = lambda agent="default": {f["content"]: f["scope"] for f in owner.ask("local-memory", agent=agent)["items"]}
    tea, captain = "The owner drinks green tea every morning", "The owner wants Atlas to call them Captain"
    first = owner.send("I drink green tea every morning. And call me Captain.")
    owner.reply(first)
    expect(owner.ask("local-memory") == {"items": [], "total": 0, "everyone": True, "on": True, "away": True}, "the app works before the memory does")
    app.compose("up", "-d", "--no-build", "--wait", "memory")
    app.compose("restart", "-t", "20", "live")  # rather than wait for the next try
    app.compose("exec", "-T", "-d", "-u", "65534", "live", "/opt/hermes/.venv/bin/python", "/fixture/model.py")
    wait_for(lambda: "enter#" in app.sh("live", "curl -so /dev/null http://127.0.0.1:3210/api/hello && azaris open-link", check=False), "the server")
    wait_for(lambda: len(facts()) == 2, "what was learned", 90)
    expect(facts() == {tea: "shared", captain: "agent"}, "a chat from before the memory was there is learned from", facts())
    expect(facts(second) == {tea: "shared"}, "another agent knows what is about the owner, and only that", facts(second))
    db = lambda sql: app.compose("exec", "-T", "memory-db", "psql", "-h", "127.0.0.1", "-U", "postgres", "-Atc", sql).split()
    wait_for(lambda: db("select count(*) from honcho.documents where deleted_at is null") == ["2"], "tidying up", 30)
    expect(True, "each fact is kept once")

    def told(agent, message):
        owner.results([["mcp__azaris__list_chats", {}], ["say", message]], agent=agent)
        lines = [json.loads(line) for line in app.sh("live", "cat /tmp/model.jsonl").splitlines()]
        return [line["whole"] for line in lines if message in line["whole"] and line["tools"]][-1]
    wait_for(lambda: owner.ask("status")["connected"] and owner.ask("status", agent=second)["connected"], "both agents", 90)
    got = told("default", "What should I drink?")
    expect("drinks green tea every morning (20" in got and "Your owner wants you to call them Captain" in got, "the agent has both in mind", got)
    got = told(second, "And what now?")
    expect("green tea" in got and "Captain" not in got, "the other one has the one", got)

    tools = "mcp__azaris__"
    got = owner.results([[tools + "save_to_long_term_memory", {"fact": "The bakery closes on Mondays.", "for": "all agents"}],
                         [tools + "search_long_term_memory", {"query": "¿Qué bebe por la mañana?"}], [tools + "recall", {"query": "x"}]], agent=second)
    expect("Saved." in got[0] and "green tea" in got[1], "agents save and search it, in any language", got)
    expect("green tea" not in got[2], "and its own program's way in is no tool", got[2])
    expect(len(facts()) == 3, "and the owner sees what they saved", facts())
    bakery = next(f["id"] for f in owner.ask("local-memory")["items"] if "bakery" in f["content"])
    owner.ask("local-memory", {"forget": bakery})
    expect(len(facts(second)) == 1, "the owner takes a fact away from all", facts(second))

    owner.ask("chats/delete", {"id": first})
    wait_for(lambda: db("select count(*) from honcho.messages where content like '%Captain%'") == ["0"], "the deleted chat", 60)
    wait_for(lambda: facts() == {tea: "shared", captain: "agent"}, "the facts of a deleted chat", 30)
    expect(True, "a deleted chat is gone there too, and its facts stay")

    leaks = app.sh("live", "for u in 11001 11002; do setpriv --reuid $u --clear-groups curl -sm3 -o /dev/null -w '%{http_code} ' -X POST http://memory:8000/v3/workspaces/list -H 'Content-Type: application/json' -d '{}'; done", check=False)
    expect(leaks.split() == ["401", "401"], "no agent's process can read the memory itself", leaks)
    out = app.compose("exec", "-T", "memory", "python3", "-c", "import urllib.request\ntry: urllib.request.urlopen('https://example.com', timeout=4)\nexcept OSError: print('held')")
    expect("held" in out, "the memory has no internet", out)

    owner.ask("local-memory", {"on": False})
    expect("green tea" not in told("default", "Still there?"), "switched off, agents don't use it")
    owner.ask("local-memory", {"on": True})
    owner.ask("local-memory", {"clear": True})
    expect(facts() == {} == facts(second), "and all of it can be forgotten")
    wait_for(lambda: db("select count(*) from honcho.documents") == ["0"], "the deletion", 60)
    expect(True, "for good")


def check_upgrade(app, owner):
    """A volume from the release before this one, where one user owned everything."""
    app.compose("stop", "-t", "20", "live")
    volume = app.name + "_azaris-live-data"
    old = lambda script: run("docker", "run", "--rm", "--network", "none", "--user", "0", "-v", volume + ":/v", "--entrypoint", "bash", app.live, "-ec", script)
    old("cd /v; rm -rf azaris/users.json azaris/computer azaris/signin azaris/owner.json; mkdir -p azaris;"
        "echo '{\"version\": 1, \"email\": {\"provider\": \"icloud\", \"username\": \"me@example.com\", \"password\": \"old-mail-password\"}}' > azaris/mail_calendar.json; rm -rf azaris/mail azaris/apps.json;"
        "echo kept > hermes/kept.txt; chmod 600 hermes/kept.txt; chown -hR 10000:10000 /v; chmod 700 /v /v/azaris /v/hermes")
    for what in ("an older volume", "a move that was cut off"):
        restart(app, owner_again(owner))
        owners = app.sh("live", "cd /var/lib/azaris; stat -c %u hermes hermes/kept.txt hermes/config.yaml azaris azaris/settings.json azaris/apps.json; cat hermes/kept.txt").split()
        expect(owners == ["11001"] * 3 + ["0", "0", "0", "kept"], what + " is taken over", owners)
        expect("a01" in owner.shell("id -un"), "and its agent works")
        apps = owner.ask("apps")["accounts"]
        expect([(a["app"], a["label"]) for a in apps] == [("email", "me@example.com")], "with its mailbox", apps)
        got = owner.results([["mcp__apps__check_integration", {"query": "email"}]])
        expect("connected" in got[0] and "old-mail-password" not in got[0], "which it knows about", got[0])
        mail = {"to": "bo@example.com", "subject": "Hi", "body": "Hello from the agent."}
        got = owner.results([["mcp__apps__email_send", mail]])
        expect("said no" in got[0], "and can't send from without the owner's yes", got[0])
        asked = json.dumps(owner.asked)
        expect("Send this email?" in asked and "Hello from the agent." in asked, "who sees the whole email", asked)
        expect("Permission denied" in owner.shell("cat /var/lib/azaris/azaris/apps.json") or "No such file" in owner.shell("cat /var/lib/azaris/azaris/apps.json"), "whose password it can't read")
        app.compose("stop", "-t", "20", "live")
        old("cd /v; chown -h 10000:10000 hermes hermes/kept.txt azaris azaris/settings.json")
    owner_again(owner)
    restart(app, owner)
    # Going back: the documented command, then the old way of reading it.
    app.compose("stop", "-t", "20", "live")
    run("docker", "run", "--rm", "--network", "none", "--user", "0", "-v", volume + ":/v", "--entrypoint", "chown", app.live, "-hR", "10000:10000", "/v")
    run("docker", "run", "--rm", "--network", "none", "--user", "10000", "-v", volume + ":/v", "--entrypoint", "bash", app.live, "-ec",
        "cat /v/azaris/settings.json /v/hermes/config.yaml > /dev/null; touch /v/hermes/x /v/azaris/x; rm /v/hermes/x /v/azaris/x")
    expect(True, "an older release can take the volume back")
    restart(app, owner)
    expect("a01" in owner.shell("id -un"), "and give it back again")


def owner_again(owner):
    owner.cookie = ""
    return owner


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--live", default="azaris-community-live:local")
    p.add_argument("--computer", default="azaris-community-computer:local")
    p.add_argument("--memory", default="azaris-community-memory:local")
    p.add_argument("--binary", help="use this Linux build of the server instead of the images' own")
    p.add_argument("--only", help="run just the checks named like this, after the start")
    p.add_argument("--keep", action="store_true", help="leave the workspace running")
    a = p.parse_args()
    app = App(a.live, a.computer, a.memory, a.binary and Path(a.binary).resolve(), a.keep)
    want = lambda name: not a.only or name in a.only.split(",")
    try:
        owner = start(app)
        print(app.name)
        if want("tools"):
            check_tools(app, owner)
        second = owner.ask("agents", {"action": "create", "name": "Paper", "color": "#139c79"}, expect=201)["id"]
        wait_for(lambda: owner.ask("status", agent=second)["connected"], "the second agent", 120)
        owner.shell("echo private words > ~/private.txt", agent=second)
        if want("attacks"):
            check_network(owner)
            check_sshd(app)
            refused(lambda script: owner.shell(script, answer="once"), ATTACKS)
            for user in ("11001", "11002"):
                attacks = INSIDE if user == "11001" else INSIDE[:4]
                refused(lambda script: app.sh("live", script, user=user), attacks)
        if want("library"):
            check_library(app, owner, second)
        if want("links"):
            check_links(app, owner, second)
        if want("browser"):
            check_browser(app, owner, second)
        if want("power"):
            check_power(app, owner)
        if want("startup"):
            check_startup_files(app, owner)
        if want("picture"):
            check_picture(app, owner)
        if want("approvals"):
            check_approvals(app, owner)
        if want("routine"):
            if not owner.ask("schedules")["tasks"]:
                owner.results([["mcp__azaris__create_routine", {"name": "Report", "prompt": "Write it.", "repeat": "daily", "start": "2030-01-01T08:00"}]])
            check_routine(owner)
        if want("checks"):
            check_routine_checks(owner)
        if want("terminal"):
            check_terminal(app, owner)
        if want("secret"):
            check_secret(owner)
        if want("skill"):
            check_skill_deletion(app, owner)
        if want("cut"):
            check_cut(app, owner)
        if want("team"):
            check_new_agent(owner)
        if want("thoughts"):
            check_thoughts(app, owner)
        if want("plan"):
            check_plan(owner)
        if want("computer"):
            check_no_computer(app, owner)
        if want("second"):
            second = check_second(app, owner, second)  # it ends with another one
        if want("sealed"):
            check_sealed(app, owner)
        if want("memory"):
            check_memory(app, owner, second)
        if want("upgrade"):
            check_upgrade(app, owner)
        print("The boundary held.")
    finally:
        app.close()


if __name__ == "__main__":
    main()
