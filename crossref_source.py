"""Public Crossref REST client. Match journal ISSNs, never guess a publication day."""
import html
import gzip
import http.client
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date

BASE = "https://api.crossref.org/works"
FIELDS = "DOI,ISSN,title,author,published-online,published-print,published,abstract,type,container-title,created"
AGENT = "AcademicDailyDigest/2.0 (https://wakin-leo.github.io/3701-lecy-forever/)"
EXCLUDED = re.compile(
    r"^(?:correction(?:\s+(?:to|of)\b|\s*[:：]|$)|erratum|corrigendum|retraction\b|"
    r"editorial\b|book reviews?\b|obituary\b|issue information|front\s?matter|"
    r"back\s?matter|table of contents|acknowledg[e]?ments?\b|reviewers? list)|"
    r"\b(?:erratum|corrigendum|isbn)\b|(?:pp\.\s*\d+|(?:^|\s)[£$€]\d)", re.I)


def plain(value):
    text = re.sub(r"</?(?:jats:)?(?:p|title|sec|br)\b[^>]*>", " ", value or "", flags=re.I)
    return " ".join(html.unescape(re.sub(r"</?[a-zA-Z][^>]*>", "", text)).split())


def publication(row):
    for key in ("published-online", "published", "published-print"):
        parts = (row.get(key) or {}).get("date-parts") or [[]]
        if len(parts[0]) == 3:
            return date(*parts[0])


def normalize(row, start, end):
    doi = (row.get("DOI") or "").strip().lower()
    if row.get("type") != "journal-article" or not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
        return
    when = publication(row)
    if not when or not start <= when <= end:
        return
    title = plain((row.get("title") or [""])[0])
    abstract = re.sub(r"^abstract\b\s*[:.]?\s*", "", plain(row.get("abstract")), flags=re.I)
    authors = [plain(a.get("name") or " ".join(filter(None, (a.get("given"), a.get("family")))))
               for a in (row.get("author") or [])]
    authors = [a for a in authors if a]
    if not authors or not title or EXCLUDED.search(title):
        return
    if not abstract and re.search(r"\b(?:paperback|hardback|cloth|hardcover|[A-Z]\w+ Press)\b|"
                                  r"\bBy [A-Z]\w+.*\b20\d\d\b", title):
        return
    return {"doi": doi, "t": title, "a": authors, "d": when.isoformat(), "abs": abstract,
            "oa": "", "url": "https://doi.org/" + doi, "pdf": "", "k": [], "source": "crossref"}


def pages(filters, *, history=False):
    offset = 0
    step = 1000 if history else 500
    cursor = "*"
    while offset < (1000000 if history else 10000):
        params = {"filter": filters, "rows": step, "select": FIELDS}
        if history:
            params["cursor"] = cursor
        elif offset:
            params["offset"] = offset
        request = urllib.request.Request(BASE + "?" + urllib.parse.urlencode(params),
                                         headers={"User-Agent": AGENT, "Accept-Encoding": "gzip"})
        for attempt in range(3):
            time.sleep(1.1 * (2 ** attempt))
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    data = response.read()
                    if getattr(response, "headers", {}).get("Content-Encoding") == "gzip":
                        data = gzip.decompress(data)
                    message = json.loads(data)["message"]
                rows = message["items"]
                if len(rows) < min(step, message["total-results"] - offset):
                    raise ValueError("Incomplete Crossref page")
                break
            except urllib.error.HTTPError as exc:
                if exc.code not in (429, 500, 502, 503, 504) or attempt == 2:
                    raise
                if exc.code == 429:
                    time.sleep(max(10, int(exc.headers.get("Retry-After", "10"))))
            except (OSError, http.client.HTTPException, ValueError):
                if attempt == 2:
                    raise
        yield from rows
        offset += len(rows)
        if offset >= message["total-results"]:
            return
        if history:
            cursor = message["next-cursor"]
            if not cursor:
                raise ValueError("Missing Crossref cursor")
    raise ValueError("Narrow Crossref window")


def collect(journals, start, end):
    by_issn, result = {}, {}
    for j in journals:
        for issn in j["issns"]:
            if re.fullmatch(r"\d{4}-\d{3}[\dX]", issn):
                by_issn.setdefault(issn, set()).add(j["slug"])
    seen = set()
    failures = 0
    for i in range(0, len(journals), 4):
        group = journals[i:i + 4]
        filters = ["issn:" + code for j in group for code in j["issns"] if code in by_issn]
        if not filters:
            continue
        for field in ("online-pub-date", "pub-date"):
            query = ",".join(filters + ["type:journal-article", f"from-{field}:{start}", f"until-{field}:{end}"])
            try:
                for row in pages(query):
                    slugs = {s for code in (row.get("ISSN") or []) for s in by_issn.get(code, ())}
                    if len(slugs) != 1:
                        continue
                    try:
                        work = normalize(row, start, end)
                    except (ValueError, TypeError, AttributeError, IndexError):
                        continue
                    if work and work["doi"] not in seen:
                        seen.add(work["doi"])
                        result.setdefault(slugs.pop(), []).append(work)
            except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as exc:
                failures += 1
                print(f"::warning::Crossref group {i // 4 + 1} {field} deferred ({type(exc).__name__}).")
                if getattr(exc, "code", 0) in (403, 429):
                    return result, failures
    return result, failures
