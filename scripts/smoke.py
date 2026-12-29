"""Check the built app against a fresh server in replay mode, with no live configuration."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import uuid

ROOT = Path(__file__).resolve().parents[1]


def check(base):
    with urlopen(base, timeout=5) as response:
        assert b'id="root"' in response.read()
    try:
        urlopen(base + "/oauth/callback?code=fixture-code&state=fixture-state", timeout=5)
        raise AssertionError("a sign-in nobody started was accepted")
    except HTTPError as error:
        assert error.code == 400 and error.headers["Cache-Control"] == "no-store"
        assert b"fixture-" not in error.read()
    with urlopen(base + "/api/status", timeout=5) as response:
        status = json.load(response)
        assert status["mode"] == "replay" and status["connected"]
        assert not status["managed"] and not status["configured"]

    headers = {"Content-Type": "application/json", "Origin": base}

    def api(route, payload=None):
        body = json.dumps(payload).encode() if payload is not None else None
        with urlopen(Request(base + "/api/" + route, body, headers), timeout=5) as response:
            return json.load(response)

    assert not api("setup")["managed"]
    assert not api("channels")["enabled"]
    apps = api("apps")
    assert not apps["available"] and apps["reason"] and not apps["accounts"]
    doc = api("files")["files"][0]
    assert api("files", dict(doc, content="Sample edit", mode="replay"))["file"]["content"] == "Sample edit"

    skills = api("skills")["skills"]
    assert len(skills) == 6 and all(api("files?file=" + s["file"])["file"]["content"] for s in skills)
    selected = {"mode": "replay", "dir": "operations/store-briefing"}
    assert len(api("skills", dict(selected, action="remove"))["skills"]) == 5
    assert len(api("skills", dict(selected, action="add"))["skills"]) == 6
    assert api("schedules") == {"mode": "replay", "tasks": []}
    later = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600))
    task = api("schedules", {"action": "create", "name": "Daily briefing", "prompt": "summary",
                             "frequency": "daily", "at": later})["tasks"][0]
    def change(action):
        return api("schedules", {"action": action, "id": task["id"]})["tasks"]
    assert not change("pause")[0]["enabled"]
    assert change("resume")[0]["enabled"]
    change("run")
    for _ in range(100):
        result = api("schedules")["tasks"][0]
        if result["runs"]:
            break
        time.sleep(0.1)
    assert result["runs"][0]["status"] == "success"
    assert "Willow Creek" in result["runs"][0]["output"]
    assert change("delete") == []

    session = str(uuid.uuid4())
    for prompt, terminal, answer in [
        ("Summarize the meeting.", "done", None),
        ("/store-briefing", "done", None),
        ("Who owns the second item?", "done", None),
        ("/ask", "done", "By owner"),
        ("/approve", "done", "deny"),
        ("/interrupt", "error", None),
        ("/error", "error", None),
    ]:
        turn = str(uuid.uuid4())
        sent = api("chat", {"sessionId": session, "turnId": turn, "message": prompt})
        assert sent == {"turnId": turn, "queued": False}, sent
        text, steps = "", {}
        with urlopen(base + "/api/chat/stream?sessionId=" + session, timeout=10) as response:
            assert response.headers.get_content_type() == "text/event-stream"
            for line in response:
                if not line.startswith(b"data:"):
                    continue
                event = json.loads(line[5:])
                text += event.get("text", "")
                if event["type"] == "step":
                    step = steps[event["step"]["id"]] = event["step"]
                    if step["status"] == "pending":
                        assert api("respond", {"id": step["id"], "answer": answer})["answered"]
        assert event["type"] == terminal, event
        chat = api("chats?id=" + session)
        reply = chat["messages"][-1]
        assert reply["text"] == text.strip() and not chat["chat"]["running"]
        if prompt == "/store-briefing":
            assert "$272.00" in text
        if answer:
            assert [s["answer"] for s in reply["steps"] if s["status"] == "answered"] == [answer]
        if terminal == "error":
            assert reply["error"]["message"]
    hits = api("chats/search?q=second+item&all=1")["hits"]
    assert [h["chat"] for h in hits] == [session]
    api("chats", {"id": session, "title": "Smoke test", "pinned": True})
    with urlopen(base + "/api/chats", timeout=5) as response:
        chat, = [c for c in json.load(response)["chats"] if c["id"] == session]
    assert chat["title"] == "Smoke test" and chat["pinned"]
    api("chats/delete", {"id": session})
    assert session not in [c["id"] for c in api("chats")["chats"]]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        binary = Path(tmp) / "azaris"
        cwd = ROOT / "services/local"
        subprocess.run(["go", "build", "-o", binary, "."], cwd=cwd, check=True)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        server = subprocess.Popen([binary], cwd=cwd, env={"PORT": str(port), "PATH": os.defpath})
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError("Replay process exited before startup")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.1):
                        break
                except OSError:
                    time.sleep(0.05)
            check(f"http://127.0.0.1:{port}")
            print("Replay smoke test passed")
        finally:
            server.terminate()
            server.wait(timeout=10)
