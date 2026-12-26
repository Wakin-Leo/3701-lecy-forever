"""Exercise daily indexing against a temporary corpus, never the live APIs."""
import contextlib
import io
import json
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import fetch


def rejected():
    return urllib.error.HTTPError(fetch.EMB_URL, 401, "Unauthorized", {}, None)


def batch(size):
    data = [{"index": i, "embedding": [1.0] + [0.0] * (fetch.EMB_DIM - 1)}
            for i in reversed(range(size))]
    return io.BytesIO(json.dumps({"data": data}).encode())


class IndexRecovery(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.data = root / "data"
        stack.enter_context(patch.multiple(fetch, DATA=str(self.data), ROOT=str(root), EMB_KEY="test-only"))
        stack.enter_context(patch.object(sys, "argv", ["fetch.py", "recent"]))
        stack.enter_context(patch.object(fetch.time, "sleep"))
        self.service = stack.enter_context(patch.object(fetch.urllib.request, "urlopen"))
        self.log = stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.journals = [{"slug": slug, "name": slug, "issns": []} for slug in ("a", "b")]
        fetch.save_json(str(root / "journals.json"), {"journals": self.journals})
        fetch.save_json(str(self.data / "state.json"), {"backfill_done": {}})
        for j in self.journals:
            records = [{"doi": f"10.test/{j['slug']}{i}", "d": "2026-12-01",
                        "t": f"Title {i}" if i else ""} for i in range(35)]
            fetch.upsert_works(j["slug"], records)

    def manifest(self):
        return json.loads((self.data / "index.json").read_text(encoding="utf-8"))

    def test_history_preserves_the_partial_last_day(self):
        rows = [{"publication_date": d} for d in ("2026-06-02", "2026-06-01", "2026-06-01")]
        with patch.object(fetch, "works_page", return_value=(rows, 4)):
            ready, until = fetch.history_batch(self.journals[0], "2026-07-01")
        self.assertEqual(ready, rows[:1])
        self.assertEqual(until, "2026-06-01")

    def test_large_issue_uses_numbered_pages_and_advances_one_day(self):
        day = "2026-03-01"
        issue = [{"publication_date": day, "doi": str(i)} for i in range(201)]
        self.service.side_effect = [io.BytesIO(json.dumps({
            "meta": {"count": n}, "results": rows
        }).encode()) for n, rows in ((250, issue[:200]), (201, issue[:200]), (201, issue[200:]))]
        rows, until = fetch.history_batch(self.journals[0], day)
        self.assertEqual(rows, issue)
        self.assertEqual(until, "2026-02-28")
        self.assertIn("&page=2&", self.service.call_args.args[0].full_url)

    def test_history_rotates_after_error_and_resumes_without_skipping(self):
        state = {"backfill_done": {}, "backfill_until": dict.fromkeys(["a", "b"], "2026-05-01")}
        with patch.object(fetch, "history_batch", side_effect=[OSError(), ([], None), ([], "2026-04-30")]):
            fetch.resume_history(self.journals, state, 2)
            self.assertEqual(state["backfill_next"], "b")
            self.assertEqual(state["backfill_until"]["a"], "2026-05-01")
            fetch.resume_history(self.journals, state, 2)
        self.assertEqual(state["backfill_done"], {"b": True})
        self.assertEqual(state["backfill_until"], {"a": "2026-04-30"})

    def test_recent_updates_continue_during_backfill(self):
        state = {"backfill_done": {"a": True}, "backfill_until": {"b": "2026-05-01"}}
        fetch.save_json(str(self.data / "state.json"), state)
        with patch.object(fetch, "fetch_works", return_value=[]) as read, patch.object(fetch, "EMB_KEY", ""):
            fetch.main()
        self.assertEqual(read.call_count, 2)
        self.assertNotIn("backfill_until", self.manifest()["journals"][0])
        self.assertEqual(self.manifest()["journals"][1]["backfill_until"], "2026-05-01")

    def test_unauthorized_stops_after_one_call_but_keeps_metadata(self):
        self.service.side_effect = rejected()
        fetch.main()
        self.assertEqual(self.service.call_count, 1)
        self.assertEqual(self.manifest()["pending_vectors"], 68)
        self.assertEqual([j["years"]["2026"] for j in self.manifest()["journals"]], [35, 35])
        self.assertIn("HTTP 401", self.log.getvalue())
        self.assertNotIn("test-only", self.log.getvalue())

    def test_recovery_only_requests_remaining_titles_and_is_idempotent(self):
        self.service.side_effect = [batch(32), rejected(), batch(2), batch(32), batch(2)]
        fetch.main()
        self.assertEqual(self.manifest()["pending_vectors"], 36)
        fetch.main()
        self.assertEqual(self.manifest()["pending_vectors"], 0)
        fetch.main()
        self.assertEqual(self.service.call_count, 5)
        self.assertEqual([len(json.loads(c.args[0].data)["input"])
                          for c in self.service.call_args_list], [32, 2, 2, 32, 2])

    def test_invalid_api_response_cannot_create_false_coverage(self):
        self.service.side_effect = [batch(1), io.BytesIO(b'{"data":[{"index":0,"embedding":[1]}]}')]
        fetch.main()
        self.assertEqual(self.manifest()["pending_vectors"], 68)
        with self.assertRaises(fetch.EmbeddingUnavailable):
            fetch.embed_batch(["Title"], "test-only")


if __name__ == "__main__":
    unittest.main()
