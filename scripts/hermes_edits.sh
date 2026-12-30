#!/bin/sh
# Azaris' changes to Hermes, checked in every image Dockerfile.live builds.
# Live's Hermes (ghcr.io/azaris-ai/hermes) comes with them, which its
# .azaris-release file says. Local's is the original, so they're made here:
# Only the task list below is made on both.
# hermes_edits.sh <run_news.py> <run_plan.py>
set -eu
news=$1 plan=$2
cd "${HERMES_DIR:-/opt/hermes}"

if [ ! -f .azaris-release ]; then
  # Every agent uses the account's plan sign-ins (services/local/plan_store.go), so
  # the file that holds them is for the group too.
  sed -i 's/^    atomic_json_write(target, data, mode=0o600, /    atomic_json_write(target, data, mode=0o660, /' hermes_cli/auth.py

  # A helper's result belongs in the reply that asked for it. Without this Hermes
  # leaves it in the history for a next message that may never come.
  sed -i 's/^    return _SESSION_HISTORY_DELIVERY.get() == "1"$/    return False/' gateway/session_context.py

  # A message from a group or another person comes with the name of a shorter tool
  # list (services/local/turn_access.go). Hermes has to use it, without memory.
  cat >> gateway/session_api_turn.py <<'PY'


def azaris_tools():
    """The tool list Azaris named for this turn, for a message its owner did not write in private."""
    options = ((api_execution.get() or {}).get("settings") or {}).get("model_options") or {}
    return options.get("azaris_tools")
PY
  sed -i 's/^        enabled = self\._resolve_enabled_toolsets_for_source(user_config, source, platform_key)$/        from gateway.session_api_turn import azaris_tools\n        tier = azaris_tools()\n        enabled = list(user_config["platform_toolsets"][tier]) if tier else self._resolve_enabled_toolsets_for_source(user_config, source, platform_key)/' gateway/run_turn.py
  sed -i 's/^            skip_memory=bool(policy and policy\.ignore_rules),$/            skip_memory=bool(policy and policy.ignore_rules) or bool(__import__("gateway.session_api_turn", fromlist=["x"]).azaris_tools()),/' gateway/session_execution.py

  # What the agent thinks, as it thinks it, and that it is summing up a long chat.
  install -m 0644 "$news" gateway/platforms/azaris_news.py
  sed -i 's/^\( *\)\(tool_start_callback=_tool_start, tool_complete_callback=_tool_complete\))$/\1\2,\n\1**__import__("gateway.platforms.azaris_news", fromlist=["x"]).callbacks(lambda name, **more: loop.call_soon_threadsafe(run.put_event, _run_event(run_id, name, **more))))/' gateway/platforms/api_server_runs.py
fi

# The agent's task list, each time it changes.
install -m 0644 "$plan" gateway/platforms/azaris_plan.py
grep -q 'azaris_plan' gateway/platforms/api_server_runs.py ||
  sed -i 's/^\( *\)tool_cb("tool\.completed", name, None, args, tool_call_id=call_id, is_error=bool(is_error))$/&\n\1__import__("gateway.platforms.azaris_plan", fromlist=["x"]).tell(lambda event, **more: loop.call_soon_threadsafe(run.put_event, _run_event(run_id, event, **more)), name, args, result)/' gateway/platforms/api_server_runs.py

# Both ways: all of them are there.
has() {
  grep -q -- "$1" "$2" || { echo "hermes_edits.sh: $2 has no '$1'" >&2; exit 1; }
}
has 'atomic_json_write(target, data, mode=0o660' hermes_cli/auth.py
if grep -q '_SESSION_HISTORY_DELIVERY.get()' gateway/session_context.py; then
  echo "hermes_edits.sh: helpers still answer through the history" >&2; exit 1
fi
has '^def azaris_tools' gateway/session_api_turn.py
has 'azaris_tools()' gateway/run_turn.py
has 'skip_memory=.*azaris_tools()' gateway/session_execution.py
has 'azaris_news.*callbacks(' gateway/platforms/api_server_runs.py
has 'azaris_plan.*tell(' gateway/platforms/api_server_runs.py
has '^COMPACTION_STATUS_MARKER = "Compacting context"$' agent/conversation_compression.py
has "'reasoning_callback', 'status_callback'" gateway/session_api_turn.py
cmp "$news" gateway/platforms/azaris_news.py
cmp "$plan" gateway/platforms/azaris_plan.py
python3 - <<'PY'
import ast
for name in "platforms/api_server_runs", "run_turn", "session_api_turn", "session_context", "session_execution":
    ast.parse(open("gateway/%s.py" % name).read())
PY
