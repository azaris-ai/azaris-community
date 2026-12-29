"""What Hermes doesn't tell a client that follows a run: what the agent thinks
while it thinks, and that it is summing up a chat that got long.

scripts/hermes_edits.sh puts this file beside Hermes' own run events. Tests are in
scripts/test_run_news.py.
"""

import threading
import time

EVERY = 0.25  # seconds between two pieces of a thought
HOLD = 3.0  # a summary that finds nothing to do is over before this
SUMMING_UP = "Compacting context"  # agent/conversation_compression.py: COMPACTION_STATUS_MARKER


def callbacks(send):
    """Two more callbacks for a run. send(event, **fields) puts it on the stream."""
    lock, thought = threading.Lock(), []
    state = {"sent": 0.0, "timer": None}

    def reasoning(text):
        if not text:
            return
        with lock:
            thought.append(str(text))
            if time.monotonic() - state["sent"] < EVERY:
                return
            state["sent"], piece = time.monotonic(), "".join(thought)
            thought.clear()
        send("reasoning.delta", delta=piece)

    def status(kind, message=None):
        with lock:
            over = kind == "compacted"
            if over and state["timer"]:
                state["timer"].cancel()
                state["timer"] = None
            elif not over and SUMMING_UP in str(message or "") and not state["timer"]:
                state["timer"] = threading.Timer(HOLD, send, ["summary.started"])
                state["timer"].daemon = True
                state["timer"].start()
        if over:
            send("summary.done")

    return {"reasoning_callback": reasoning, "status_callback": status}
