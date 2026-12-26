#!/usr/bin/env python3
"""
Fetch journal article metadata from OpenAlex into per-year JSON shards.

Usage:
  python fetch.py recent    # fetch works published in the last RECENT_DAYS days
  python fetch.py backfill  # resume a bounded batch of older articles
  python fetch.py all       # recent first, then history

Data layout (repo root):
  journals.json            journal list (edited via the site's admin page)
  data/<slug>/<year>.json  article shards, one per journal per year
  data/index.json          manifest consumed by the site
  data/state.json          internal state (backfill progress)
"""
import concurrent.futures
import http.client
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, timedelta

BASE = "https://api.openalex.org/works"
MAILTO = "wakin-leo@users.noreply.github.com"  # OpenAlex polite pool
UNPAYWALL = "https://api.unpaywall.org/v2/"
UNPAYWALL_EMAIL = "zhan_leo@163.com"  # Unpaywall requires a contact email
RECENT_DAYS = 10  # overlap window so late updates to recent records get merged
# schema v2 (2026-09-18): records include best_oa_location.pdf_url as "pdf"
# schema v3 (2026-09-18): pdf now also tries every OpenAlex location, then
#                         Unpaywall as a fallback for non-closed works
PER_PAGE = 200
INITIAL_DAYS = 100
HISTORY_BATCHES = 10
HISTORY_SOFT_LIMIT = 900_000_000  # leave Pages space for new issues and the app

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")

SELECT = ",".join([
    "doi", "title", "publication_date", "authorships",
    "abstract_inverted_index", "open_access", "keywords", "type",
    "best_oa_location", "locations",
])


def http_get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "toc-digest/1.0"})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                return json.load(resp)
        except Exception as exc:  # noqa: BLE001
            if attempt == 4:
                raise
            wait = 2 ** attempt
            print(f"  retry {attempt + 1} after error: {exc} (wait {wait}s)")
            time.sleep(wait)


def reconstruct_abstract(inverted):
    """OpenAlex stores abstracts as {word: [positions]}; rebuild the text."""
    if not inverted:
        return ""
    pos = {}
    for word, positions in inverted.items():
        for p in positions:
            pos[p] = word
    text = " ".join(pos[i] for i in sorted(pos))
    # some publishers embed a leading "Abstract" label in the field
    for label in ("Abstract ", "ABSTRACT ", "Abstract. ", "Abstract: "):
        if text.startswith(label):
            text = text[len(label):]
            break
    return text.strip()


def pdf_from_openalex(work):
    """First pdf_url found in best_oa_location, then any other location."""
    best = (work.get("best_oa_location") or {}).get("pdf_url")
    if best:
        return best
    for loc in work.get("locations") or []:
        url = (loc or {}).get("pdf_url")
        if url:
            return url
    return ""


def normalize(work):
    authors = [
        a.get("author", {}).get("display_name", "")
        for a in work.get("authorships", [])
    ]
    authors = [a for a in authors if a]
    oa = work.get("open_access") or {}
    kws = [k.get("display_name", "") for k in (work.get("keywords") or [])[:8]]
    kws = [k for k in kws if k]
    doi = work.get("doi") or ""
    return {
        "doi": doi.replace("https://doi.org/", ""),
        "t": work.get("title") or "",
        "a": authors,
        "d": work.get("publication_date") or "",
        "abs": reconstruct_abstract(work.get("abstract_inverted_index")),
        "oa": oa.get("oa_status") or "closed",
        "url": oa.get("oa_url") or (("https://doi.org/" + doi.replace("https://doi.org/", "")) if doi else ""),
        "pdf": pdf_from_openalex(work),
        "k": kws,
    }


def unpaywall_pdf(doi):
    """Ask Unpaywall for a pdf url; '' when none or on any failure."""
    url = UNPAYWALL + urllib.parse.quote(doi) + "?email=" + urllib.parse.quote(UNPAYWALL_EMAIL)
    try:
        payload = http_get(url)
    except Exception as exc:  # noqa: BLE001
        print(f"  unpaywall lookup failed for {doi}: {exc}")
        return ""
    best = (payload.get("best_oa_location") or {}).get("url_for_pdf")
    if best:
        return best
    for loc in payload.get("oa_locations") or []:
        url = (loc or {}).get("url_for_pdf")
        if url:
            return url
    return ""


def enrich_pdfs(works):
    """Fill empty pdf fields via Unpaywall (only for non-closed works)."""
    todo = [w for w in works if not w["pdf"] and w["oa"] != "closed" and w["doi"]]
    if not todo:
        return 0
    print(f"  unpaywall fallback for {len(todo)} works ...", flush=True)
    filled = 0
    for i, w in enumerate(todo):
        pdf = unpaywall_pdf(w["doi"])
        if pdf:
            w["pdf"] = pdf
            filled += 1
        if (i + 1) % 100 == 0:
            print(f"  unpaywall progress {i + 1}/{len(todo)}, filled {filled}", flush=True)
        time.sleep(0.1)  # Unpaywall fair-use: stay well under 100k/day pacing
    print(f"  unpaywall filled {filled}/{len(todo)}")
    return filled


def works_page(issns, from_date=None, to_date=None, page=1):
    flt = "primary_location.source.issn:" + "|".join(issns)
    flt += ",type:article|review,has_doi:true"
    if from_date:
        flt += f",from_publication_date:{from_date}"
    if to_date:
        flt += f",to_publication_date:{to_date}"
    params = {
        "filter": flt,
        "per-page": PER_PAGE,
        "page": page,
        "sort": "publication_date:desc",
        "mailto": MAILTO,
        "select": SELECT,
    }
    payload = http_get(BASE + "?" + urllib.parse.urlencode(params))
    rows, count = payload["results"], payload["meta"]["count"]
    if len(rows) < min(PER_PAGE, count - (page - 1) * PER_PAGE):
        raise ValueError("OpenAlex returned an incomplete page")
    return rows, count


def fetch_works(issns, from_date=None, to_date=None):
    """Numbered pages for bounded date ranges. Never silently truncate a window."""
    for page in range(1, 10000 // PER_PAGE + 1):
        rows, count = works_page(issns, from_date, to_date, page)
        yield from rows
        if page * PER_PAGE >= count:
            return
        time.sleep(0.12)
    raise ValueError("Narrow the publication window before retrying")


def history_batch(journal, until):
    """Read one page, leaving the final (potentially partial) day for next time."""
    issns = journal["issns"]
    rows, count = works_page(issns, to_date=until)
    if len(rows) >= count:
        return rows, None
    boundary = rows[-1]["publication_date"]
    if not boundary or boundary > until:
        raise ValueError("Invalid publication boundary")
    complete = [w for w in rows if w["publication_date"] > boundary]
    if complete:
        return complete, boundary
    # A single issue can have more than a page of records on the same date.
    day = list(fetch_works(issns, boundary, boundary))
    if len(day) < len(rows):
        raise ValueError("Incomplete issue")
    return day, (date.fromisoformat(boundary) - timedelta(days=1)).isoformat()


def resume_history(journals, state, budget):
    until = state.setdefault("backfill_until", {})
    todo = [j for j in journals if j["slug"] in until and not state["backfill_done"].get(j["slug"])]
    if not todo or not budget:
        return
    size = sum(os.path.getsize(os.path.join(root, f))
               for root, _, files in os.walk(DATA) for f in files)
    # Round robin, including after a failed request or the end of a run.
    cursor = state.get("backfill_next")
    first = next((i for i, j in enumerate(todo) if j["slug"] == cursor), 0)
    todo = todo[first:] + todo[:first]
    for _ in range(budget):
        if not todo:
            break
        if size >= HISTORY_SOFT_LIMIT:
            print("::warning::History paused near the GitHub Pages size limit. Recent updates continue.")
            break
        j = todo.pop(0)
        slug = j["slug"]
        try:
            raw, older = history_batch(j, until[slug])
            rows = [normalize(w) for w in raw]
            if any(not w["doi"] or not w["d"] for w in rows):
                raise ValueError("Incomplete article")
            n = upsert_works(slug, rows)
            size += sum(len(json.dumps(w, ensure_ascii=False).encode()) + 1500 for w in rows)
            if older is None:
                state["backfill_done"][slug] = True
                del until[slug]
            else:
                until[slug] = older
                todo.append(j)
            print(f"[history] {slug}: {n} records, next cutoff {older}", flush=True)
        except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as exc:
            print(f"::warning::History for {slug} deferred ({type(exc).__name__}).")
            todo.append(j)
            state["backfill_next"] = todo[0]["slug"]
            break
        state["backfill_next"] = todo[0]["slug"] if todo else None


def load_json(path, default):
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return default


def save_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def upsert_works(slug, works):
    """Merge normalized works into per-year shards. Returns count merged."""
    by_year = {}
    for w in works:
        if not w["d"] or not w["doi"]:
            continue
        by_year.setdefault(w["d"][:4], []).append(w)
    n = 0
    for year, items in by_year.items():
        path = os.path.join(DATA, slug, f"{year}.json")
        shard = load_json(path, [])
        idx = {x["doi"]: i for i, x in enumerate(shard)}
        for w in items:
            if w["doi"] in idx:
                shard[idx[w["doi"]]] = w
            else:
                shard.append(w)
            n += 1
        shard.sort(key=lambda x: x["d"], reverse=True)
        save_json(path, shard)
    return n


def source_stats(issn):
    """OpenAlex journal-level metrics (2yr mean citedness, h-index)."""
    url = ("https://api.openalex.org/sources/issn:" + urllib.parse.quote(issn)
           + "?select=summary_stats&mailto=" + MAILTO)
    try:
        s = http_get(url).get("summary_stats") or {}
    except Exception as exc:  # noqa: BLE001
        print(f"  source stats failed for {issn}: {exc}")
        return None
    m2 = s.get("2yr_mean_citedness")
    return {"m2": round(m2, 1) if m2 is not None else None, "h": s.get("h_index")}


# ---------- title embeddings for semantic search (optional) ----------

EMB_URL = "https://api.siliconflow.cn/v1/embeddings"
EMB_MODEL = "BAAI/bge-m3"
EMB_DIM = 1024
EMB_BATCH = 32
EMB_WORKERS = 16
EMB_KEY = os.environ.get("SILICONFLOW_API_KEY", "").strip()


class EmbeddingUnavailable(Exception):
    """Stop this run's embedding work without dropping journal updates."""


def emb_path(slug, year):
    return os.path.join(DATA, "emb", slug, f"{year}.json")


def embed_batch(texts, key):
    """Split invalid inputs only. Retrying a rejected key per title cannot help."""
    if not texts:
        return []
    payload = {"model": EMB_MODEL, "input": texts}
    req = urllib.request.Request(
        EMB_URL, data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json",
                 "Authorization": "Bearer " + key})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.load(resp)
        rows = sorted(data["data"], key=lambda x: x["index"])
        if [d["index"] for d in rows] != list(range(len(texts))):
            raise EmbeddingUnavailable("incomplete embedding response")
        vectors = [d["embedding"] for d in rows]
        if not all(isinstance(v, list) and len(v) == EMB_DIM and any(v)
                   and all(isinstance(x, (float, int)) and math.isfinite(x) for x in v)
                   for v in vectors):
            raise EmbeddingUnavailable("invalid embedding dimensions or values")
        return vectors
    except urllib.error.HTTPError as exc:
        if exc.code not in (400, 413, 422):
            raise EmbeddingUnavailable(f"HTTP {exc.code}") from None
        if len(texts) == 1:
            print(f"  embedding skipped one invalid input (HTTP {exc.code})")
            return [None]
        mid = len(texts) // 2
        return embed_batch(texts[:mid], key) + embed_batch(texts[mid:], key)
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as exc:
        raise EmbeddingUnavailable(type(exc).__name__) from None


def quantize_b64(vec):
    """Unit-normalize, then int8-quantize; returns base64 of the raw bytes."""
    import array
    import base64
    norm = math.sqrt(sum(x * x for x in vec)) or 1.0
    q = array.array("b", (max(-127, min(127, int(round(x / norm * 127)))) for x in vec))
    return base64.b64encode(q.tobytes()).decode("ascii")


def embed_with_retry(texts, key):
    """Back off on temporary failures, never retry credentials or billing errors."""
    for attempt in range(4):
        try:
            return embed_batch(texts, key)
        except EmbeddingUnavailable as exc:
            if attempt == 3 or str(exc) not in (
                    "HTTP 429", "HTTP 500", "HTTP 502", "HTTP 503", "HTTP 504",
                    "TimeoutError", "URLError", "RemoteDisconnected"):
                raise
            time.sleep(4 * 2 ** attempt)


def embed_journal(slug, key):
    """Fetch missing title vectors in bounded batches. One writer per shard."""
    jdir = os.path.join(DATA, slug)
    if not os.path.isdir(jdir):
        return 0
    todo, shards = [], {}
    for fn in sorted(os.listdir(jdir)):
        if not (fn.endswith(".json") and fn[:4].isdigit()):
            continue
        year = fn[:4]
        shard = load_json(emb_path(slug, year), {"dim": EMB_DIM, "items": {}})
        for w in load_json(os.path.join(jdir, fn), []):
            if w.get("doi") and w.get("t") and w["doi"] not in shard["items"]:
                shards[year] = shard
                todo.append((year, w["doi"], w["t"]))
    if not todo:
        return 0
    chunks = iter(todo[i:i + EMB_BATCH] for i in range(0, len(todo), EMB_BATCH))

    def persist(chunk, vecs):
        # Only the main thread updates files, even when batches share a year.
        changed = set()
        for (year, doi, _), vec in zip(chunk, vecs):
            if vec:
                shards[year]["items"][doi] = quantize_b64(vec)
                changed.add(year)
        for year in changed:
            save_json(emb_path(slug, year), shards[year])
        return sum(bool(v) for v in vecs)

    # Check the service with a real first batch before allowing concurrent calls.
    first = next(chunks)
    n = persist(first, embed_with_retry([t for _, _, t in first], key))
    if len(todo) <= 4 * EMB_BATCH:
        for chunk in chunks:
            time.sleep(0.2)
            n += persist(chunk, embed_with_retry([t for _, _, t in chunk], key))
        return n
    pending = {}
    error = None
    with concurrent.futures.ThreadPoolExecutor(max_workers=EMB_WORKERS) as pool:
        while True:
            while not error and len(pending) < EMB_WORKERS:
                chunk = next(chunks, None)
                if chunk is None:
                    break
                pending[pool.submit(embed_with_retry, [t for _, _, t in chunk], key)] = chunk
                time.sleep(0.075)
            if not pending:
                break
            done, _ = concurrent.futures.wait(pending, return_when=concurrent.futures.FIRST_COMPLETED)
            before = n
            for future in done:
                chunk = pending.pop(future)
                try:
                    n += persist(chunk, future.result())
                except EmbeddingUnavailable as exc:
                    error = error or exc
            if n // 2000 != before // 2000:
                print(f"[progress] {slug} {n}/{len(todo)}", flush=True)
    if error:
        raise error
    return n


def embed_all_pending(journals):
    if not EMB_KEY:
        print("[embed] SILICONFLOW_API_KEY not set; skipping embeddings")
        return
    for j in journals:
        n = embed_journal(j["slug"], EMB_KEY)
        if n:
            print(f"[embed] {j['slug']}: {n} titles embedded", flush=True)


def rebuild_manifest(journals):
    manifest = {"updated": date.today().isoformat(), "journals": [], "pending_vectors": 0}
    until = load_json(os.path.join(DATA, "state.json"), {}).get("backfill_until", {})
    for j in journals:
        jdir = os.path.join(DATA, j["slug"])
        years = {}
        if os.path.isdir(jdir):
            for fn in os.listdir(jdir):
                if fn.endswith(".json") and fn[:4].isdigit():
                    shard = load_json(os.path.join(jdir, fn), [])
                    years[fn[:4]] = len(shard)
                    indexed = load_json(emb_path(j["slug"], fn[:4]), {"items": {}})["items"]
                    manifest["pending_vectors"] += sum(
                        1 for w in shard if w.get("doi") and w.get("t") and w["doi"] not in indexed
                    )
        entry = dict(j)
        if j["slug"] in until:
            entry["backfill_until"] = until[j["slug"]]
        for issn in j.get("issns", []):
            st = source_stats(issn)
            if st:
                entry["stats"] = st
                break
        entry["years"] = dict(sorted(years.items(), reverse=True))
        manifest["journals"].append(entry)
    save_json(os.path.join(DATA, "index.json"), manifest)
    return manifest["pending_vectors"]


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    if mode not in ("all", "backfill", "recent"):
        raise SystemExit("Expected all, recent or backfill")
    journals = load_json(os.path.join(ROOT, "journals.json"), {"journals": []})["journals"]
    state = load_json(os.path.join(DATA, "state.json"), {"backfill_done": {}})

    until = state.setdefault("backfill_until", {})
    for j in journals:
        slug = j["slug"]
        new = not state["backfill_done"].get(slug) and slug not in until
        if (new and mode == "recent") or (not new and mode == "backfill"):
            continue
        start = date.today() - timedelta(days=INITIAL_DAYS if new else RECENT_DAYS)
        print(f"[recent] {j['name']} (since {start}) ...", flush=True)
        works = [normalize(w) for w in fetch_works(j["issns"], from_date=start.isoformat())]
        enrich_pdfs(works)
        n = upsert_works(slug, works)
        if new:
            until[slug] = (start - timedelta(days=1)).isoformat()
        print(f"  -> {n} records merged")

    if mode in ("backfill", "all"):
        resume_history(journals, state, int(os.environ.get("HISTORY_BATCHES", HISTORY_BATCHES)))
        save_json(os.path.join(DATA, "state.json"), state)

    try:
        embed_all_pending(journals)
    except EmbeddingUnavailable as exc:
        print(f"::warning title=Semantic indexing paused::{exc}. Check the embedding service and SILICONFLOW_API_KEY.")
    pending = rebuild_manifest(journals)
    print(f"manifest rebuilt; pending vectors={pending}")
    if pending:
        print(f"::warning title=Incomplete semantic index::{pending} titles are only available in keyword search.")


if __name__ == "__main__":
    main()
