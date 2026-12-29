"""Local preloading and translations of published metadata. Never reads personal state."""
from contextlib import closing, contextmanager
from datetime import date, timedelta
import hashlib
import http.client
import json
from pathlib import Path
import re
import sqlite3
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT.parent / "work"
DB = WORK / "digest-prepared.sqlite3"
CACHE = WORK / "digest-public"
PUBLIC = "https://wakin-leo.github.io/3701-lecy-forever/data/"
TARGET = 0.80
CAP = 1.20  # allow useful new arrivals after the daily target, including reservations
VERSION = "gpt-6.1-terra-zh-v1"
TITLES = ("逐条翻译英文学术标题为简体中文，保持学术语气、术语准确。每条最多选3个专业术语，"
          "在对应中文后紧跟（英文原词），不集中到句末，不重复标注缩写。仅输出每行一条原序号加英文句点和译文。")
ABSTRACT = ("把英文论文摘要逐句翻译成简体中文。每句严格两行，EN: 后保留完整英文原句，"
            "ZH: 后写对应简体中文译文。保持学术语气，术语准确。每句最多选2个专业术语，"
            "英文原词紧跟对应中文术语，如街头官僚（street-level bureaucrats）。"
            "不省略任何原句，不重复标题，不输出解释或术语表。")
ZH = re.compile(r"[\u3400-\u9fff]")
NUMBER = re.compile(r"^\s*(\d+)\s*[.．、)）:：]\s*(.+)$")
LOCKS = {kind: threading.Lock() for kind in ("titles", "abstract")}


def identity(kind, text):
    normalized = " ".join(text.split())
    return hashlib.sha256(f"{VERSION}\0{kind}\0{normalized}".encode()).hexdigest()


@contextmanager
def database():
    with closing(sqlite3.connect(DB, timeout=8)) as conn, conn:
        conn.execute("CREATE TABLE IF NOT EXISTS translations "
                     "(id TEXT PRIMARY KEY, kind TEXT, value TEXT, day TEXT, auto INTEGER)")
        yield conn


def counts():
    with database() as db:
        return dict(db.execute("SELECT kind,count(*) FROM translations WHERE day=? AND auto=1 AND value<>'' "
                               "GROUP BY kind", (date.today().isoformat(),)))


def valid_abstract(source, output):
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    if not lines or len(lines) % 2:
        return False
    english = []
    for i in range(0, len(lines), 2):
        en = re.fullmatch(r"EN\s*[:：]\s*(.+)", lines[i], re.I)
        zh = re.fullmatch(r"ZH\s*[:：]\s*(.+)", lines[i+1], re.I)
        if not en or not zh or not ZH.search(zh[1]):
            return False
        english.append(en[1])
    def compact(s):
        return "".join(c.casefold() for c in s if c.isalnum())
    return compact(source) == compact(" ".join(english))


def numbered(lines):
    items = {}
    for line in lines.splitlines():
        if not line.strip():
            continue
        match = NUMBER.match(line)
        if not match or int(match[1]) in items:
            return []
        items[int(match[1])] = match[2].strip()
    if set(items) != set(range(1, len(items)+1)):
        return []
    return [items[i+1] for i in range(len(items))]


def listing(items):
    return "\n".join(f"{i}. {item}" for i, item in enumerate(items, 1))


def translate(kind, prompt, generate, auto=False):
    """Keep the website's numbered and EN/ZH contracts; only pay for missing items."""
    prefix, sep, source = prompt.partition("\n\n")
    titles = kind == "titles"
    inputs = numbered(source) if titles else [source.strip()]
    if not sep or not inputs or len(inputs) > 10 or not all(inputs):
        return generate(kind, prompt, auto)
    keys = [identity(kind, text) for text in inputs]
    def cached():
        with database() as db:
            return dict(db.execute("SELECT id,value FROM translations WHERE id IN (" +
                                   ",".join("?" * len(keys)) + ") AND value<>''", keys))

    def render(values):
        if titles:
            return "\n".join(f"{i}. {values[k]}" for i, k in enumerate(keys, 1) if k in values)
        return values.get(keys[0], "")

    values = cached()
    if all(k in values for k in keys):
        return render(values)
    # A slow, unrelated API call must never hold up already prepared articles.
    with LOCKS[kind]:
        values = cached()
        missing = {k: s for k, s in zip(keys, inputs) if k not in values}
        if missing:
            tail = listing(missing.values()) if titles else next(iter(missing.values()))
            result = generate(kind, prefix + "\n\n" + tail, auto)
            rows = numbered(result) if titles else [result.strip()]
            if len(rows) != len(missing):
                rows = [""] * len(missing)
            records = []
            for (key, text), out in zip(missing.items(), rows):
                valid = ZH.search(out) if titles else valid_abstract(text, out)
                if valid:
                    values[key] = out
                if valid or auto:
                    records.append((key, kind, out if valid else "", date.today().isoformat(), int(auto)))
            with database() as db:
                db.executemany("INSERT OR REPLACE INTO translations VALUES (?,?,?,?,?)", records)
        return render(values)


def pending(paths, recent_only=False):
    """Read one publication year at a time, including older work once recent items are done."""
    today = date.today()
    recent = (today - timedelta(days=7)).isoformat()
    with database() as db:
        done = {row[0] for row in db.execute("SELECT id FROM translations WHERE value<>'' OR day=?",
                                             (today.isoformat(),))}
    for year in sorted({p.stem for p in paths}, reverse=True):
        if recent_only and year < recent[:4]:
            return
        rows = [w for path in paths if path.stem == year for w in json.loads(path.read_bytes())
                if w.get("d") and w["d"] <= today.isoformat() and (not recent_only or w["d"] >= recent)]
        rows.sort(key=lambda w: w["d"], reverse=True)
        for start in range(0, len(rows), 40):
            titles, abstracts = [], []
            for row in rows[start:start+40]:
                for kind, text, items in (("titles", row.get("t"), titles), ("abstract", row.get("abs"), abstracts)):
                    if not text or ZH.search(text) or not re.search("[a-zA-Z]{3}", text):
                        continue
                    if not 1 <= len(text.encode()) <= (1400 if kind == "titles" else 7000):
                        continue
                    if kind == "abstract" and len(text.split()) < 20:
                        continue
                    key = identity(kind, text)
                    if key not in done:
                        done.add(key)
                        items.append(" ".join(text.split()) if kind == "titles" else text.strip())
            for i in range(0, len(titles), 10):
                yield "titles", TITLES + "\n\n" + listing(titles[i:i+10])
            for abstract in abstracts:
                yield "abstract", ABSTRACT + "\n\n" + abstract


def download(name, stamp):
    request = urllib.request.Request(PUBLIC + name + "?v=" + stamp,
                                     headers={"User-Agent": "AcademicDailyDigest/2.0"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=25) as response:
                raw = response.read(16_000_001)
                if len(raw) > 16_000_000:
                    raise ValueError("Shard too large")
                return raw
        except (OSError, http.client.HTTPException):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()[:20]


def current_file(rel, stamp):
    if not re.fullmatch(r"[a-z0-9-]+/\d{4}\.json|emb/[a-z0-9-]+/\d{4}\.json", rel):
        raise ValueError("Invalid shard path")
    if not re.fullmatch("[a-f0-9]{20}", stamp):
        raise ValueError("Invalid shard stamp")
    target = CACHE / rel
    for path in (ROOT / "data" / rel, target):
        if path.is_file() and digest(path.read_bytes()) == stamp:
            return path
    raw = download(rel, stamp)
    if digest(raw) != stamp:
        raise ValueError("Wait for publication to finish")
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".tmp")
    tmp.write_bytes(raw)
    tmp.replace(target)
    return target


def published(model, dim):
    raw = download("index.json", str(int(time.time() // 300)))
    manifest = json.loads(raw)
    if manifest["embedding_model"] != model or manifest["embedding_dim"] != dim:
        raise ValueError("Wrong index model")
    articles, vectors = [], []
    for journal in manifest["journals"]:
        slug = journal["slug"]
        for year in journal["years"]:
            rel = f"{slug}/{year}.json"
            if journal["vectors"].get(year):
                stamp = journal["vectors"][year]
                vectors.append((current_file("emb/" + rel, stamp), stamp))
            articles.append(current_file(rel, journal["articles"][year]))
    if not articles or not vectors:
        raise ValueError("Empty manifest")
    return articles, vectors, manifest["pending_vectors"]
