"""Exercise two stock Hermes gateways inside a disposable network-disabled container."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


COOKIE = ""
WHATSAPP = {"channel": "whatsapp_cloud", "owner": "15551234567", "address": "12345678",
            "token": "test-only-access-token", "appToken": "test-only-app-secret"}


def sign_in():
    global COOKIE
    link = subprocess.check_output(["azaris", "open-link"], text=True).strip()
    request = Request("http://127.0.0.1:3210/api/session", json.dumps({"code": link.split("#")[1]}).encode(),
                      {"Origin": "http://127.0.0.1:3210", "Content-Type": "application/json"})
    with urlopen(request, timeout=10) as response:
        COOKIE = response.headers["Set-Cookie"].split(";")[0]


def api(route, payload=None, agent="default", expect=200):
    origin = "http://127.0.0.1:3210"
    headers = {"Origin": origin, "Content-Type": "application/json",
               "X-Azaris-Workspace": "managed", "X-Azaris-Agent": agent, "Cookie": COOKIE}
    req = Request(origin + "/api/" + route, json.dumps(payload).encode() if payload else None, headers)
    try:
        response = urlopen(req, timeout=35)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == expect, (route, response.status)
        result = json.load(response)
        assert "test-only-" not in str(result)
        return result


def upload_fixture(agent):
    origin = "http://127.0.0.1:3210"
    headers = {"Origin": origin, "X-Azaris-Agent": agent, "X-Azaris-Workspace": "managed", "Cookie": COOKIE,
               "Content-Type": "multipart/form-data; boundary=sample"}
    data = (b'--sample\r\nContent-Disposition: form-data; name="file"; filename="menu.md"\r\n'
            b'Content-Type: text/plain\r\n\r\nSample menu\r\n--sample--\r\n')
    with urlopen(Request(origin + "/api/documents", data, headers), timeout=10) as response:
        assert response.status == 201 and json.load(response)["document"]["name"] == "menu.md"


def check_subscriptions():
    # Only called in the disposable, network-disabled container. Use the
    # pinned Hermes credential store and logout command with synthetic data.
    # Become the agent: its Hermes keeps a sign-in where every agent finds it.
    os.setgroups([11000])
    os.setresgid(11001, 11001, 11001)
    os.setresuid(11001, 11001, 11001)
    from agent.credential_pool import AUTH_TYPE_OAUTH, PooledCredential, load_pool

    assert not api("setup")["configured"]
    for source, provider in [("supergrok", "xai-oauth")]:
        pool = load_pool(provider)
        pool.add_entry(PooledCredential(
            provider=provider, id="fixture", label="azaris", auth_type=AUTH_TYPE_OAUTH,
            priority=0, source="manual:device_code", access_token="test-only-access",
            refresh_token="test-only-refresh",
        ))
        store = Path(os.environ["HERMES_HOME"]) / "auth.json"
        assert store.is_symlink() and store.stat().st_mode & 0o777 == 0o660 and store.stat().st_gid == 11000
        assert api("subscriptions/" + source)["connected"]
        view = api("setup", {"provider": source})
        assert view["configured"] and view["provider"] == source
        # Hermes can normalize config to YAML as soon as the gateway starts.
        import yaml
        config = yaml.safe_load((Path(os.environ["HERMES_HOME"]) / "config.yaml").read_text())
        assert config["_config_version"] == 61
        assert config["model"]["provider"] == provider and "api_key" not in config["model"]
        assert not api("subscriptions/" + source, {"action": "disconnect"})["connected"]
        assert not api("setup")["configured"]


def check_usage(agent, home):
    """What an agent used of a plan, as Hermes itself writes it down, while the agent is stopped."""
    assert api("usage/agents")["plans"] == []
    assert api("agent/power", {"action": "stop"}, agent)["status"] == "stopped"
    owner = home.stat()
    subprocess.run([sys.executable, "-c", """
import time
from persistence_assembly import open_persistence, profile_scope
from persistence.conversation.usage import BillingRoute, TokenCounts, UsageDelta
store = open_persistence(profile_scope(), eager=True)
for chat, provider in (("one", "azaris-chatgpt"), ("two", "azaris-chatgpt"), ("three", "openrouter")):
    store.usage.queue_usage(chat, UsageDelta(tokens=TokenCounts(input_tokens=100, output_tokens=20, cache_read_tokens=5000),
        route=BillingRoute(model="gpt-6.1-sol", billing_provider=provider), source="api_server", api_call_count=1))
store.close()
"""], check=True, cwd="/opt/hermes", user=owner.st_uid, group=owner.st_gid, extra_groups=[11000], timeout=60,
                   env={"PATH": os.environ["PATH"], "HERMES_HOME": str(home), "HOME": str(home), "PYTHONDONTWRITEBYTECODE": "1"})
    used = api("usage/agents")
    assert used == {"days": 7, "agents": 2, "missing": [], "plans": [{"provider": "chatgpt", "agents": [
        {"id": agent, "name": "Paper", "tokens": 240, "chats": 2, "share": 1}]}]}, used


def inside(phase):
    # Only the disposable test image is eligible. Never modify a user's live workspace.
    assert os.environ.get("COMMUNITY_TEST_VOLUME") == "fresh"
    for _ in range(60):
        try:
            sign_in()
            agents = api("agents")["agents"]
            break
        except (OSError, subprocess.CalledProcessError):
            time.sleep(0.5)
    else:
        raise RuntimeError("Local server unavailable")
    root = Path("/var/lib/azaris")
    if phase == "setup":
        assert len(agents) == 1 and not api("status")["configured"]
        second = api("agents", {"action": "create", "name": "Paper", "color": "#139c79"}, expect=201)["id"]
        # A number is saved only once Meta has confirmed it, and there is no network.
        api("channels", dict(WHATSAPP, action="connect"), second, expect=400)
        assert api("apps")["available"]
        catalog = api("apps/catalog")["apps"]
        counts = json.loads(subprocess.check_output(
            [sys.executable, "-I", "/opt/azaris/integrations/provider_tools.py", "list"], timeout=10))
        assert set(counts) <= set(catalog) and all(counts.values())
        providers = {p["id"] for p in api("setup")["providers"]}
        assert not {"gemini", "google-ai-ultra"} & providers
        assert {"openai", "openrouter", "anthropic", "xai", "chatgpt", "supergrok"} <= providers
        from providers import get_provider_profile
        for source, profile in (("claude-plan", "claude-subscription-directsdk-experimental"),):
            assert source in providers and get_provider_profile(profile) is not None
            for agent in ("default", second):
                status = api("subscriptions/" + source, agent=agent)
                assert status == {"available": True, "connected": False, "state": "idle"}
                api("subscriptions/" + source, {"action": "start"}, agent=agent, expect=400)
                api("setup", {"provider": source}, agent=agent, expect=409)
        # Exercise the real Claude Code prompt without approving a login.
        route = "subscriptions/claude-plan/sign-in"
        attempt = "e10ec6ff-27cb-4966-8f93-9729b10209f7"
        link = api(route, {"action": "start", "attempt": attempt}, agent=second)
        assert set(link) == {"url"} and link["url"].startswith("https://claude.ai/oauth/authorize?")
        api(route, {"action": "code", "attempt": attempt.replace("e", "f"), "code": "sample"}, expect=409)
        assert api(route, {"action": "cancel", "attempt": attempt}, agent=second)["ok"]
        assert not api("subscriptions/claude-plan", agent=second)["connected"]
        for source in ("chatgpt", "supergrok"):
            status = api("subscriptions/" + source)
            assert status["available"] and not status["connected"]
            api("setup", {"provider": source}, expect=409)
        api("setup", {"provider": "anthropic", "apiKey": "test-only-other"})
        api("setup", {"provider": "openai", "apiKey": "test-only-first"})
        # A new agent runs on the main agent's connection until it has its own.
        for _ in range(60):
            follows = api("setup", agent=second)
            if follows["provider"] == "openai":
                break
            time.sleep(0.5)
        assert follows["configured"] and follows["following"] and follows["provider"] == "openai"
        upload_fixture(second)
        doc = api("files", agent=second)["files"][0]
        api("files", dict(doc, content="Sample paper shop", mode="managed"), second)
        # The demo store's skill is the one bundled skill an agent starts without.
        api("skills", {"action": "add", "dir": "operations/store-briefing", "mode": "managed"}, second)
        assert "following" not in api("setup", {"provider": "openai", "apiKey": "test-only-second"}, second)
        routine = {"action": "create", "frequency": "daily", "name": "Later", "prompt": "Summary",
                   "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600))}
        api("schedules", routine, second)
    else:
        assert len(agents) == 2 and agents[1]["name"] == "Paper"
        second = agents[1]["id"]
    for _ in range(60):
        if all(api("status", agent=agent)["connected"] for agent in ("default", second)):
            break
        time.sleep(1)
    else:
        raise RuntimeError("Two concurrent Hermes gateways did not become ready")
    home = root / "agents" / second
    keys = []
    for directory, agent in [(root, "default"), (home, second)]:
        settings = directory / "azaris" / "settings.json"
        assert settings.stat().st_mode & 0o777 == 0o600
        config = json.loads(settings.read_text())
        assert config["apiKey"] == ("test-only-first" if agent == "default" else "test-only-second")
        keys.append(config["gatewayKey"])
        identity = api("files", agent=agent)["files"][0]["content"]
        assert (identity == "Sample paper shop") == (agent == second)
        skill = next((s for s in api("skills", agent=agent)["skills"] if s["id"] == "store-briefing"), None)
        assert (skill is not None) == (agent == second)
        if skill:
            text = api("files?" + urlencode({"file": skill["file"]}), agent=agent)["file"]["content"]
            assert (directory / "hermes" / skill["file"]).read_text() == text
    assert keys[0] != keys[1]
    # A key of its own ends the sharing: the main agent's other key goes with it.
    for agent, saved in (("default", {"anthropic", "openai"}), (second, {"openai"})):
        assert {p["id"] for p in api("setup", agent=agent)["providers"] if p.get("saved")} == saved
    assert not any(c["configured"] for c in api("channels")["channels"])
    saved_channels = api("channels", agent=second)
    assert saved_channels["enabled"] and len(saved_channels["channels"]) == 5
    configured = [c for c in saved_channels["channels"] if c["configured"]]
    if phase == "restore":
        wa, = configured
        assert wa["channel"] == "whatsapp_cloud" and wa["state"] != "connected"
        query = urlencode({"hub.mode": "subscribe", "hub.challenge": "42", "hub.verify_token": wa["verifyToken"]})
        with urlopen("http://127.0.0.1:3213" + wa["webhookPath"] + "?" + query, timeout=3) as resp:
            assert resp.read() == b"42"
    else:
        assert not configured
    try:
        urlopen("http://127.0.0.1:3213/api/agents", timeout=3)
        raise AssertionError("App API reachable from webhook listener")
    except HTTPError as exc:
        assert exc.code == 404
    if phase == "restore":
        api("channels", {"action": "disconnect", "channel": "whatsapp_cloud"}, second)
        assert not any(c["configured"] for c in api("channels", agent=second)["channels"])
    # One agent's connections from an earlier release become the workspace's,
    # still only for that agent.
    accounts = {a["app"]: a for a in api("apps")["accounts"]}
    assert set(accounts) == ({"samsara", "email", "apple_calendar"} if phase == "restore" else set())
    assert all(a["access"]["agents"] == {second: True} for a in accounts.values())
    assert "test-only-mail-password" not in json.dumps(accounts) and "test-only-samsara" not in json.dumps(accounts)
    if phase == "setup":
        # What an earlier release saved for the second agent, for the restart.
        account = {"username": "agent@example.org", "password": "test-only-mail-password", "lastTestOk": True}
        for filename, data in [
            ("mail/mail_calendar.json", {"email": dict(account, provider="icloud"), "apple_calendar": account}),
            ("provider-tools.json", {"providers": {"samsara": {
                "lastTestOk": True, "values": {"token": "test-only-samsara", "region": "us"}}}}),
            ("channel-whatsapp_cloud.json", dict(WHATSAPP, path="1" * 32, verify="2" * 32)),
        ]:
            path = home / "azaris" / filename
            with path.open("x") as file:
                path.chmod(0o600)
                if filename.startswith("mail/"):
                    os.chown(path, 11002, 11002)
                json.dump(dict(data, version=1), file)
    else:
        for directory in (root, home):
            cfg = json.loads((directory / "hermes" / "config.yaml").read_text())
            # The last one is the apps again, for a guest's message: every call asks.
            servers = set(cfg.get("mcp_servers") or {})
            assert servers == {"azaris", "apps", "asks", "mac", "browsing"}, servers
            assert "test-only" not in str(cfg.get("mcp_servers"))
        for old in ("mail/mail_calendar.json", "provider-tools.json"):
            assert not (home / "azaris" / old).exists()
        assert (root / "azaris" / "apps.json").stat().st_mode & 0o777 == 0o600
        for _ in range(60):
            log = api("logs", agent=second)["text"]
            if all("MCP server '%s' (stdio): registered" % name in log for name in ("azaris", "apps")):
                break
            time.sleep(1)
        else:
            raise AssertionError("An agent's tools did not start")
    telegram = api("telegram", agent=second)
    assert telegram["enabled"] and not telegram["connected"]
    assert not api("documents")["documents"]
    docs = api("documents", agent=second)["documents"]
    assert len(docs) == 1 and docs[0]["name"] == "menu.md"
    path = "documents?id=" + docs[0]["id"]
    assert api(path, agent=second)["text"] == "Sample menu"
    api(path, expect=404)
    assert not api("schedules")["tasks"]
    assert api("schedules", agent=second)["tasks"][0]["name"] == "Later"
    assert (home / "azaris" / "schedules.json").stat().st_mode & 0o777 == 0o600
    if phase == "restore":
        check_usage(second, home / "hermes")
        api("agents", {"action": "delete", "id": second})
        assert not home.exists() and api("status")["connected"]
        api("status", agent=second, expect=404)
        switched = api("setup", {"provider": "anthropic", "apiKey": ""})
        assert switched["provider"] == "anthropic"
        assert api("setup", {"action": "disconnect", "provider": "openai"})["configured"]
        assert not api("setup", {"action": "disconnect", "provider": "anthropic"})["configured"]
        assert not api("status")["connected"]
        assert "test-only-" not in (root / "azaris" / "settings.json").read_text()
        check_subscriptions()
    print("Managed workspace passed", phase)


def run():
    container = subprocess.check_output([
        "docker", "run", "-d", "--network", "none", "--init", "--read-only", "-e", "AZARIS_CHANNEL_HOOKS=1",
        "--user", "0:0", "--cap-drop", "ALL", "--security-opt=no-new-privileges:true",
        *(word for cap in ("SETUID", "SETGID", "CHOWN", "KILL", "DAC_OVERRIDE", "FOWNER") for word in ("--cap-add", cap)),
        "--tmpfs", "/tmp:mode=1777,size=256m", "--tmpfs", "/run/azaris:mode=711,size=16m", "--tmpfs", "/data:mode=711,size=64m", "-e", "COMMUNITY_TEST_VOLUME=fresh",
        os.environ.get("AZARIS_LIVE_IMAGE", "azaris-community-live:local"),
    ], text=True).strip()
    try:
        for phase in ("setup", "restore"):
            if phase == "restore":
                subprocess.run(["docker", "restart", "-t", "30", container], check=True)
            subprocess.run(["docker", "exec", "-i", container, "python", "-", phase],
                           input=Path(__file__).read_bytes(), check=True)
    finally:
        subprocess.run(["docker", "rm", "-fv", container], check=True)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        inside(sys.argv[1])
    else:
        run()
