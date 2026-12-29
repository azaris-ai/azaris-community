"""Turns text into the numbers that Honcho searches facts by.

It answers as OpenAI's embeddings endpoint does, on this container's own
loopback. The model runs in a process of its own, which starts when it is first
needed and ends after a while of silence: loaded, it takes about 700 MB.
"""
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 8001
IDLE = 180  # seconds
MOST = 256  # texts at once
TOKENS = 512
FOLDER = "/opt/search/model"


def model():
    """Reads a list of texts from each line of stdin, writes one of vectors."""
    import numpy
    import onnxruntime
    from tokenizers import Tokenizer

    words = Tokenizer.from_file(FOLDER + "/tokenizer.json")
    words.enable_truncation(TOKENS)
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
    options.enable_cpu_mem_arena = False
    session = onnxruntime.InferenceSession(FOLDER + "/model.onnx", options, providers=["CPUExecutionProvider"])
    takes = {i.name for i in session.get_inputs()}
    for line in sys.stdin:
        found = []
        for text in json.loads(line):
            e = words.encode(text)
            given = {"input_ids": e.ids, "attention_mask": e.attention_mask, "token_type_ids": e.type_ids}
            first = session.run(None, {k: numpy.array([v], numpy.int64) for k, v in given.items() if k in takes})[0][0, 0]
            found.append([round(float(x), 6) for x in first / numpy.linalg.norm(first)])
        print(json.dumps(found), flush=True)


class Model:
    def __init__(self, command=None, idle=IDLE):
        self.command = command or [sys.executable, "-I", os.path.abspath(__file__), "model"]
        self.idle, self.turn, self.process, self.timer = idle, threading.Lock(), None, None

    def ask(self, texts):
        with self.turn:
            if self.timer:
                self.timer.cancel()
            try:
                for fresh in (self.process is None, True):
                    if self.process is None:
                        self.process = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
                    try:
                        self.process.stdin.write(json.dumps(texts) + "\n")
                        self.process.stdin.flush()
                        return json.loads(self.process.stdout.readline())
                    except (OSError, ValueError):
                        self.end()
                        if fresh:  # one that was idle may have ended long ago
                            raise
            finally:
                self.timer = threading.Timer(self.idle, self.rest)
                self.timer.daemon = True
                self.timer.start()

    def rest(self):
        if self.turn.acquire(blocking=False):
            try:
                self.end()
            finally:
                self.turn.release()

    def end(self):
        if self.process:
            self.process.kill()
            self.process.communicate()
            self.process = None


def handler(model):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self):
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
                texts = [body["input"]] if isinstance(body["input"], str) else body["input"]
                if self.path != "/v1/embeddings" or not 0 < len(texts) <= MOST or not all(isinstance(t, str) for t in texts):
                    raise ValueError
            except (ValueError, KeyError, TypeError):
                return self.answer(400, {"error": {"message": "Expected input: a text or a list of them."}})
            try:
                found = model.ask(texts)
            except (OSError, ValueError):
                return self.answer(503, {"error": {"message": "The search model stopped. It may need more memory."}})
            self.answer(200, {
                "object": "list", "model": body.get("model"), "usage": {"prompt_tokens": 0, "total_tokens": 0},
                "data": [{"object": "embedding", "index": i, "embedding": v} for i, v in enumerate(found)],
            })

        def answer(self, status, body):
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *_):
            pass

    return Handler


if __name__ == "__main__":
    if sys.argv[1:] == ["model"]:
        model()
    else:
        ThreadingHTTPServer(("127.0.0.1", PORT), handler(Model())).serve_forever()
