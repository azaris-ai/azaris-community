"""Exercise a temporary agent in a running Local stack. No existing chat is used."""
import argparse
import json
import subprocess
import time
import uuid
from urllib.request import build_opener, HTTPCookieProcessor, ProxyHandler, Request

ORIGIN = "http://127.0.0.1:3211"
client = build_opener(ProxyHandler({}), HTTPCookieProcessor())


def api(path, agent="default", payload=None):
    headers = {"Origin": ORIGIN, "Content-Type": "application/json",
               "X-Azaris-Agent": agent, "X-Azaris-Workspace": "managed"}
    body = json.dumps(payload).encode() if payload is not None else None
    with client.open(Request(ORIGIN + "/api/" + path, body, headers), timeout=610) as response:
        return json.load(response)


def chat(agent, message):
    """Send one message in a chat of its own and return the reply."""
    session = str(uuid.uuid4())
    api("chat", agent, {"message": message, "sessionId": session, "turnId": str(uuid.uuid4())})
    wait_until(lambda: not api("chats?id=" + session, agent)["chat"]["running"], 610)
    reply = api("chats?id=" + session, agent)["messages"][-1]
    assert reply["role"] == "assistant" and "error" not in reply, "Chat failed"
    return reply["text"]


def wait_until(ready, seconds):
    deadline = time.monotonic() + seconds
    while not ready():
        if time.monotonic() >= deadline:
            raise TimeoutError("Timed out waiting for Hermes or memory indexing")
        time.sleep(2)


def check_routine(agent):
    """Run one fictional rewrite with a fresh local agent and no browser attached."""
    if api("setup", agent).get("provider") != "ollama" or api("schedules", agent)["tasks"]:
        raise RuntimeError("Routine verification requires a fresh local agent")
    skill = "clear-writing-editor"
    wait_until(lambda: api("status", agent)["connected"], 90)
    assert any(item["id"] == skill for item in api("skills", agent)["skills"])
    result = api("schedules", agent, {
        "action": "create", "frequency": "once", "name": "Fictional store rewrite",
        "prompt": "/clear-writing-editor\nRewrite in one clear sentence: "
                  "The fictional paper shop will be opening its doors at noon on Friday.",
        "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 5)),
    })
    task_id = result["tasks"][0]["id"]
    try:
        def task():
            return next(t for t in api("schedules", agent)["tasks"] if t["id"] == task_id)

        wait_until(lambda: task()["runs"], 620)
        state = task()
        assert not state["enabled"] and not state["running"] and state["nextRun"] is None
        assert len(state["runs"]) == 1
        run = state["runs"][0]
        assert run["status"] == "success" and "friday" in run["output"].casefold(), "Rewrite failed"
    finally:
        api("schedules", agent, {"action": "delete", "id": task_id})
    assert not api("schedules", agent)["tasks"]
    print("Local Clear Writing Editor routine completed once and was removed.")


def sign_in():
    container = subprocess.check_output(["docker", "ps", "-q", "--filter", "label=com.docker.compose.project=azaris-community-local",
                                         "--filter", "label=com.docker.compose.service=desktop"], text=True).strip()
    link = subprocess.check_output(["docker", "exec", container, "azaris", "open-link"], text=True)
    api("session", payload={"code": link.strip().split("#")[1]})


def run(routine=False):
    sign_in()
    if api("setup").get("provider") != "ollama":
        raise RuntimeError("Start Local first")
    agent = api("agents", payload={"action": "create", "color": "#4088ff",
                                    "name": "Memory test " + uuid.uuid4().hex[:8]})["id"]
    try:
        wait_until(lambda: api("status", agent)["connected"], 90)
        assert api("local-memory", agent)["total"] == 0
        fact = "My favorite breakfast is scrambled eggs with spinach."
        chat(agent, fact)
        wait_until(lambda: api("local-memory", agent)["total"], 240)
        assert [item["content"] for item in api("local-memory", agent)["items"]] == [fact]
        answer = chat(agent, "What is my favorite breakfast?")
        assert "spinach" in answer.lower() and "egg" in answer.lower()
        api("local-memory", agent, {"clear": True})
        assert api("local-memory", agent)["total"] == 0
        if routine:
            check_routine(agent)
    finally:
        api("agents", payload={"action": "delete", "id": agent})
    print("Local agent learned the original sentence, recalled it in a new chat and cleared it.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--routine", action="store_true", help="Also test a one-time local rewrite")
    run(parser.parse_args().routine)
