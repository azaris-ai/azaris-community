import json
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "memory"))
import search

# Answers with the length of each text. "stop" ends it, as running out of memory does.
STAND_IN = """
import json, sys
for line in sys.stdin:
    texts = json.loads(line)
    if texts == ["stop"]: sys.exit(1)
    print(json.dumps([[len(t)] for t in texts]), flush=True)
"""


class Search(unittest.TestCase):
    def setUp(self):
        self.model = search.Model([sys.executable, "-I", "-c", STAND_IN], idle=0.2)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), search.handler(self.model))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.model.end)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def ask(self, body, path="/v1/embeddings"):
        url = "http://127.0.0.1:%d%s" % (self.server.server_address[1], path)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode())) as r:
                return r.status, [d["embedding"] for d in json.load(r)["data"]]
        except urllib.error.HTTPError as e:
            with e:
                return e.code, None

    def test_answers_as_openai_does(self):
        self.assertEqual(self.ask({"input": ["a", "bcd"], "model": "m"}), (200, [[1], [3]]))
        self.assertEqual(self.ask({"input": "ab"}), (200, [[2]]))
        for wrong in ({}, {"input": []}, {"input": [1]}, {"input": ["a"] * (search.MOST + 1)}, []):
            self.assertEqual(self.ask(wrong)[0], 400)
        self.assertEqual(self.ask({"input": "a"}, "/v1/other")[0], 400)

    def test_gives_its_memory_back_and_starts_again(self):
        self.ask({"input": "a"})
        first = self.model.process
        end = time.monotonic() + 10
        while self.model.process and time.monotonic() < end:
            time.sleep(0.02)
        self.assertIsNone(self.model.process)
        self.assertIsNotNone(first.poll())
        self.assertEqual(self.ask({"input": "ab"}), (200, [[2]]))

    def test_a_model_that_ended_is_started_again(self):
        self.assertEqual(self.ask({"input": "stop"})[0], 503)
        self.assertEqual(self.ask({"input": "abc"}), (200, [[3]]))


if __name__ == "__main__":
    unittest.main()
