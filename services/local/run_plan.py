"""The task list an agent keeps while it works, for a client that follows its run.

Hermes tells that client only the name of the tool. scripts/hermes_edits.sh puts
this file beside Hermes' own run events, in every image. Tests are in
scripts/test_run_plan.py.
"""

import json

# "tool_call" is how Hermes runs a tool that it doesn't load from the start.
TOOLS = {"todo", "todo_list", "tool_call"}


def tell(send, name, args, result):
    """Send the whole list after the agent changed it. Never fails the call it reports on."""
    try:
        # A list it only read can be one from an earlier message.
        if name not in TOOLS or '"todos"' not in json.dumps(args, default=str).replace("\\", ""):
            return
        answer = json.loads(result) if isinstance(result, str) else result
        if "revision" not in answer:
            return
        send("plan.updated", plan=[{"text": str(item["content"]), "status": str(item["status"])} for item in answer["todos"]])
    except Exception:  # an answer in some other shape is no list
        return
