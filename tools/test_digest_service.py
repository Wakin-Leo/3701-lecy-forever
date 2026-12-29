"""Offline checks. No real GitHub writes, credentials or model calls."""
import tempfile
import json
from datetime import date
from unittest.mock import Mock
import digest_background as bg
from pathlib import Path
import unittest
from unittest.mock import patch
import digest_ai as ai
import digest_sync as sync


def head(rev, keys):
    return {"oid": "main-id", **{k: {"object": {"oid": rev}} for k in keys}}


class Sync(unittest.TestCase):
    def test_wrong_account_or_permission_fails(self):
        for user, permission in [(1, "ADMIN"), (sync.OWNER, "READ")]:
            res = {"viewer": {"databaseId": user}, "repository": {"viewerPermission": permission}}
            with patch.object(sync, "graphql", return_value=res), self.assertRaises(PermissionError):
                sync.snapshot()

    def test_partial_or_arbitrary_writes_never_reach_github(self):
        with patch.object(sync, "graphql") as send:
            for body in ({"kind": "diary"}, {"kind": "read", "read": {}, "versions": {"read":"x"}},
                         {"kind": "highlights", "highlights":{"items":[]}, "versions":{"highlights":"x"}},
                         {"kind": "read", "path":"app.js", "read":{"items":[]}, "versions":{"read":"x"}},
                         {"kind": "journals", "journals":{"journals":[{"slug":"../etc"}]}, "versions":{"journals":"x"}}):
                with self.assertRaises(ValueError):
                    sync.save(body)
            send.assert_not_called()

    def test_both_highlight_files_are_one_commit(self):
        keys = ["highlights","notes"]
        request = {"kind":"highlights", "versions":dict.fromkeys(keys,"old"),
                   "highlights":{"items":[{"doi":"10.test/abc", "text":"test"}]}, "notes":"# 摘要笔记\n\ntest"}
        result = {"createCommitOnBranch":{"commit":head("new", keys)}}
        with patch.object(sync, "read", return_value=head("old",keys)), patch.object(
                sync, "graphql", return_value=result) as send:
            self.assertEqual(sync.save(request)["versions"], dict.fromkeys(keys,"new"))
            send.assert_called_once()
            payload = send.call_args.args[1]["input"]
            self.assertEqual(payload["expectedHeadOid"], "main-id")
            self.assertEqual(payload["branch"]["branchName"], "main")
            self.assertEqual([i["path"] for i in payload["fileChanges"]["additions"]],
                             ["user/highlights.json", "notes/摘要笔记.md"])

    def test_changed_version_cannot_overwrite(self):
        with patch.object(sync, "read", return_value=head("new", ["read"])), patch.object(
                sync,"graphql") as send, self.assertRaises(sync.Conflict):
            sync.save({"kind":"read", "read":{"items":[]}, "versions":{"read":"old"}})
        send.assert_not_called()


class Models(unittest.TestCase):
    def test_translation_model_and_cost(self):
        self.assertEqual(ai.TRANSLATION_MODEL, "gpt-6.1-terra")
        self.assertEqual(ai.RATES[ai.TRANSLATION_MODEL], (1.0, 5.0))
        self.assertEqual(ai.LIMIT, 1.80)
        self.assertEqual(bg.TARGET, .80)
        self.assertEqual(bg.CAP, 1.20)

    def test_ceiling(self):
        with tempfile.TemporaryDirectory() as d, patch.object(ai, "COSTS", Path(d)/"usage.json"):
            self.assertEqual(ai.account(1.25),1.25)
            self.assertEqual(ai.account(.55),1.8)
            with self.assertRaises(OverflowError):
                ai.account(.001)
            self.assertEqual(ai.account(0),1.8)

    def test_query_terms_batch_and_cache(self):
        ai.query_vector.cache_clear()
        response = {"model":ai.MODEL, "data":[
            {"index":1,"embedding":[0,1]+[0]*(ai.DIM-2)}, {"index":0,"embedding":[1]+[0]*(ai.DIM-1)}]}
        with patch.object(ai, "request_model", return_value=response) as send:
            q = ai.query_vector("街头官僚的避责行为")
            self.assertTrue(q[0] > q[1] > 0)
            self.assertAlmostEqual(float(ai.np.linalg.norm(q)),1,places=5)
            self.assertIs(ai.query_vector("街头官僚的避责行为"), q)
            send.assert_called_once()
            texts = send.call_args.args[1]["input"]
            self.assertEqual(texts[0],"街头官僚的避责行为")
            self.assertIn("blame avoidance",texts[1])
            self.assertEqual(ai.expand_terms("relational accountability"),"relational accountability")
            self.assertEqual(ai.expand_terms("关系性问责"),"relational accountability")
        ai.query_vector.cache_clear()


class Preparation(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.root = root
        settings = patch.multiple(bg, DB=root / "db", ROOT=root, CACHE=root / "cache")
        settings.start()
        self.addCleanup(settings.stop)
        cost = patch.object(ai, "COSTS", root / "cost.json")
        cost.start()
        self.addCleanup(cost.stop)

    def test_budget_separates_holds_background_and_foreground(self):
        ai.account(0, True, settle=.04)
        self.assertEqual(ai.account(0, True), 0)
        ai.account(.003, True, settle=-.04)
        self.assertEqual(ai.account(0), .003)
        self.assertEqual(ai.account(0, True), .003)
        ai.account(.8, True)
        ai.account(.397, True)
        with self.assertRaises(OverflowError):
            ai.account(0, True, settle=.001)
        ai.account(.594)
        with self.assertRaises(OverflowError):
            ai.account(0, True, settle=.01)
        self.assertEqual(ai.account(0), 1.794)
        self.assertEqual(ai.account(0, True), 1.20)
        self.assertAlmostEqual(ai.token_cost(ai.TRANSLATION_MODEL, {"prompt_tokens": 100,
            "prompt_tokens_details": {"cached_tokens": 40, "cache_write_tokens": 20},
            "completion_tokens": 200}), .001067)

    def test_outage_recovery_and_hold(self):
        unavailable = ai.urllib.error.URLError(ConnectionRefusedError())
        self.assertEqual([ai.retry_interval(unavailable, i) for i in (0, 1, 2, 15)], [15, 30, 60, 600])
        denied = ai.urllib.error.HTTPError("https://example.invalid/", 401, "", {}, None)
        self.assertEqual(ai.retry_interval(denied, 0), 600)
        self.assertFalse(ai.before_send(TimeoutError()))
        with patch.object(ai, "KEY", "test"), patch.object(ai.urllib.request, "build_opener") as opener:
            opener.return_value.open.side_effect = unavailable
            with self.assertRaises(ai.urllib.error.URLError):
                ai.request_model("chat/completions", {"model":ai.TRANSLATION_MODEL}, True)
            self.assertEqual(ai.account(0, True), 0)
            self.assertAlmostEqual(ai.account(bg.CAP, True), bg.CAP)

    def test_titles_reused_at_different_positions(self):
        send = Mock(side_effect=["1. 标题一\n2. 标题二", "1. 标题三"])
        bg.translate("titles", "prompt\n\n1. One\n2. Two", send, True)
        self.assertEqual(bg.translate("titles", "ui\n\n1. Two\n2. Three\n3. One", send),
                         "1. 标题二\n2. 标题三\n3. 标题一")
        self.assertEqual(send.call_args.args, ("titles", "ui\n\n1. Three", False))
        self.assertEqual(bg.translate("titles", "ui\n\n1. Three", send), "1. 标题三")
        self.assertEqual(send.call_count, 2)
        self.assertEqual(bg.counts(), {"titles": 2})

    def test_no_partial_or_duplicate_abstract(self):
        source = "One. Two."
        full = "EN: One.\nZH: 一。\nEN: Two.\nZH: 二。"
        send = Mock(side_effect=[full.split("\nEN:")[0], full])
        self.assertFalse(bg.translate("abstract", "q\n\n" + source, send, True))
        self.assertEqual(bg.translate("abstract", "q\n\n" + source, send), full)
        self.assertEqual(bg.translate("abstract", "ui\n\nOne.   Two.", send), full)
        self.assertEqual(send.call_count, 2)

    def test_newest_first_skips_known_and_mixed_text(self):
        path = self.root / f"{date.today().year}.json"
        path.write_text(json.dumps([{"d":date.today().isoformat(), "t":"Paper title",
                                      "abs":"Article. Chinese Abstract 已有摘要"}]), encoding="utf-8")
        jobs = list(bg.pending([path]))
        self.assertEqual(len(jobs), 1)
        bg.translate(*jobs[0], Mock(return_value="1. 文章标题"), True)
        self.assertFalse(list(bg.pending([path])))

    def test_preload_only_changed_shards_and_check_hash(self):
        payload = b'[]'
        stamp = bg.digest(payload)
        with patch.object(bg, "download", return_value=payload) as read:
            first = bg.current_file("j/2026.json", stamp)
            self.assertEqual(first.read_bytes(), payload)
            self.assertEqual(bg.current_file("j/2026.json", stamp), first)
            self.assertEqual(read.call_count, 1)
            with self.assertRaises(ValueError):
                bg.current_file("../private/2026.json", stamp)
            with self.assertRaises(ValueError):
                bg.current_file("j/2026.json", "0"*20)
            self.assertEqual(first.read_bytes(), payload)


if __name__ == "__main__":
    unittest.main()
