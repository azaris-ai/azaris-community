import importlib.util
import time
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("run_news", Path(__file__).resolve().parent.parent / "services/local/run_news.py")
news = importlib.util.module_from_spec(spec)
spec.loader.exec_module(news)


class RunNews(unittest.TestCase):
    def setUp(self):
        self.sent, news.HOLD, news.EVERY = [], 0.05, 0.05
        self.on = news.callbacks(lambda event, **more: self.sent.append((event, more.get("delta"))))

    def test_a_thought_comes_in_pieces(self):
        for word in ("I ", "should ", "look"):
            self.on["reasoning_callback"](word)
        time.sleep(0.06)
        self.on["reasoning_callback"](" first")
        self.on["reasoning_callback"](None)
        self.assertEqual(self.sent, [("reasoning.delta", "I "), ("reasoning.delta", "should look first")])

    def test_only_a_summary_that_takes_a_while_is_announced(self):
        status = self.on["status_callback"]
        status("lifecycle", "Compacting context: summarizing")
        status("compacted", "done")
        time.sleep(0.1)
        self.assertEqual(self.sent, [("summary.done", None)])
        status("lifecycle", "Session compressed 3 times")
        for _ in range(2):
            status("lifecycle", "Compacting context: summarizing")
            time.sleep(0.1)
        status("compacted", "done")
        self.assertEqual([event for event, _ in self.sent], ["summary.done", "summary.started", "summary.done"])


if __name__ == "__main__":
    unittest.main()
