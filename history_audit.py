"""Recurring journal-by-journal reconciliation, independent of the recent window."""
import collections
from datetime import date, timedelta
import http.client
import os
from pathlib import Path
import re
import time
import urllib.parse

import crossref_source as cr
import fetch

ERRORS = (OSError, http.client.HTTPException, ValueError, TypeError, KeyError, IndexError, AttributeError)
PRIORITY = ["jpart", "ajps", "pmr", "pub-admin", "par", "bjps", "apsr", "jop"]
MIN_ABSTRACT = 120


def title_key(title):
    return re.sub(r"[\W_]", "", cr.plain(title).casefold())


def openalex_ids(journal, until, start=None):
    """Use small DOI pages and split large ranges; no private API key needed."""
    flt = "primary_location.source.issn:" + "|".join(journal["issns"])
    flt += f",type:article|review,has_doi:true,to_publication_date:{until}"
    if start:
        flt += f",from_publication_date:{start}"
    ids = set()
    for page in range(1, 51):
        params = {"filter": flt, "select": "doi", "per-page": 200, "page": page,
                  "sort": "publication_date:desc", "mailto": fetch.MAILTO}
        payload = fetch.http_get(fetch.BASE + "?" + urllib.parse.urlencode(params))
        count = payload["meta"]["count"]
        if count > 10000:
            first = start or date(1800, 1, 1)
            if first >= until:
                raise ValueError("Unbounded journal")
            mid = first + (until - first) // 2
            return openalex_ids(journal, mid, start) | openalex_ids(journal, until, mid + timedelta(days=1))
        for row in payload["results"]:
            doi = row["doi"].removeprefix("https://doi.org/").casefold()
            if not doi.startswith("10."):
                raise ValueError("Invalid DOI")
            ids.add(doi)
        if page * 200 >= count:
            if len(ids) != count:
                raise ValueError("OpenAlex count changed during paging")
            return ids
        time.sleep(.12)
    raise ValueError("Incomplete OpenAlex result")


def details(journal, missing):
    """Hydrate only missing or untitled OpenAlex records, preserving the ISSN filter."""
    keys = sorted(missing)
    for i in range(0, len(keys), 30):
        chunk = keys[i:i+30]
        chunk = [doi for doi in chunk if "|" not in doi and "," not in doi]
        if not chunk:
            continue
        flt = "primary_location.source.issn:" + "|".join(journal["issns"]) + ",doi:" + "|".join(chunk)
        params = {"filter": flt, "select": fetch.SELECT, "per-page": 100, "mailto": fetch.MAILTO}
        payload = fetch.http_get(fetch.BASE + "?" + urllib.parse.urlencode(params))
        for raw in payload["results"]:
            row = fetch.normalize(raw)
            if row["doi"].casefold() in chunk:
                yield row


def crossref_rows(journal):
    filters = ["issn:" + code for code in journal["issns"]] + ["type:journal-article"]
    seen = set()
    for row in cr.pages(",".join(filters), history=True):
        key = row["DOI"].casefold()
        if key in seen:
            raise ValueError("Repeated Crossref page or DOI")
        seen.add(key)
        if set(journal["issns"]).intersection(row.get("ISSN") or []):
            yield row


def archival_date(raw, online):
    """Keep original print precision if a historical issue was digitized later."""
    parts = ((raw.get("published-print") or {}).get("date-parts") or [[]])[0]
    if not parts or len(parts) > 3:
        return online
    try:
        first = date(*list(parts) + [1] * (3 - len(parts)))
    except (ValueError, TypeError):
        return online
    value = first.isoformat()[:{1: 4, 2: 7, 3: 10}[len(parts)]]
    if value < online[:len(value)] and first.year >= 1500:
        return value
    return online


def reconcile(journal, until, locations):
    slug = journal["slug"]
    existing = {w["doi"].casefold(): w for path in Path(fetch.DATA, slug).glob("????.json")
                for w in fetch.load_json(path, [])}
    titles = {title_key(w["t"]) for w in existing.values() if w.get("t")}
    ids = openalex_ids(journal, until)
    missing = ids.difference(locations) | {k for k in ids if k in existing and not existing[k].get("t")}
    oa = {w["doi"].casefold(): w for w in details(journal, missing)}
    reasons, candidates, updates = {}, {}, {}
    counts = collections.Counter(openalex=len(ids))
    for key in missing - oa.keys():
        reasons[key] = "missing_detail"
    for raw in crossref_rows(journal):
        key = raw["DOI"].casefold()
        day = cr.publication(raw)
        if day and day > until:
            continue
        counts["crossref"] += 1
        if key in locations and key not in existing:
            continue
        if key in existing and existing[key].get("t") and existing[key].get("abs"):
            continue
        if not day:
            if key not in locations and key not in oa and raw.get("author") and raw.get("title"):
                reasons[key] = "incomplete_date"
            continue
        w = cr.normalize(raw, date.min, until)
        if not w:
            continue
        if key in existing:
            if not existing[key].get("t") or w.get("abs"):
                updates[key] = w
        else:
            original = archival_date(raw, w["d"])
            if original != w["d"]:
                w["online_date"] = w["d"]
                w["d"] = original
            candidates[key] = w
    for key, w in oa.items():
        if not w["d"] or date.fromisoformat(w["d"]) > until:
            reasons[key] = "date_conflict"
            continue
        if key in existing:
            if w["t"]:
                updates[key] = w
            continue
        if key in candidates:
            for field, val in candidates[key].items():
                if field not in ("source", "online_date") and val and not w.get(field):
                    w[field] = val
        candidates[key] = w
    accepted = []
    for key, w in sorted(candidates.items(), key=lambda item: (-len(item[1].get("abs") or ""), item[0])):
        title = title_key(w["t"])
        if not title or not w.get("a") or cr.EXCLUDED.search(w["t"]):
            reasons[key] = "check_type"
        elif title in titles:
            reasons[key] = "same_title"
        elif len((w.get("abs") or "").strip()) < MIN_ABSTRACT:
            reasons[key] = "short_or_no_abstract"
        elif not re.fullmatch(r"10\.\d{4,9}/\S+", key):
            reasons[key] = "check_doi"
        else:
            reasons.pop(key, None)
            titles.add(title)
            counts["new_oa" if key in oa else "new_cr"] += 1
            accepted.append(w)
    # No shard writes until both sources have returned a complete set of pages.
    counts.update(new=0, updated=0, abs_filled=0)
    fetch.upsert_works(slug, list(updates.values()) + accepted, locations, counts, only_fill=True)
    counts["held"] = len(reasons)
    return dict(counts), dict(sorted(reasons.items()))


def audit(journals, state, reviews, budget, today):
    history = state.setdefault("history_audit", {"cycle": 1, "completed": {}, "deferred": {}})
    done, failed = history["completed"], history["deferred"]
    active = {j["slug"] for j in journals}
    if active and active <= done.keys():
        if (today - date.fromisoformat(history.setdefault('finished', str(today)))).days < 30:
            return []
        history.update(cycle=history["cycle"] + 1, completed={}, deferred={})
        history.pop("finished")
        done, failed = history["completed"], history["deferred"]
    history.pop("quota_stop", None)
    until = today - timedelta(days=fetch.RECENT_DAYS + 1)
    queue = [j for j in journals if j["slug"] not in done and j.get("issns")]
    queue.sort(key=lambda j: (failed.get(j["slug"], {}).get("attempts", 0),
                             PRIORITY.index(j["slug"]) if j["slug"] in PRIORITY else len(PRIORITY)))
    locations = fetch.doi_locations(journals)
    summaries = []
    size = sum(p.stat().st_size for p in Path(fetch.DATA).rglob("*.json"))
    for j in queue[:budget]:
        slug = j["slug"]
        if size >= fetch.HISTORY_SOFT_LIMIT:
            print("::warning::History audit paused near storage limit")
            break
        try:
            counts, held = reconcile(j, until, locations)
        except ERRORS as error:
            attempts = failed.get(slug, {}).get("attempts", 0) + 1
            failed[slug] = {"attempts": attempts, "reason": type(error).__name__}
            print(f"::warning::History audit deferred {slug} ({type(error).__name__})", flush=True)
            if getattr(error, "code", 0) in (403, 429):
                history["quota_stop"] = True
                break
            continue
        failed.pop(slug, None)
        done[slug] = {"checked": str(today), "through": str(until), **counts}
        reviews[slug] = held
        size += (counts["new"] + counts["updated"]) * 5000
        summaries.append((slug, counts))
        print(f"[history audit] {slug}: {counts}", flush=True)
    if active and active <= done.keys():
        history["finished"] = str(today)
    print(f"[history audit] cycle {history['cycle']}, completed={len(active & done.keys())}/{len(active)}, "
          f"deferred={len(active & failed.keys())}", flush=True)
    return summaries


def main():
    journals = fetch.load_json(Path(fetch.ROOT, "journals.json"), {})["journals"]
    state_path = Path(fetch.DATA, "state.json")
    review_path = Path(fetch.DATA, "history-review.json")
    state = fetch.load_json(state_path, {})
    reviews = fetch.load_json(review_path, {})
    budget = int(os.environ.get("AUDIT_JOURNALS", "4"))
    summaries = audit(journals, state, reviews, budget, date.today())
    fetch.save_json(str(review_path), reviews)
    fetch.save_json(str(state_path), state)
    if any(c["new"] or c["updated"] for _, c in summaries):
        try:
            fetch.embed_all_pending(journals)
        except fetch.EmbeddingUnavailable:
            print("::warning::Metadata saved; pending titles retry on the next collection.")
        fetch.rebuild_manifest(journals, refresh_stats=False)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fh:
            fh.write("Journal | New via OpenAlex | New via Crossref | Abstracts filled | Held for review\n"
                     "---|---:|---:|---:|---:\n")
            for slug, c in summaries:
                fh.write(f"{slug} | {c.get('new_oa',0)} | {c.get('new_cr',0)} | {c['abs_filled']} | {c['held']}\n")


if __name__ == "__main__":
    main()
