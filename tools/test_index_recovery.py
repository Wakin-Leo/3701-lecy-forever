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
import crossref_source as crossref
import history_audit as history


def rejected():
    return urllib.error.HTTPError(fetch.EMB_URL, 401, "Unauthorized", {}, None)


def batch(size):
    data = [{"index": i, "embedding": [1.0] + [0.0] * (fetch.EMB_DIM - 1)}
            for i in reversed(range(size))]
    return io.BytesIO(json.dumps({"model": fetch.EMB_MODEL, "data": data}).encode())


class IndexRecovery(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.data = root / "data"
        stack.enter_context(patch.multiple(fetch, DATA=str(self.data), ROOT=str(root), EMB_KEY="test-only"))
        stack.enter_context(patch.object(sys, "argv", ["fetch.py", "recent"]))
        stack.enter_context(patch.object(fetch.time, "sleep"))
        stack.enter_context(patch.object(fetch, "pace_embeddings"))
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

    def test_supplement_match_and_title_reindex(self):
        old = {"doi": "10.1234/AbC", "t": "Existing", "abs": "", "d": "2025-12-01"}
        fetch.upsert_works("a", [old])
        shard = fetch.embedding_shard("a", "2025")
        shard["items"][old["doi"]] = "original"
        fetch.save_json(fetch.emb_path("a", "2025"), shard)
        update = dict(old, doi="10.1234/abc", t="New", d="2026-01-02", abs="Summary", source="crossref")
        lookup = fetch.doi_locations(self.journals)
        fetch.upsert_works("b", [update], lookup)
        fetch.upsert_works("a", [update], lookup)
        self.assertEqual(len(lookup), 71)
        self.assertEqual(fetch.load_json(self.data / "a/2025.json", []), [dict(old, abs="Summary")])
        self.assertEqual(fetch.embedding_shard("a", "2025")["items"][old["doi"]], "original")
        del update["source"]
        fetch.upsert_works("a", [dict(update, abs="")], lookup)
        self.assertEqual(fetch.load_json(self.data / "a/2025.json", []), [dict(old, abs="Summary", t="New")])
        self.assertFalse(fetch.embedding_shard("a", "2025")["items"])

    def test_crossref_dates_markup_and_duplicate_windows(self):
        day = fetch.date(2026, 12, 25)
        row = {"DOI": "10.1234/ABC", "title": ["Test <i>research</i>"], "ISSN": ["1234-5678"],
               "type": "journal-article", "author": [{"family": "Chen"}],
               "abstract": "<jats:title>Abstract</jats:title><jats:p>A &amp; B.</jats:p>",
               "published-online": {"date-parts": [[2026, 12, 25]]}}
        js = [{"issns": row["ISSN"], "slug": "a"}]
        with patch.object(crossref, "pages", return_value=[row, dict(row, DOI="10.1234/DEF",
                                               title=["Book review: Interesting"])]):
            result, failed = crossref.collect(js, day, day)
        self.assertEqual((failed, len(result["a"])), (0, 1))
        self.assertEqual(result["a"][0]["abs"], "A & B.")
        self.assertIsNone(crossref.normalize(dict(row, **{"published-online": {"date-parts": [[2026, 12]]}}),
                                             day, day))
        with patch.object(crossref, "pages", side_effect=[OSError(), [row]]):
            result, failed = crossref.collect(js, day, day)
        self.assertEqual((failed, len(result["a"])), (1, 1))

    def test_crossref_retries_incomplete_page(self):
        self.service.side_effect = [
            io.BytesIO(json.dumps({"message": {"total-results": 1, "items": rows}}).encode())
            for rows in ([], [{"DOI": "10.1234/test"}])]
        self.assertEqual(list(crossref.pages("issn:1234-5678")), [{"DOI": "10.1234/test"}])
        self.assertEqual(self.service.call_count, 2)

    def test_archival_print_date_before_digitisation(self):
        for parts, expected in [([1946,2], "1946-02"), ([1971], "1971"),
                                ([1974, 3, 1], "1974-03-01"), ([2014,5], "2013-09-02"),
                                ([2013,9], "2013-09-02"), ([1952,14], "2013-09-02")]:
            row = {"published-print": {"date-parts":[parts]}}
            self.assertEqual(history.archival_date(row, "2013-09-02"), expected)

    def test_full_audit_writes_progress_metadata_and_index(self):
        j = dict(self.journals[0], issns=["1234-5678"])
        fetch.save_json(str(self.data.parent / "journals.json"), {"journals":[j]})
        row = {"DOI": "10.1234/paper", "title": ["A research paper"], "ISSN": ["1234-5678"],
               "type": "journal-article", "author": [{"family": "Chen"}], "abstract": "Example " * 30,
               "published-online": {"date-parts": [[2005, 5, 12]]}}
        self.service.side_effect = [batch(32), batch(3)]
        with patch.object(history, "openalex_ids", return_value=set()), patch.object(
                history, "crossref_rows", return_value=[row, dict(row, DOI="10.1234/alias")]):
            history.main()
            history.main()
        progress = fetch.load_json(self.data / "state.json", {})["history_audit"]
        self.assertEqual(progress["completed"]["a"]["new_cr"], 1)
        self.assertEqual(len(fetch.load_json(self.data / "history-review.json", {})["a"]), 1)
        self.assertEqual(self.manifest()["pending_vectors"], 0)
        self.assertEqual(self.manifest()["journals"][0]["years"]["2005"], 1)
        self.assertEqual(self.service.call_count, 2)

    def test_audit_holds_alternate_doi_and_preserves_prior_metadata(self):
        day = fetch.date(2026, 9, 29)
        row = {"DOI": "10.1234/paper", "title": ["A research paper"], "ISSN": ["1234-5678"],
               "type": "journal-article", "author": [{"family": "Chen"}], "abstract": "Example " * 30,
               "published-online": {"date-parts": [[2005, 5, 12]]}}
        rows = [row, dict(row, DOI="10.1234/other", title=["A RESEARCH paper!"]),
                dict(row, DOI="10.1234/part", **{"published-online": {"date-parts": [[2005]]}}),
                dict(row, DOI="10.1234/brief", abstract="", title=["A book"]),
                dict(row, DOI="10.1234/known", title=["Corrected"], abstract="New text")]
        fetch.upsert_works("a", [{"doi":"10.1234/known","t":"Keep", "d":"2005-04-01","abs":""}])
        lookup = fetch.doi_locations(self.journals)
        with patch.object(history, "openalex_ids", return_value=set()), patch.object(
                history, "crossref_rows", return_value=rows):
            counts, held = history.reconcile(self.journals[0], day, lookup)
            self.assertEqual((counts["new"], counts["new_cr"], counts["abs_filled"]), (1, 1, 1))
            self.assertCountEqual(held.values(), ["same_title", "incomplete_date", "short_or_no_abstract"])
            repeated, _ = history.reconcile(self.journals[0], day, lookup)
            self.assertEqual((repeated["new"], repeated["updated"]), (0, 0))
        self.assertEqual(fetch.load_json(self.data / "a/2005.json", [])[1]["t"], "Keep")

    def test_audit_retries_failures_and_restarts_after_30_days(self):
        day = fetch.date(2026, 12, 29)
        state, reviews = {}, {}
        js = [dict(j, issns=["1234-5678"]) for j in self.journals]
        ok = ({"new":0, "updated":0}, {})
        with patch.object(history, "reconcile", side_effect=[OSError(), ok, ok, ok]) as check:
            history.audit(js, state, reviews, 2, day)
            h = state["history_audit"]
            self.assertEqual(list(h["completed"]), ["b"])
            self.assertEqual(list(h["deferred"]), ["a"])
            history.audit(js, state, reviews, 2, day)
            self.assertEqual(h["finished"], str(day))
            self.assertFalse(h["deferred"])
            history.audit(js, state, reviews, 2, day + fetch.timedelta(days=29))
            self.assertEqual(check.call_count, 3)
            history.audit(js, state, reviews, 1, day + fetch.timedelta(days=30))
            self.assertEqual((h["cycle"], len(h["completed"])), (2, 1))

    def test_crossref_cursor_traversal(self):
        self.service.side_effect = [
            io.BytesIO(json.dumps({"message": {"total-results": 1001, "next-cursor": "second",
                                               "items": [{}]*n}}).encode()) for n in (1000, 1)]
        self.assertEqual(len(list(crossref.pages("issn:1234-5678", history=True))), 1001)
        self.assertIn("cursor=second", self.service.call_args.args[0].full_url)

    def test_openalex_duplicate_page_does_not_complete_audit(self):
        with patch.object(fetch, "http_get", return_value={"meta":{"count":2},
                        "results":[{"doi":"10.1234/one"}]*2}), self.assertRaises(ValueError):
            history.openalex_ids({"issns":["1234-5678"]}, fetch.date(2026,1,1))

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

    def test_same_length_different_model_is_not_reused(self):
        fetch.save_json(fetch.emb_path("a", "2026"), {"dim": 1024, "items": {}})
        with self.assertRaisesRegex(ValueError, "model mismatch"):
            fetch.embed_journal("a", "test-only")
        self.assertFalse(self.service.called)

    def test_insufficient_quota_is_not_retried_as_a_rate_limit(self):
        self.service.side_effect = urllib.error.HTTPError(fetch.EMB_URL, 429, "", {},
            io.BytesIO(b'{"error":{"code":"insufficient_quota"}}'))
        with self.assertRaisesRegex(fetch.EmbeddingUnavailable, "quota exhausted"):
            fetch.embed_with_retry(["Title"], "test-only")
        self.assertEqual(self.service.call_count, 1)
        payload = json.loads(self.service.call_args.args[0].data)
        self.assertEqual((payload["model"], payload["dimensions"]), ("text-embedding-3-large", 1024))

    def test_large_queue_preserves_shards_and_doi_on_partial_failure(self):
        rows = [{"doi": f"10.test/old{i}", "d": f"{2000 + i // 73}-01-01",
                 "t": f"old{i}"} for i in range(280)]
        fetch.upsert_works("a", rows)
        def vectors(texts, key):
            if "old120" in texts:
                raise fetch.EmbeddingUnavailable("HTTP 402")
            return [[1.0] + [0.0] * (fetch.EMB_DIM - 1) for _ in texts]
        with patch.object(fetch, "embed_batch", side_effect=vectors):
            with self.assertRaises(fetch.EmbeddingUnavailable):
                fetch.embed_journal("a", "test-only")
        with patch.object(fetch, "embed_batch", side_effect=lambda ts, key: vectors(["ok"] * len(ts), key)):
            self.assertEqual(fetch.embed_journal("a", "test-only"), 64)
            self.assertEqual(fetch.embed_journal("a", "test-only"), 0)
        for year in range(2000, 2004):
            indexed = json.loads(Path(fetch.emb_path("a", str(year))).read_bytes())["items"]
            self.assertEqual(set(indexed), {r["doi"] for r in rows if r["d"].startswith(str(year))})

    def test_large_queue_rejects_credential_once_and_retries_only_transient_errors(self):
        fetch.upsert_works("a", [{"doi": f"10.test/new{i}", "d": "2012-01-01", "t": "test"}
                                 for i in range(200)])
        self.service.side_effect = rejected()
        with self.assertRaises(fetch.EmbeddingUnavailable):
            fetch.embed_journal("a", "test-only")
        self.assertEqual(self.service.call_count, 1)
        self.service.side_effect = [urllib.error.HTTPError(fetch.EMB_URL, 429, "", {}, None), batch(1)]
        self.assertEqual(len(fetch.embed_with_retry(["test"], "test-only")), 1)
        self.assertEqual(self.service.call_count, 3)
        fetch.pace_embeddings.assert_any_call(65)


if __name__ == "__main__":
    unittest.main()
