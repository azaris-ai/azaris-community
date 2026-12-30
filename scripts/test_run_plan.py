import importlib.util
import json
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("run_plan", Path(__file__).resolve().parent.parent / "services/local/run_plan.py")
plan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plan)

ITEMS = [{"id": "1", "content": "Look", "status": "completed"}, {"id": "2", "content": "Write", "status": "in_progress", "parent": "1"}]
RESULT = json.dumps({"todos": ITEMS, "revision": 2, "summary": {"total": 2}})
TOLD = [{"text": "Look", "status": "completed"}, {"text": "Write", "status": "in_progress"}]


class RunPlan(unittest.TestCase):
    def told(self, name, args, result=RESULT):
        sent = []
        plan.tell(lambda event, **more: sent.append((event, more["plan"])), name, args, result)
        return sent

    def test_a_change_sends_the_whole_list(self):
        change = {"todos": ITEMS[1:], "merge": True}
        for name, args in (("todo_list", change), ("todo", change), ("tool_call", {"name": "todo_list", "arguments": change}),
                           ("tool_call", {"name": "todo_list", "arguments": json.dumps(change)})):
            self.assertEqual(self.told(name, args), [("plan.updated", TOLD)], name)

    def test_an_emptied_list_is_told_too(self):
        self.assertEqual(self.told("todo_list", {"todos": []}, '{"todos": [], "revision": 3}'), [("plan.updated", [])])

    def test_anything_else_is_not_a_list(self):
        change = {"todos": ITEMS}
        for name, args, result in (("todo_list", {}, RESULT), ("todo_list", None, RESULT), ("read_file", change, RESULT),
                                   ("todo_list", change, '{"error": "todos must be a list"}'), ("todo_list", change, "cut o"),
                                   ("todo_list", change, None), ("todo_list", change, '{"todos": [1], "revision": 1}')):
            self.assertEqual(self.told(name, args, result), [], (name, args, result))


if __name__ == "__main__":
    unittest.main()
