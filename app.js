/* Daily Digest — front-end logic. No build step, no dependencies. */
(function () {
  "use strict";

  var REPO = "Wakin-Leo/3701-lecy-forever";
  var API = "https://api.github.com/repos/" + REPO + "/contents/";
  var RECENT_WINDOW_DAYS = 30;
  var PALETTE = ["#1f3a5f", "#8c2f39", "#2f6f4f", "#7a5c1e", "#5b3a8c",
                 "#a34a1f", "#1e6e7a", "#6d3b5e", "#45526b", "#3f6212"];
  var ROUTES = ["latest", "archive", "favs", "notes", "admin"];

  /* field taxonomy: slug -> field key */
  var FIELD_ORDER = ["pa", "polisci", "psych", "ling", "crisis", "management", "other"];
  var FIELD_LABEL = { pa: "PA", polisci: "政治学", psych: "心理学", ling: "语言学", crisis: "危机应对",
    management: "管理科学", other: "其他" };
  var JFIELD = {
    "pub-admin": "pa", "par": "pa", "pmr": "pa", "governance": "pa", "jpart": "pa",
    "ppmg": "pa", "reg-gov": "pa", "policy-sci": "pa", "policy-politics": "pa",
    "ppa": "pa", "policy-studies": "pa", "jpp": "pa", "rpr": "pa", "japp": "pa",
    "roppa": "pa", "giq": "pa", "arpa": "pa", "ipmj": "pa", "jpam": "pa",
    "polcomm": "polisci", "polpsych": "polisci", "bjps": "polisci",
    "apsr": "polisci", "ajps": "polisci", "jop": "polisci",
    "jesp": "psych", "johp": "psych", "aropob": "psych", "chb": "psych",
    "arpsych": "psych", "cognition": "psych", "bjsp": "psych", "jpsp": "psych",
    "bjp": "psych", "jepg": "psych", "mgmt-sci": "management",
    "das": "ling", "jlp": "ling", "appl-ling": "ling", "ling-typ": "ling",
    "appl-corpus-ling": "ling", "j-socioling": "ling", "cds": "ling",
    "jlsp": "ling", "ijld": "ling", "discourse-edu": "ling",
    "lang-soc": "ling", "disc-comm": "ling", "disc-studies": "ling",
    "soc-sem": "ling", "j-prag": "ling",
    "jccm": "crisis",
    "risk-anal": "crisis"
  };

  var S = {
    personal: "guest",
    manifest: null,
    jBySlug: {},
    shardCache: {},   // "slug/year" -> array
    jColor: {},       // slug -> color
    workIndex: {},    // doi -> work (with _j journal name)
    favs: { categories: ["待读", "重要"], items: [] },
    highlights: { items: [] },
    read: { items: [] },
    favCat: null,     // active category filter in favs view
    activeJournals: null,
    query: "",
    searchScope: "full",   // "full" = 标题+摘要+关键词+刊名；"title" = 仅标题
    yearRange: "",         // "" 或 "lo:hi"（距今年数，仅搜索时生效）
    semActive: false,      // 语义搜索结果是否正占据着 latest 列表
    mode: "browse",        // "browse" 浏览流（近90天）| "search" 搜索结果
    unreadOnly: false,
    recentDays: 90,   // latest-view window; "+90 days" button extends it
    minYear: null,
    adminList: null,
    route: "latest"
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function nowStr() {
    var d = new Date();
    function p(n) { return ("0" + n).slice(-2); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
           " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  /* ---------- toast ---------- */
  var toastTimer = null;
  function toast(msg, sticky) {
    var t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  /* ---------- plain data reads ---------- */

  function fetchJson(path) {
    return fetch(path + (path.indexOf("?") < 0 ? "?" : "&") + "t=" + Date.now())
      .then(function (r) { if (!r.ok) throw new Error(path + ": " + r.status); return r.json(); });
  }

  function loadShard(slug, year) {
    var key = slug + "/" + year;
    if (S.shardCache[key]) return Promise.resolve(S.shardCache[key]);
    return fetchJson("data/" + key + ".json").then(function (d) {
      S.shardCache[key] = d;
      return d;
    }).catch(function () { return null; });
  }

  // Reading the journal feed never depends on GitHub authentication. Only
  // populate personal views after checking the saved token against the owner.
  function loadPersonalData() {
    if (!localStorage.getItem("gh_token")) return;
    S.personal = "loading";
    return fetch("https://api.github.com/user", { headers: ghHeaders(), cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("GitHub authentication failed");
        return res.json();
      }).then(function (account) {
        if (account.id !== 203160330) throw new Error("Different account");
        return Promise.all(["favorites", "highlights", "read"].map(function (name) {
          return ghGetFile("user/" + name + ".json").then(function (file) {
            var value = file && decodeFile(file);
            if (!value || !Array.isArray(value.items) ||
                (name === "favorites" && !Array.isArray(value.categories))) {
              throw new Error("Personal data unavailable");
            }
            return value;
          });
        }));
      }).then(function (data) {
        S.favs = data[0];
        S.highlights = data[1];
        S.read = data[2];
        S.personal = "ready";
      }).catch(function () {
        S.personal = "error";
      }).then(function () {
        if (S.route === "favs" && S.personal !== "ready") renderFavs();
        if (S.route === "notes") renderNotes();
        if (S.personal !== "ready") return;
        refreshFavUi();
        document.querySelectorAll(".entry").forEach(function (entry) {
          updateReadButton(entry, isRead(entry.dataset.doi));
        });
        if (S.unreadOnly && S.route === "latest" && S.mode === "browse" && !S.semActive) renderLatest();
        if (S.unreadOnly && S.route === "archive") renderArchive();
      });
  }

  function personalMessage() {
    if (S.personal === "loading") return "正在同步个人记录…";
    if (S.personal === "error") return "个人记录同步失败，请检查网络或重新保存站主的 GitHub 令牌。";
    return "个人记录仅在「期刊管理」中连接站主的 GitHub 账号后显示。";
  }

  /* ---------- GitHub write helpers (token in localStorage) ---------- */

  function ghHeaders() {
    return {
      "Authorization": "Bearer " + (localStorage.getItem("gh_token") || ""),
      "Accept": "application/vnd.github+json"
    };
  }
  function requireToken() {
    if (S.personal === "ready" && localStorage.getItem("gh_token")) return true;
    toast(personalMessage());
    return false;
  }
  function ghGetFile(path) {
    return fetch(API + encodeURI(path), { headers: ghHeaders(), cache: "no-store" }).then(function (r) {
      if (r.status === 404) return r.text().then(function () { return null; });
      if (!r.ok) throw new Error("读取失败 " + r.status);
      return r.json();
    });
  }
  function decodeFile(f) {
    return JSON.parse(decodeURIComponent(escape(atob(f.content.replace(/\n/g, "")))));
  }
  function b64(s) { return btoa(unescape(encodeURIComponent(s))); }
  function ghPutRaw(path, text, sha, message) {
    var body = { message: message, content: b64(text) };
    if (sha) body.sha = sha;
    return fetch(API + encodeURI(path), {
      method: "PUT", headers: ghHeaders(), body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) throw new Error("写入失败 " + r.status);
      return r.json();
    });
  }
  function ghPutB64(path, b64content, message) {
    // binary-safe variant: content already base64 (e.g. an image)
    return fetch(API + encodeURI(path), {
      method: "PUT", headers: ghHeaders(),
      body: JSON.stringify({ message: message, content: b64content })
    }).then(function (r) {
      if (!r.ok) throw new Error("写入失败 " + r.status);
      return r.json();
    });
  }
  function ghDeleteFile(path, sha, message) {
    return fetch(API + encodeURI(path), {
      method: "DELETE", headers: ghHeaders(),
      body: JSON.stringify({ message: message, sha: sha })
    }).then(function (r) {
      if (!r.ok) throw new Error("删除失败 " + r.status);
      return r.json();
    });
  }

  /* ---------- entry rendering ---------- */

  function oaLabel(status) { return status === "closed" ? "非 OA" : "OA"; }

  function isFaved(doi) {
    return S.favs.items.some(function (x) { return x.doi === doi; });
  }

  function isRead(doi) {
    return S.read.items.indexOf(doi) >= 0;
  }

  function entryHtml(w, journalName) {
    var doiUrl = "https://doi.org/" + w.doi;
    var color = S.jColor[w._slug] || "var(--line)";
    var oaCls = w.oa === "closed" ? "oa-badge closed" : "oa-badge";
    var abs = w.abs
      ? '<details class="abs"><summary>摘要</summary><p>' + esc(w.abs) + "</p>" +
        '<div class="abs-zh" hidden></div><button class="tr-btn">翻译摘要</button></details>'
      : (w.oa ? '<div class="kws"><span class="kw">摘要缺失</span></div>' : "");
    var star = isFaved(w.doi) ? "★" : "☆";
    var read = isRead(w.doi);
    return '<div class="entry' + (read ? " is-read" : "") + '" style="--jc:' + color + '" data-doi="' + esc(w.doi) + '">' +
      '<button class="read-toggle' + (read ? " on" : "") + '" data-doi="' + esc(w.doi) +
      '" title="' + (read ? "取消已读" : "标为已读") + '">' + (read ? "已读" : "标为已读") + "</button>" +
      '<div class="entry-title">' + esc(w.t || '来源未提供标题') + '</div><div class="title-zh" hidden></div>' +
      '<div class="entry-meta"><span class="jtag"><span class="dot"></span>' + esc(journalName) + "</span>" +
      (w._showDate ? '<span class="entry-date">' + esc(w.d) + "</span>" : "") +
      (w._score != null ? '<span class="sem-score">相关度 ' + w._score.toFixed(2) + "</span>" : "") +
      "<span>" + esc(w.a.join(", ")) + "</span>" +
      (w.oa ? '<span class="' + oaCls + '">' + esc(oaLabel(w.oa)) + "</span>" : "") +
      '<button class="cite-btn" data-doi="' + esc(w.doi) + '" title="复制 APA 引文">APA</button>' +
      '<button class="fav-btn' + (isFaved(w.doi) ? " faved" : "") + '" data-doi="' + esc(w.doi) +
      '" title="收藏">' + star + "</button></div>" +
      '<div class="doi-line">DOI：<a href="' + esc(doiUrl) + '" target="_blank" rel="noopener">' + esc(w.doi) + "</a>" +
      (w.pdf ? ' · <a class="pdf-link" href="' + esc(w.pdf) + '" target="_blank" rel="noopener">PDF 全文</a>' : "") +
      "</div>" +
      abs + "</div>";
  }

  function renderGrouped(list, container, journalMap) {
    if (!list.length) { container.innerHTML = '<div class="empty">没有符合条件的记录</div>'; return; }
    var html = "", lastDate = "";
    list.forEach(function (w) {
      w._j = journalMap[w._slug] || w.j || "";
      w._showDate = false;
      w._score = null;
      S.workIndex[w.doi] = w;
      if (w.d !== lastDate) {
        lastDate = w.d;
        html += '<div class="date-head">' + esc(w.d) + "</div>";
      }
      html += entryHtml(w, w._j);
    });
    container.innerHTML = html;
    translateTitles(container);
  }

  function passesFilters(w, ignoreQuery) {
    if (S.activeJournals && !S.activeJournals.has(w._slug)) return false;
    if (S.unreadOnly && isRead(w.doi)) return false;
    if (ignoreQuery) return true;
    if (S.query && S.yearRange) {
      var age = new Date().getFullYear() - (parseInt((w.d || "").slice(0, 4), 10) || 0);
      var yr = S.yearRange.split(":");
      if (age < +yr[0] || age > +yr[1]) return false;
    }
    if (S.query) {
      var hay;
      if (S.searchScope === "title") {
        hay = String(w.t || "").toLowerCase();
      } else {
        var jname = (S.jBySlug[w._slug] && S.jBySlug[w._slug].name) || w._j || w.j || "";
        var flabel = FIELD_LABEL[JFIELD[w._slug] || "other"] || "";
        hay = (w.t + " " + (w.abs || "") + " " + (w.k || []).join(" ") +
               " " + jname + " " + flabel).toLowerCase();
      }
      if (hay.indexOf(S.query) < 0) return false;
    }
    return true;
  }

  /* ---------- latest view ---------- */

  function soloJournal() {
    // returns the slug when the filter is exactly one journal, else null
    if (S.activeJournals && S.activeJournals.size === 1) {
      return Array.from(S.activeJournals)[0];
    }
    return null;
  }

  /* journal-filter persistence (this browser) */
  var FILTER_KEY = "dd_filter_v1";
  function saveFilter() {
    try {
      if (S.activeJournals && S.activeJournals.size) {
        localStorage.setItem(FILTER_KEY, JSON.stringify(Array.from(S.activeJournals)));
      } else {
        localStorage.removeItem(FILTER_KEY);
      }
    } catch (e) { /* ignore */ }
  }
  function restoreFilter() {
    try {
      var arr = JSON.parse(localStorage.getItem(FILTER_KEY) || "null");
      if (arr && arr.length) {
        var valid = arr.filter(function (s) { return S.jBySlug[s]; });
        if (valid.length) S.activeJournals = new Set(valid);
      }
    } catch (e) { /* ignore */ }
  }

  function renderChips() {
    var box = $("journal-chips");
    box.innerHTML = "";
    var solo = soloJournal();

    // group journals by field, preserving manifest order inside each field
    var groups = {};
    S.manifest.journals.forEach(function (j) {
      var f = JFIELD[j.slug] || "other";
      (groups[f] = groups[f] || []).push(j);
    });

    FIELD_ORDER.forEach(function (f) {
      var js = groups[f];
      if (!js || !js.length) return;
      var groupOn = !!(S.activeJournals && S.activeJournals.size === js.length &&
        js.every(function (j) { return S.activeJournals.has(j.slug); }));
      var wrap = document.createElement("div");
      wrap.className = "fgroup";
      var chip = document.createElement("button");
      var anyOn = js.some(function (j) { return !S.activeJournals || S.activeJournals.has(j.slug); });
      chip.className = "chip fchip" + ((anyOn && solo) || groupOn ? " on" : "");
      chip.innerHTML = esc(FIELD_LABEL[f]) + ' <span class="caret">▾</span>';
      chip.onclick = function (e) {
        e.stopPropagation();
        var wasOpen = wrap.classList.contains("open");
        document.querySelectorAll(".fgroup.open").forEach(function (g) { g.classList.remove("open"); });
        if (!wasOpen) wrap.classList.add("open");
      };
      var panel = document.createElement("div");
      panel.className = "fpanel";
      var gall = document.createElement("button");
      gall.className = "fjournal fall" + (groupOn ? " on" : "");
      gall.innerHTML = '<span class="dot" style="background:var(--accent)"></span>整组：' +
        esc(FIELD_LABEL[f]) + "（" + js.length + " 刊）";
      gall.onclick = function (e) {
        e.stopPropagation();
        S.activeJournals = groupOn ? null : new Set(js.map(function (j) { return j.slug; }));
        saveFilter();
        document.querySelectorAll(".fgroup.open").forEach(function (g) { g.classList.remove("open"); });
        renderChips(); renderLatest();
      };
      panel.appendChild(gall);
      js.forEach(function (j) {
        var b = document.createElement("button");
        b.className = "fjournal" + (S.activeJournals && S.activeJournals.has(j.slug) ? " on" : "");
        b.innerHTML = '<span class="dot" style="background:' + S.jColor[j.slug] + '"></span>' + esc(j.name);
        b.onclick = function (e) {
          e.stopPropagation();
          if (solo === j.slug) {
            S.activeJournals = null;           // click again: back to all
          } else {
            S.activeJournals = new Set([j.slug]);
          }
          saveFilter();
          document.querySelectorAll(".fgroup.open").forEach(function (g) { g.classList.remove("open"); });
          renderChips(); renderLatest();
        };
        panel.appendChild(b);
      });
      wrap.appendChild(chip);
      wrap.appendChild(panel);
      box.appendChild(wrap);
    });

    // active filter indicator (single journal / whole field / custom set)
    if (S.activeJournals) {
      var label;
      if (solo) {
        var j0 = S.manifest.journals.filter(function (x) { return x.slug === solo; })[0];
        label = "仅看：" + (j0 ? j0.name : solo);
      } else {
        var fset = {};
        S.activeJournals.forEach(function (s) { fset[JFIELD[s] || "other"] = true; });
        var fk = Object.keys(fset);
        label = fk.length === 1
          ? "仅看：" + FIELD_LABEL[fk[0]] + "（" + S.activeJournals.size + " 刊）"
          : "仅看：已选 " + S.activeJournals.size + " 刊";
      }
      var ind = document.createElement("button");
      ind.className = "chip filter-ind";
      ind.innerHTML = esc(label) + " ✕";
      ind.onclick = function () {
        S.activeJournals = null;
        saveFilter();
        renderChips(); renderLatest();
      };
      box.appendChild(ind);
    }
  }

  // close field panels on outside click
  document.addEventListener("click", function (e) {
    if (!(e.target.closest && e.target.closest(".fgroup"))) {
      document.querySelectorAll(".fgroup.open").forEach(function (g) { g.classList.remove("open"); });
    }
  });

  function renderLatest() {
    var generation = S.latestGeneration = (S.latestGeneration || 0) + 1;
    S.semActive = false;
    S.mode = "browse";
    var container = $("latest-list");
    container.innerHTML = '<div class="loading">正在加载题录…</div>';
    // Article dates are calendar dates. Use the reader's local day near midnight.
    var cutoff = new Date();
    function calendarDay(d) {
      return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
        "-" + String(d.getDate()).padStart(2, "0");
    }
    var today = calendarDay(cutoff);
    cutoff.setDate(cutoff.getDate() - S.recentDays);
    var cut = calendarDay(cutoff);
    var thisYear = new Date().getFullYear();
    var years = [];
    for (var y = thisYear; y >= +cut.slice(0, 4); y--) years.push(String(y));
    var jobs = [], unavailable = 0;
    S.manifest.journals.forEach(function (j) {
      if (S.activeJournals && !S.activeJournals.has(j.slug)) return;
      years.forEach(function (y) {
        if (j.years && j.years[y]) jobs.push(loadShard(j.slug, y).then(function (d) {
          if (!d) { unavailable++; return []; }
          d.forEach(function (w) { w._slug = j.slug; });
          return d;
        }));
      });
    });
    var jmap = {};
    S.manifest.journals.forEach(function (j) { jmap[j.slug] = j.name; });
    Promise.all(jobs).then(function (sets) {
      if (generation !== S.latestGeneration || S.mode !== "browse" || S.semActive) return;
      if (unavailable && unavailable === jobs.length) {
        $("stats").textContent = "";
        container.textContent = "题录加载失败，请检查网络后刷新页面。";
        $("load-more").hidden = true;
        return;
      }
      var all = [];
      sets.forEach(function (d) {
        d.forEach(function (w) { if (w.d >= cut) all.push(w); });
      });
      all.sort(function (a, b) { return a.d < b.d ? 1 : -1; });
      var shown = all.filter(function (w) { return passesFilters(w, true); });
      var todayItems = shown.filter(function (w) { return w.d === today; });
      $("stats").textContent = "近 " + S.recentDays + " 天共 " + shown.length +
        " 条" + (todayItems.length ? " · 今日发表 " + todayItems.length + " 条" : "") +
        (unavailable ? " · 部分题录加载失败，请刷新重试" : "");
      var earlier = shown.filter(function (w) { return w.d !== today; });
      container.innerHTML = "";
      if (todayItems.length) {
        var det = document.createElement("details");
        det.className = "today-block";
        det.open = true;
        var sum = document.createElement("summary");
        sum.innerHTML = "今日发表 <span class=\"tb-n\">" + todayItems.length + "</span> 条";
        det.appendChild(sum);
        var inner = document.createElement("div");
        inner.className = "today-items";
        var th = "";
        todayItems.forEach(function (w) {
          w._j = jmap[w._slug] || w.j || "";
          w._showDate = false;
          w._score = null;
          S.workIndex[w.doi] = w;
          th += entryHtml(w, w._j);
        });
        inner.innerHTML = th;
        det.appendChild(inner);
        container.appendChild(det);
        translateTitles(inner);
        if (earlier.length) {
          var sep = document.createElement("div");
          sep.className = "date-head";
          sep.textContent = "更早";
          container.appendChild(sep);
        }
      }
      if (earlier.length || !todayItems.length) {
        var rest = document.createElement("div");
        container.appendChild(rest);
        renderGrouped(earlier.length ? earlier : shown, rest, jmap);
      }
      var lm = $("load-more");
      lm.hidden = false;
      lm.style.display = "block";
      lm.style.margin = "18px auto";
      var atEarliest = S.minYear != null && +cut.slice(0, 4) <= S.minYear;
      lm.disabled = atEarliest;
      lm.textContent = atEarliest ? "已追溯到有记录的最早年份" : "向前追溯 90 天";
    });
  }

  /* ---------- archive view ---------- */

  function initArchive() {
    var sel = $("arc-journal");
    sel.innerHTML = "";
    S.manifest.journals.forEach(function (j) {
      var o = document.createElement("option");
      o.value = j.slug; o.textContent = j.name;
      sel.appendChild(o);
    });
    sel.onchange = fillYears;
    $("arc-year").onchange = renderArchive;
    fillYears();
  }

  function fillYears() {
    var slug = $("arc-journal").value;
    var j = S.manifest.journals.filter(function (x) { return x.slug === slug; })[0];
    var ys = $("arc-year");
    $("history-status").textContent = j.backfill_until
      ? j.backfill_until + " 及以前的题录正在分批补录。" : "";
    ys.innerHTML = "";
    Object.keys(j.years || {}).sort().reverse().forEach(function (y) {
      var o = document.createElement("option");
      o.value = y; o.textContent = y + "（" + j.years[y] + " 条）";
      ys.appendChild(o);
    });
    renderArchive();
  }

  function renderArchive() {
    var slug = $("arc-journal").value, year = $("arc-year").value;
    var container = $("archive-list");
    if (!slug || !year) { container.innerHTML = '<div class="empty">该刊暂无回溯数据</div>'; return; }
    container.innerHTML = '<div class="loading">正在加载题录…</div>';
    var jmap = {}; jmap[slug] = $("arc-journal").selectedOptions[0].textContent;
    loadShard(slug, year).then(function (d) {
      if ($("arc-journal").value !== slug || $("arc-year").value !== year) return;
      if (!d) { container.textContent = "该年度题录加载失败，请刷新重试。"; return; }
      d.forEach(function (w) { w._slug = slug; });
      // Archive has its own journal selector, independent of the latest view.
      renderGrouped(d.filter(function (w) { return !S.unreadOnly || !isRead(w.doi); }), container, jmap);
    });
  }

  /* ---------- favorites ---------- */

  function saveFavsToRepo() {
    return ghGetFile("user/favorites.json").then(function (f) {
      return ghPutRaw("user/favorites.json", JSON.stringify(S.favs, null, 2),
        f && f.sha, "fav: update");
    });
  }

  function addFav(doi, cat) {
    var w = S.workIndex[doi];
    if (!w) { toast("找不到该条目数据"); return; }
    if (S.favs.categories.indexOf(cat) < 0) S.favs.categories.push(cat);
    var existing = S.favs.items.filter(function (x) { return x.doi === doi; })[0];
    if (existing) existing.cat = cat;
    else S.favs.items.unshift({
      doi: doi, t: w.t, a: w.a, d: w.d, j: w._j || "",
      oa: w.oa || "closed", url: w.url || "", k: w.k || [], abs: w.abs || "",
      cat: cat, ts: nowStr()
    });
    toast("保存中…", true);
    saveFavsToRepo().then(function () {
      toast("已收藏到「" + cat + "」");
      refreshFavUi();
    }).catch(function (e) { toast("保存失败：" + e.message); });
  }

  function removeFav(doi) {
    S.favs.items = S.favs.items.filter(function (x) { return x.doi !== doi; });
    toast("保存中…", true);
    saveFavsToRepo().then(function () {
      toast("已取消收藏");
      refreshFavUi();
    }).catch(function (e) { toast("保存失败：" + e.message); });
  }

  function refreshFavUi() {
    document.querySelectorAll(".fav-btn").forEach(function (b) {
      var f = isFaved(b.dataset.doi);
      b.textContent = f ? "★" : "☆";
      b.classList.toggle("faved", f);
    });
    if (S.route === "favs") renderFavs();
  }

  function openFavPicker(btn) {
    if (!requireToken()) return;
    var pk = $("fav-picker");
    var doi = btn.dataset.doi;
    if (isFaved(doi)) { removeFav(doi); return; }
    pk.dataset.doi = doi;
    var html = '<div class="fp-title">收藏到分类…</div>';
    S.favs.categories.forEach(function (c) {
      html += '<button class="fp-cat" data-cat="' + esc(c) + '">' + esc(c) + "</button>";
    });
    html += '<div class="fp-new"><input id="fp-input" placeholder="新分类名"><button id="fp-add">添加</button></div>';
    pk.innerHTML = html;
    var r = btn.getBoundingClientRect();
    pk.style.left = Math.max(8, r.left + window.scrollX - 40) + "px";
    pk.style.top = (r.bottom + window.scrollY + 6) + "px";
    pk.hidden = false;
    var inp = $("fp-input");
    if (inp) inp.focus();
  }

  /* ---------- favorites view ---------- */

  function renderFavChips() {
    var box = $("fav-chips");
    box.innerHTML = "";
    var counts = {};
    S.favs.items.forEach(function (x) { counts[x.cat] = (counts[x.cat] || 0) + 1; });
    var all = document.createElement("button");
    all.className = "chip" + (!S.favCat ? " on" : "");
    all.textContent = "全部（" + S.favs.items.length + "）";
    all.onclick = function () { S.favCat = null; renderFavs(); };
    box.appendChild(all);
    S.favs.categories.forEach(function (c) {
      if (!counts[c]) return;
      var b = document.createElement("button");
      b.className = "chip" + (S.favCat === c ? " on" : "");
      b.textContent = c + "（" + counts[c] + "）";
      b.onclick = function () { S.favCat = c; renderFavs(); };
      box.appendChild(b);
    });
  }

  function renderFavs() {
    var box = $("fav-list");
    if (S.personal !== "ready") {
      $("fav-chips").textContent = "";
      box.textContent = personalMessage();
      return;
    }
    renderFavChips();
    var items = S.favs.items.filter(function (x) { return !S.favCat || x.cat === S.favCat; });
    if (!items.length) {
      box.innerHTML = '<div class="empty">还没有收藏。浏览条目时点右侧的 ☆ 即可收藏。</div>';
      return;
    }
    var html = "", lastCat = "";
    items.forEach(function (x) {
      if (!S.favCat && x.cat !== lastCat) {
        lastCat = x.cat;
        html += '<div class="date-head">' + esc(x.cat) + "</div>";
      }
      var cached = S.workIndex[x.doi];
      var favWork = { doi: x.doi, t: x.t, a: x.a, d: x.d, oa: x.oa, url: x.url, k: x.k,
        abs: x.abs || (cached && cached.abs) || "", _j: x.j };
      S.workIndex[x.doi] = favWork;
      html += entryHtml(favWork, x.j);
    });
    box.innerHTML = html;
    fillMissingFavAbs(items);
  }

  /* old favorites stored no abstract; backfill from OpenAlex by DOI, then persist */
  function reconstructAbs(inv) {
    if (!inv) return "";
    var pos = {}, max = -1;
    Object.keys(inv).forEach(function (w) {
      inv[w].forEach(function (p) { pos[p] = w; if (p > max) max = p; });
    });
    var arr = [];
    for (var k = 0; k <= max; k++) arr.push(pos[k] || "");
    var text = arr.join(" ").replace(/\s+/g, " ").trim();
    var labels = ["Abstract ", "ABSTRACT ", "Abstract. ", "Abstract: "];
    for (var i = 0; i < labels.length; i++) {
      if (text.indexOf(labels[i]) === 0) { text = text.slice(labels[i].length).trim(); break; }
    }
    return text;
  }

  var favAbsBusy = false;
  function fillMissingFavAbs(items) {
    if (favAbsBusy) return;
    var missing = items.filter(function (x) { return !x.abs && x.doi; });
    if (!missing.length) return;
    favAbsBusy = true;
    var changed = false, i = 0;
    function finish() {
      favAbsBusy = false;
      if (!changed) return;
      renderFavs();
      if (localStorage.getItem("gh_token")) {
        saveFavsToRepo().catch(function () { /* keep display-only copy */ });
      }
    }
    function next() {
      if (i >= missing.length) { finish(); return; }
      var x = missing[i++];
      fetch("https://api.openalex.org/works/doi:" + encodeURIComponent(x.doi) +
            "?select=abstract_inverted_index&mailto=wakin-leo%40users.noreply.github.com")
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          var abs = d && reconstructAbs(d.abstract_inverted_index);
          if (abs) { x.abs = abs; changed = true; }
        })
        .catch(function () { /* skip this one */ })
        .then(function () { setTimeout(next, 150); });
    }
    next();
  }

  /* ---------- APA citation ---------- */

  function apaAuthors(names) {
    var inv = (names || []).map(function (n) {
      var parts = String(n).trim().split(/\s+/);
      if (parts.length < 2) return n;
      var last = parts.pop();
      var initials = parts.map(function (p) { return p.charAt(0) ? p.charAt(0).toUpperCase() + "." : ""; })
        .filter(function (x) { return x; }).join(" ");
      return initials ? last + ", " + initials : last;
    });
    if (!inv.length) return "";
    if (inv.length === 1) return inv[0];
    if (inv.length === 2) return inv[0] + " & " + inv[1];
    if (inv.length <= 20) return inv.slice(0, -1).join(", ") + ", & " + inv[inv.length - 1];
    return inv.slice(0, 19).join(", ") + ", ... " + inv[inv.length - 1];
  }

  // markdown=true wraps the journal name in *...* for the notes file
  function apaCite(w, markdown) {
    var year = (w.d || "").slice(0, 4);
    var j = markdown ? "*" + (w.j || w._j || "") + "*" : (w.j || w._j || "");
    return apaAuthors(w.a) + " (" + year + "). " + w.t + ". " + j +
      ". https://doi.org/" + w.doi;
  }

  function copyCitation(doi) {
    var w = S.workIndex[doi];
    if (!w) { toast("找不到该条目数据"); return; }
    var text = apaCite(w, false);
    function done() { toast("已复制 APA 引文"); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else {
      fallbackCopy(text); done();
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  /* ---------- read status (stored in repo) ---------- */

  var readSaveTimer = null;

  function updateReadButton(entry, on) {
    entry.classList.toggle("is-read", on);
    var b = entry.querySelector(".read-toggle");
    if (b) {
      b.classList.toggle("on", on);
      b.textContent = on ? "已读" : "标为已读";
      b.title = on ? "取消已读" : "标为已读";
    }
  }

  function setRead(doi, on) {
    if (S.personal === "loading") { toast(personalMessage()); return; }
    var i = S.read.items.indexOf(doi);
    if (on && i < 0) S.read.items.push(doi);
    if (!on && i >= 0) S.read.items.splice(i, 1);
    // update every rendered copy of this entry
    document.querySelectorAll('.entry[data-doi="' + doi + '"]').forEach(function (entry) {
      updateReadButton(entry, on);
    });
    if (readSaveTimer) clearTimeout(readSaveTimer);
    readSaveTimer = setTimeout(saveRead, 2000);
    // "仅看未读" 模式下不立即重渲染：已读条目留在原地（变淡、带已读标），
    // 下次切换筛选/刷新页面时才被隐藏，避免读着读着文章消失。
    if (S.unreadOnly && on) toast("已标为已读，刷新或重新勾选「仅看未读」后隐藏");
  }

  function saveRead() {
    if (S.personal !== "ready" || !localStorage.getItem("gh_token")) {
      toast("已读标记仅本次有效，连接 GitHub 后才能同步");
      return;
    }
    ghGetFile("user/read.json").then(function (f) {
      return ghPutRaw("user/read.json", JSON.stringify(S.read, null, 2),
        f && f.sha, "read: update");
    }).catch(function (e) { toast("已读保存失败：" + e.message); });
  }

  /* ---------- highlights ---------- */

  function citeLine(x) {
    return apaCite(x, true);
  }

  function notesMd() {
    var parts = ["# 摘要笔记", "",
      "> 本文件由 Daily Digest 自动生成与维护：每条划线按「题录信息 → 划线内容」排列。", ""];
    var seen = [], dois = [];
    S.highlights.items.slice().reverse().forEach(function (h) {
      if (seen.indexOf(h.doi) < 0) { seen.push(h.doi); dois.push(h.doi); }
    });
    dois.forEach(function (doi) {
      var hs = S.highlights.items.filter(function (h) { return h.doi === doi; });
      parts.push("---", "", "## " + citeLine(hs[0]), "");
      hs.forEach(function (h) {
        parts.push("> " + h.text.replace(/\s+/g, " ").trim(), "");
        parts.push("<sub>划线于 " + h.ts + "</sub>", "");
      });
    });
    return parts.join("\n");
  }

  function saveHighlight(doi, text) {
    if (!requireToken()) return;
    var w = S.workIndex[doi];
    if (!w) { toast("找不到该条目数据"); return; }
    text = text.replace(/\s+/g, " ").trim();
    if (!text) return;
    toast("保存中…", true);
    ghGetFile("user/highlights.json").then(function (f) {
      var hl = f ? decodeFile(f) : { items: [] };
      hl.items.push({ doi: doi, t: w.t, a: w.a, d: w.d, j: w._j || "", text: text, ts: nowStr() });
      S.highlights = hl;
      return ghGetFile("notes/摘要笔记.md").then(function (f2) {
        return ghPutRaw("user/highlights.json", JSON.stringify(hl, null, 2), f && f.sha, "note: add highlight")
          .then(function () {
            return ghPutRaw("notes/摘要笔记.md", notesMd(), f2 && f2.sha, "note: sync 摘要笔记");
          });
      });
    }).then(function () {
      toast("已存入摘要笔记");
      if (S.route === "notes") renderNotes();
    }).catch(function (e) { toast("保存失败：" + e.message); });
  }

  function renderNotes() {
    var box = $("notes-list");
    if (S.personal !== "ready") {
      box.textContent = personalMessage();
      return;
    }
    if (!S.highlights.items.length) {
      box.innerHTML = '<div class="empty">还没有划线笔记。在条目摘要里选中一段文字，点「保存划线」即可。</div>';
      return;
    }
    var seen = [], dois = [];
    S.highlights.items.slice().reverse().forEach(function (h) {
      if (seen.indexOf(h.doi) < 0) { seen.push(h.doi); dois.push(h.doi); }
    });
    var html = "";
    dois.forEach(function (doi) {
      var hs = S.highlights.items.filter(function (h) { return h.doi === doi; });
      var x = hs[0];
      html += '<div class="note-work"><div class="note-cite">' +
        esc(apaAuthors(x.a)) + " (" + esc((x.d || "").slice(0, 4)) + '). <a href="https://doi.org/' + esc(x.doi) +
        '" target="_blank" rel="noopener">' + esc(x.t) + "</a>. <i>" + esc(x.j) + "</i>.</div>";
      hs.forEach(function (h) {
        var idx = S.highlights.items.indexOf(h);
        html += '<div class="note-quote">' + esc(h.text) +
          '<span class="nq-time">划线于 ' + esc(h.ts) +
          '<button class="nq-del" data-idx="' + idx + '" title="删除这条划线">删除</button>' +
          "</span></div>";
      });
      html += "</div>";
    });
    box.innerHTML = html;
  }

  /* delete one highlight; syncs notes view + user/highlights.json + notes/摘要笔记.md */
  function deleteHighlight(idx) {
    if (!requireToken()) return;
    var h = S.highlights.items[idx];
    if (!h) return;
    if (!confirm("删除这条划线笔记？\n\n" + h.text.slice(0, 80) + (h.text.length > 80 ? "…" : ""))) return;
    S.highlights.items.splice(idx, 1);
    toast("保存中…", true);
    ghGetFile("user/highlights.json").then(function (f) {
      return ghPutRaw("user/highlights.json", JSON.stringify(S.highlights, null, 2),
        f && f.sha, "note: delete highlight");
    }).then(function () {
      return ghGetFile("notes/摘要笔记.md").then(function (f2) {
        return ghPutRaw("notes/摘要笔记.md", notesMd(), f2 && f2.sha, "note: sync 摘要笔记");
      });
    }).then(function () {
      toast("已删除");
      if (S.route === "notes") renderNotes();
    }).catch(function (e) {
      toast("删除失败：" + e.message);
      renderNotes();
    });
  }

  /* ---------- admin ---------- */

  function renderAdminTable() {
    var tb = $("journal-table").querySelector("tbody");
    tb.innerHTML = "";
    $("journal-count").textContent = "（" + S.adminList.length + " 种）";
    S.adminList.forEach(function (j, i) {
      var tr = document.createElement("tr");
      tr.innerHTML = "<td>" + esc(j.name) + '</td><td class="muted">' + esc(j.publisher || "") +
        '</td><td class="muted">' + esc(j.issns.join(" / ")) + "</td>";
      var td = document.createElement("td");
      var btn = document.createElement("button");
      btn.className = "danger"; btn.textContent = "删除";
      btn.onclick = function () {
        if (confirm("从清单删除《" + j.name + "》？已抓取的数据会保留在仓库里，仅停止更新。")) {
          S.adminList.splice(i, 1); renderAdminTable();
        }
      };
      td.appendChild(btn); tr.appendChild(td); tb.appendChild(tr);
    });
  }

  function initAdmin() {
    S.adminList = JSON.parse(JSON.stringify(S.manifest.journals.map(function (j) {
      return { slug: j.slug, name: j.name, issns: j.issns, publisher: j.publisher };
    })));
    renderAdminTable();

    var tok = $("gh-token");
    tok.value = localStorage.getItem("gh_token") || "";
    $("save-token").onclick = function () {
      localStorage.setItem("gh_token", tok.value.trim());
      location.reload();
    };

    $("ai-connect").onclick = function () { connectAI(true); };
    $("ai-auto").checked = localStorage.getItem("digest_auto_titles") !== "off";
    $("ai-auto").onchange = function () {
      localStorage.setItem("digest_auto_titles", this.checked ? "on" : "off");
    };
    if (S.aiReady) connectAI(false);

    $("add-search").onclick = function () {
      var q = $("add-query").value.trim();
      if (!q) return;
      var box = $("add-results");
      box.innerHTML = '<div class="muted">查询中…</div>';
      fetch("https://api.openalex.org/sources?search=" + encodeURIComponent(q) +
            "&per-page=8&filter=type:journal&mailto=" + encodeURIComponent("wakin-leo@users.noreply.github.com"))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          box.innerHTML = "";
          if (!d.results.length) { box.innerHTML = '<div class="muted">没有匹配结果</div>'; return; }
          d.results.forEach(function (src) {
            var row = document.createElement("div");
            row.className = "add-result";
            var issns = [];
            if (src.issn_l) issns.push(src.issn_l);
            (src.issn || []).forEach(function (x) { if (issns.indexOf(x) < 0) issns.push(x); });
            row.innerHTML = "<div><div>" + esc(src.display_name) + '</div><div class="sub">' +
              esc(src.host_organization_name || "") + " · ISSN " + esc(issns.join(" / ")) +
              " · 收录 " + (src.works_count || 0) + " 篇</div></div>";
            var btn = document.createElement("button");
            btn.textContent = "添加";
            btn.onclick = function () {
              var slug = src.id.split("/").pop().toLowerCase();
              if (S.adminList.some(function (x) { return x.slug === slug; })) { alert("已在清单中"); return; }
              S.adminList.push({
                slug: slug, name: src.display_name, issns: issns,
                publisher: src.host_organization_name || ""
              });
              renderAdminTable();
              btn.disabled = true; btn.textContent = "已添加";
            };
            row.appendChild(btn);
            box.appendChild(row);
          });
        });
    };

    $("commit-journals").onclick = function () {
      var st = $("commit-status");
      if (!requireToken()) { st.textContent = personalMessage(); return; }
      st.textContent = "写入中…";
      ghGetFile("journals.json").then(function (f) {
        return ghPutRaw("journals.json", JSON.stringify({ journals: S.adminList }, null, 2),
          f && f.sha, "journals: update watchlist");
      }).then(function () {
        st.textContent = "已保存。后台任务会在下一次运行时生效；新增期刊先收录近期文章，再分批补录往期。";
      }).catch(function (e) {
        st.textContent = "保存失败：" + e.message + "（检查令牌权限）";
      });
    };
  }

  /* ---------- translation ---------- */

  // The browser never receives the OpenAI credential. Only the local owner
  // bridge can perform inference. Legacy provider settings stay untouched.
  var AI_MODEL = "text-embedding-3-large";
  var AI_HOST = "http://127.0.0.1:18736/";
  var AI_OFFLINE = "请在「期刊管理」中连接本机 OpenAI 服务";
  var AI_LIMIT = "已达到本机今日费用保护上限，翻译和语义检索暂停";
  var AI_QUOTA = "OpenAI 可用额度不足，请检查项目账单";

  function aiStatus(message) {
    $("ai-status").textContent = message;
  }

  function aiCall(route, payload) {
    return fetch(AI_HOST + route, {
      method: "POST", mode: "cors", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", targetAddressSpace: "loopback",
      headers: { "Content-Type": "application/json", "X-Digest": "3701-lecy-forever" },
      body: JSON.stringify(payload)
    }).catch(function () { throw new Error(AI_OFFLINE); }).then(function (r) {
      if (r.ok) return r.json();
      var msg = {401: "OpenAI 身份验证失败", 402: AI_QUOTA, 409: AI_LIMIT,
        429: "OpenAI 请求较多，请稍后重试", 422: "译文不完整，请缩短原文后重试"}[r.status];
      throw new Error(msg || "HTTP " + r.status);
    }).catch(function (e) {
      if (e.message === AI_OFFLINE || e.message === AI_LIMIT || e.message === AI_QUOTA ||
          e.message === "OpenAI 身份验证失败") {
        S.aiReady = false;
        aiStatus(e.message);
        if (route !== "status") toast(e.message);
      }
      throw e;
    });
  }

  function connectAI(manual) {
    if (window.__DIGEST_PREVIEW__) {
      aiStatus("隔离预览已禁用外部模型。");
      return Promise.resolve(false);
    }
    if (S.connecting) return S.connecting;
    aiStatus("正在连接本机服务…");
    S.connecting = aiCall("status", {}).then(function (d) {
      if (d.model !== AI_MODEL || d.dim !== 1024 || d.chat !== "gpt-4.1-mini") {
        throw new Error("本机模型配置与网站不一致，请更新本机服务。");
      }
      S.aiReady = true;
      localStorage.setItem("digest_local_ai", "on");
      var spent = Number(d.today_usd) || 0;
      aiStatus("已连接 · 今日交互费用估算 $" + spent.toFixed(4) +
        " / $" + Number(d.daily_limit).toFixed(2) + (spent >= d.daily_limit * 0.8 ? " · 接近本机上限" : ""));
      if (manual) toast("已连接本机 OpenAI 服务");
      if (S.route === "latest" || S.route === "archive") translateTitles($(S.route + "-list"));
      return true;
    }).catch(function (e) {
      S.aiReady = false;
      aiStatus(e.message === AI_OFFLINE ? "未连接。请确认本机服务已启动，并允许本站访问本机网络。" : e.message);
      if (manual) toast($("ai-status").textContent);
      return false;
    }).then(function (ok) { S.connecting = null; return ok; });
    return S.connecting;
  }

  function trChat(prompt) {
    return aiCall("translate", { text: prompt }).then(function (d) {
      if (!d.text || !d.text.trim()) throw new Error("返回内容为空");
      return d.text.trim();
    });
  }

  /* ----- title auto-translation (batched, cached in this browser) ----- */

  var TITLE_ZH_KEY = "title_zh_openai_v1";
  try { S.titleZh = JSON.parse(localStorage.getItem(TITLE_ZH_KEY) || "{}"); }
  catch (e) { S.titleZh = {}; }
  var titleInflight = {};
  var titleObservers = new Map();

  function persistTitleZh() {
    try { localStorage.setItem(TITLE_ZH_KEY, JSON.stringify(S.titleZh)); } catch (e) { /* quota */ }
  }

  function fillTitleZh(entry, text) {
    var el = entry.querySelector(".title-zh");
    if (el) { el.textContent = text; el.hidden = false; }
  }

  function translateTitles(container) {
    titleObservers.forEach(function (observer, owner) {
      if (owner === container || !owner.isConnected) {
        observer.disconnect();
        titleObservers.delete(owner);
      }
    });
    var sec = container.closest("section");
    if (sec && sec.hidden) return;   // only translate what is on screen
    var entries = container.querySelectorAll(".entry");
    entries.forEach(function (entry) {
      var zh = S.titleZh[entry.dataset.doi];
      if (zh) fillTitleZh(entry, zh);
    });
    if (!S.aiReady || localStorage.getItem("digest_auto_titles") === "off") return;
    // Large feeds can now contain thousands of titles. Translate near the reader.
    if (entries.length > 50 && typeof IntersectionObserver !== "undefined") {
      var observer = new IntersectionObserver(function (changes) {
        var visible = [];
        changes.forEach(function (change) {
          if (!change.isIntersecting || !change.target.isConnected) return;
          observer.unobserve(change.target);
          visible.push(change.target);
        });
        if (visible.length && !(sec && sec.hidden)) translateBatch(visible);
      }, { rootMargin: "800px 0px" });
      titleObservers.set(container, observer);
      entries.forEach(function (entry) {
        if (!S.titleZh[entry.dataset.doi]) observer.observe(entry);
      });
      return;
    }
    translateBatch(entries);
  }

  function translateBatch(entries) {
    var pending = [];
    entries.forEach(function (entry) {
      var doi = entry.dataset.doi;
      var w = S.workIndex[doi];
      if (!w || !w.t || S.titleZh[doi] || titleInflight[doi]) return;
      titleInflight[doi] = true;
      pending.push({ doi: doi, t: w.t });
    });
    var i = 0;
    function finishBatch(batch) {
      batch.forEach(function (b) { delete titleInflight[b.doi]; });
    }
    function nextBatch() {
      if (!S.aiReady || localStorage.getItem("digest_auto_titles") === "off") {
        finishBatch(pending.slice(i));
        return;
      }
      if (i >= pending.length) return;
      var batch = pending.slice(i, i + 10); i += 10;
      var prompt = "把下列英文学术论文标题逐条翻译成简体中文，保持学术语气，专业术语准确。" +
        "每条译文中最多挑选 3 个专业术语，以「中文（English）」的形式括注英文原词。括注必须紧跟在对应中文术语之后，绝不要集中到句末。" +
        "示例：输入 The career advancement of street-level bureaucrats in China，正确：中国街头官僚（street-level bureaucrats）的职业晋升；错误：中国街头官僚的职业晋升（street-level bureaucrats）——括注被挪到句末，禁止这样输出。" +
        "若译文直接保留了英文原词（如 EFL），则无需再括注；括号内只放英文原词或原形词组，不要加逗号、分号等标点，每条绝不超过 3 处括注，宁可少注也不要超过。" +
        "输出格式：每行一条译文，以原序号加英文句点开头（如 1. 译文），序号与输入一一对应，" +
        "不要输出任何解释或其他内容。\n\n" +
        batch.map(function (b, k) { return (k + 1) + ". " + b.t; }).join("\n");
      trChat(prompt).then(function (text) {
        var lines = text.split("\n");
        batch.forEach(function (b, k) {
          var zh = null;
          for (var li = 0; li < lines.length; li++) {
            var m = lines[li].match(/^\s*(\d+)\s*[.、)）:：]\s*(.+)$/);
            if (m && parseInt(m[1], 10) === k + 1) { zh = m[2].trim(); break; }
          }
          if (!zh && lines.length === batch.length) {
            zh = lines[k].replace(/^\s*\d+\s*[.、)）:：]\s*/, "").trim();
          }
          if (zh) {
            S.titleZh[b.doi] = zh;
            document.querySelectorAll('.entry[data-doi="' + CSS.escape(b.doi) + '"]').forEach(function (entry) {
              fillTitleZh(entry, zh);
            });
          }
        });
        persistTitleZh();
        finishBatch(batch);
      }).catch(function () {
        finishBatch(batch);   // allow retry on next render
      }).then(function () {
        setTimeout(nextBatch, 250);
      });
    }
    nextBatch();
  }

  /* ----- abstract: sentence-by-sentence EN/ZH with term annotations ----- */

  function parseInterleaved(text) {
    var pairs = [], en = null;
    text.split("\n").forEach(function (line) {
      var mEn = line.match(/^\s*EN\s*[:：]\s*(.+)$/i);
      var mZh = line.match(/^\s*ZH\s*[:：]\s*(.+)$/i);
      if (mEn) { en = mEn[1].trim().replace(/^(abstract)\s*[:：]\s*/i, ""); }
      else if (mZh && en) {
        pairs.push({ en: en, zh: mZh[1].trim().replace(/^摘要\s*[:：]\s*/, "") });
        en = null;
      }
    });
    return pairs;
  }

  function translateEntry(btn) {
    var entry = btn.closest(".entry");
    var box = entry.querySelector(".abs-zh");
    var w = S.workIndex[entry.dataset.doi];
    if (!w) return;
    if (w._zh) {
      box.hidden = !box.hidden;
      btn.textContent = box.hidden ? "翻译摘要" : "收起译文";
      if (!box.hidden && !isRead(entry.dataset.doi)) setRead(entry.dataset.doi, true);
      return;
    }
    if (!S.aiReady) {
      btn.textContent = AI_OFFLINE;
      setTimeout(function () { btn.textContent = "翻译摘要"; }, 2500);
      return;
    }
    btn.disabled = true;
    btn.textContent = "翻译中…";
    var prompt = "把下面的英文论文摘要逐句翻译。要求：\n" +
      "1. 按原文句子顺序，先输出英文原句（保持原文不变），再输出它的中文翻译；\n" +
      "2. 输出格式严格为每句两行：第一行以「EN: 」开头，第二行以「ZH: 」开头；\n" +
      "3. 中文保持学术语气、术语准确；每句中文里最多挑选 2 个专业术语，在译文中以「中文（English）」的形式括注英文原词——括注必须紧跟在对应中文术语之后，不要放到句末；示例：「街头官僚（street-level bureaucrats）拥有自由裁量权」是正确的，「街头官僚拥有自由裁量权（street-level bureaucrats）」是错误的；若译文直接保留了英文原词（如 EFL），则无需再括注；每句绝不超过 2 个括注，宁可不注也不要超过，不要额外列术语表；\n" +
      "4. 不要翻译标题，不要在译文中重复「Abstract/摘要」字样，不要输出任何解释或其他内容。\n\n" +
      (w.abs || "");
    return trChat(prompt).then(function (text) {
      var pairs = parseInterleaved(text);
      if (pairs.length) {
        w._zh = pairs.map(function (pr) {
          return '<div class="iz-en">' + esc(pr.en) + '</div><div class="iz-zh">' + esc(pr.zh) + "</div>";
        }).join("");
        box.innerHTML = w._zh;
      } else {
        w._zh = esc(text);
        box.textContent = text;
      }
      box.hidden = false;
      btn.textContent = "收起译文";
      if (!isRead(entry.dataset.doi)) setRead(entry.dataset.doi, true);
    }).catch(function (e) {
      btn.textContent = "翻译失败：" + e.message;
      setTimeout(function () { btn.textContent = "翻译摘要"; }, 3000);
    }).then(function () {
      btn.disabled = false;
    });
  }

  /* ---------- keyword search (button-triggered; full corpus in scope) ---------- */

  var SEARCH_CAP = 300;

  // Each worker waits for its current shard before taking another one.
  function loadSearchPairs(pairs, visit, onProgress) {
    var next = 0, done = 0;
    function worker() {
      if (next >= pairs.length) return Promise.resolve();
      var pair = pairs[next++];
      return Promise.resolve().then(function () { return visit(pair); }).then(function () {
        done++;
        if (onProgress) onProgress(done, pairs.length);
        return worker();
      });
    }
    var workers = [];
    for (var i = 0; i < Math.min(6, pairs.length); i++) workers.push(worker());
    return Promise.all(workers);
  }

  function runKeywordSearch() {
    var q = S.query;
    if (!q) { toast("先在搜索框输入查询词"); return; }
    var pairs = semScopePairs();   // 期刊筛选 + 时间段，与语义搜索同口径
    if (!pairs.length) { toast("当前筛选范围内没有数据"); return; }
    var btn = $("kw-btn");
    btn.disabled = true;
    var hits = [], scanned = 0, unavailable = 0;
    function finish() {
      hits.sort(function (a, b) { return a.d < b.d ? 1 : -1; });
      var jmap = {};
      S.manifest.journals.forEach(function (j) { jmap[j.slug] = j.name; });
      var shown = hits.slice(0, SEARCH_CAP);
      var html = '<div class="sem-banner">搜索：「' + esc(q) + '」 · 命中 ' + hits.length +
        ' 条' + (hits.length > SEARCH_CAP ? "，按日期显示前 " + SEARCH_CAP + " 条" : "") +
        ' <button id="sem-exit">退出搜索</button></div>';
      shown.forEach(function (w) {
        w._j = jmap[w._slug] || "";
        w._showDate = true;
        S.workIndex[w.doi] = w;
        html += entryHtml(w, w._j);
      });
      $("latest-list").innerHTML = html;
      S.mode = "search";
      $("stats").textContent = "搜索模式 · 扫描 " + scanned + " 条" +
        (unavailable ? " · 有 " + unavailable + " 份题录加载失败，请重新搜索" : " · 退出后返回浏览");
      translateTitles($("latest-list"));
      $("sem-exit").onclick = function () { renderLatest(); };
      btn.disabled = false;
      toast(unavailable ? "搜索结果可能不完整" : "搜索完成");
    }
    return loadSearchPairs(pairs, function (p) {
      return loadShard(p[0], p[1]).then(function (d) {
        if (!d) { unavailable++; return; }
        d.forEach(function (w) {
          w._slug = p[0];
          scanned++;
          if (passesFilters(w)) hits.push(w);
        });
      });
    }, function (done, total) {
      if (done % 10 === 0) toast("加载数据分片 " + done + "/" + total + "…", true);
    }).then(finish).catch(function (e) {
      btn.disabled = false;
      toast("搜索失败：" + e.message);
    });
  }

  /* ---------- semantic search ---------- */

  function b64ToI8(b64) {
    var s = atob(b64), a = new Int8Array(s.length);
    for (var i = 0; i < s.length; i++) a[i] = (s.charCodeAt(i) << 24) >> 24;
    return a;
  }

  function semScopePairs() {
    // [(slug, year)] honouring the journal filter and the year-range selector
    var cur = new Date().getFullYear();
    var lo = 0, hi = 9999;
    if (S.yearRange) { var p = S.yearRange.split(":"); lo = +p[0]; hi = +p[1]; }
    var pairs = [];
    S.manifest.journals.forEach(function (j) {
      if (S.activeJournals && !S.activeJournals.has(j.slug)) return;
      Object.keys(j.years || {}).forEach(function (y) {
        var age = cur - (+y);
        if (age >= lo && age <= hi) pairs.push([j.slug, y]);
      });
    });
    return pairs;
  }

  function runSemantic() {
    var q = S.query;
    if (!q) { toast("先在搜索框输入查询词"); return; }
    if (!S.aiReady) {
      toast(AI_OFFLINE);
      return;
    }
    if (S.manifest.embedding_model !== AI_MODEL || S.manifest.embedding_dim !== 1024) {
      toast("语义索引正在更新，请刷新重试");
      return;
    }
    var btn = $("sem-btn");
    btn.disabled = true;
    var pairs = semScopePairs();
    if (!pairs.length) { toast("当前筛选范围内没有数据"); btn.disabled = false; return; }
    toast("正在理解查询语义…", true);
    var scope = pairs.map(function (p) {
      return [p[0], p[1], (S.jBySlug[p[0]].vectors || {})[p[1]] || ""];
    });
    return aiCall("embeddings", { text: q, scope: scope }).then(function (res) {
      if (res.model !== AI_MODEL || res.dim !== 1024 || !Array.isArray(res.hits) ||
          !Array.isArray(res.missing)) throw new Error("检索模型与索引不一致");
      var qv = res.embedding, dim = res.dim, scanned = res.scanned, top = [], unavailable = 0;
      var THRESH = 0.30, KEEP = 50;
      res.hits.forEach(function (hit) {
        var p = pairs[hit[0]];
        if (p && hit[2] >= THRESH && (!S.unreadOnly || !isRead(hit[1]))) {
          top.push({ doi: hit[1], slug: p[0], year: p[1], score: hit[2] });
        }
      });
      // Scan only shards that were added or changed since the local snapshot.
      pairs = res.missing.map(function (i) { return pairs[i]; });
      if (pairs.length && (!qv || qv.length !== dim)) throw new Error("查询向量无效");
      function consider(slug, year, shard) {
        if (shard.model !== AI_MODEL || shard.dim !== dim) throw new Error("索引模型不一致");
        var items = shard.items || {};
        for (var doi in items) {
          var v = b64ToI8(items[doi]);
          if (v.length !== dim) continue;
          var dot = 0, nv = 0;
          for (var i = 0; i < dim; i++) { dot += qv[i] * v[i]; nv += v[i] * v[i]; }
          // qv is unit-norm; v = 127 * unit vector  =>  cosine = dot / |v|
          var score = dot / (Math.sqrt(nv) || 1);
          scanned++;
          if (score >= THRESH && (!S.unreadOnly || !isRead(doi))) {
            top.push({ doi: doi, slug: slug, year: year, score: score });
          }
        }
      }
      function finish() {
        top = top.filter(function (r) { return !S.unreadOnly || !isRead(r.doi); });
        top.sort(function (a, b) { return b.score - a.score; });
        top = top.slice(0, KEEP);
        var shardsNeeded = {};
        top.forEach(function (r) { shardsNeeded[r.slug + "/" + r.year] = true; });
        return loadSearchPairs(Object.keys(shardsNeeded), function (k) {
          var p = k.split("/");
          return loadShard(p[0], p[1]).then(function (d) { if (!d) unavailable++; });
        }).then(function () {
          var jmap = {};
          S.manifest.journals.forEach(function (j) { jmap[j.slug] = j.name; });
          var entries = "", shown = 0;
          top.forEach(function (r) {
            var shard = S.shardCache[r.slug + "/" + r.year] || [];
            var w = shard.filter(function (x) { return x.doi === r.doi; })[0];
            if (!w) return;
            w._slug = r.slug;
            if (!passesFilters(w, true)) return;
            w._j = jmap[r.slug] || "";
            w._score = r.score;
            w._showDate = true;
            S.workIndex[w.doi] = w;
            entries += entryHtml(w, w._j);
            shown++;
          });
          var html = '<div class="sem-banner">语义搜索：「' + esc(q) + '」 · 已扫描 ' +
            scanned + ' 条标题 · 按相关度取前 ' + shown +
            ' 条 <button id="sem-exit">退出语义搜索</button></div>' + entries;
          $("latest-list").innerHTML = html;
          S.semActive = true;
          $("stats").textContent = unavailable
            ? "有 " + unavailable + " 份索引或题录未加载，结果可能不完整，请稍后重试"
            : "语义搜索模式 · 退出后返回普通列表";
          translateTitles($("latest-list"));
          $("sem-exit").onclick = function () { renderLatest(); };
          btn.disabled = false;
          toast(unavailable ? "搜索结果可能不完整" : "语义搜索完成");
        });
      }
      return loadSearchPairs(pairs, function (p) {
        return fetchJson("data/emb/" + p[0] + "/" + p[1] + ".json")
          .then(function (shard) { consider(p[0], p[1], shard); })
          .catch(function () { unavailable++; });
      }, function (done, total) {
        if (done % 10 === 0) toast("加载向量分片 " + done + "/" + total + "…", true);
      }).then(finish);
    }).catch(function (e) {
      btn.disabled = false;
      toast("语义搜索失败：" + e.message);
    });
  }

  /* ---------- global event delegation ---------- */

  document.addEventListener("click", function (e) {
    var t = e.target;

    // translate
    if (t.classList && t.classList.contains("tr-btn")) {
      translateEntry(t);
      return;
    }

    // copy APA citation
    if (t.classList && t.classList.contains("cite-btn")) {
      copyCitation(t.dataset.doi);
      return;
    }

    // read toggle
    if (t.classList && t.classList.contains("read-toggle")) {
      setRead(t.dataset.doi, !isRead(t.dataset.doi));
      return;
    }

    // delete a highlight note
    if (t.classList && t.classList.contains("nq-del")) {
      deleteHighlight(parseInt(t.dataset.idx, 10));
      return;
    }

    // clicking DOI / PDF link auto-marks as read (navigation proceeds normally)
    var link = t.closest && t.closest(".doi-line a");
    if (link) {
      var entryEl = t.closest(".entry");
      if (entryEl && entryEl.dataset.doi && !isRead(entryEl.dataset.doi)) {
        setRead(entryEl.dataset.doi, true);
      }
      return;
    }

    // favorite star
    if (t.classList && t.classList.contains("fav-btn")) {
      openFavPicker(t);
      return;
    }

    // picker category chosen
    if (t.classList && t.classList.contains("fp-cat")) {
      var pk = $("fav-picker");
      if (!requireToken()) { pk.hidden = true; return; }
      addFav(pk.dataset.doi, t.dataset.cat);
      pk.hidden = true;
      return;
    }
    if (t.id === "fp-add") {
      var pk2 = $("fav-picker");
      var name = $("fp-input").value.trim();
      if (name) {
        if (!requireToken()) { pk2.hidden = true; return; }
        addFav(pk2.dataset.doi, name);
      }
      pk2.hidden = true;
      return;
    }

    // click elsewhere closes picker
    var pk3 = $("fav-picker");
    if (!pk3.hidden && !(t.closest && t.closest("#fav-picker"))) pk3.hidden = true;
  });

  // highlight selection
  document.addEventListener("mouseup", function () {
    setTimeout(function () {
      var btn = $("hl-btn");
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed || !String(sel).trim()) { btn.hidden = true; return; }
      var node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      var entry = node && node.closest ? node.closest(".entry") : null;
      if (!entry || !entry.dataset.doi) { btn.hidden = true; return; }
      var rect = sel.getRangeAt(0).getBoundingClientRect();
      btn.style.left = Math.max(8, rect.left + window.scrollX) + "px";
      btn.style.top = (rect.bottom + window.scrollY + 6) + "px";
      btn.dataset.doi = entry.dataset.doi;
      btn.hidden = false;
    }, 10);
  });
  $("hl-btn").addEventListener("click", function () {
    var sel = window.getSelection();
    var text = sel ? String(sel) : "";
    var doi = this.dataset.doi;
    this.hidden = true;
    if (sel) sel.removeAllRanges();
    saveHighlight(doi, text);
  });

  /* ---------- routing & boot ---------- */

  function route() {
    var r = (location.hash || "#latest").slice(1);
    if (ROUTES.indexOf(r) < 0) r = "latest";
    S.route = r;
    ROUTES.forEach(function (v) { $("view-" + v).hidden = v !== r; });
    document.querySelectorAll("nav a").forEach(function (a) {
      a.classList.toggle("active", a.dataset.route === r);
    });
    if (r === "latest") renderLatest();
    if (r === "archive") renderArchive();
    if (r === "favs") renderFavs();
    if (r === "notes") renderNotes();
    if (r === "admin" && !S.adminList) initAdmin();
  }

  function boot() {
    fetchJson("data/index.json").then(function (m) {
      S.manifest = m;
      S.jBySlug = {};
      m.journals.forEach(function (j, i) {
        S.jColor[j.slug] = PALETTE[i % PALETTE.length];
        S.jBySlug[j.slug] = j;
      });
      var importing = m.journals.filter(function (j) { return !!j.backfill_until; }).length;
      $("updated-line").textContent = "题录采集于 " + m.updated +
        " · 收录 " + m.journals.length + " 种期刊" +
        (importing ? " · " + importing + " 种期刊正在补录往期" : "") +
        (m.pending_vectors ? " · 全站 " + m.pending_vectors + " 篇待加入语义检索" : "");
      restoreFilter();
      renderChips();
      initArchive();
      S.minYear = 9999;
      m.journals.forEach(function (j) {
        Object.keys(j.years || {}).forEach(function (y) { if (+y < S.minYear) S.minYear = +y; });
      });
      if (S.minYear === 9999) S.minYear = null;
      $("load-more").addEventListener("click", function () {
        S.recentDays += 90;
        renderLatest();
      });
      $("search").addEventListener("input", function () {
        S.query = this.value.trim().toLowerCase();   // 仅记录，不触发搜索
      });
      $("search").addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); runKeywordSearch(); }
      });
      $("kw-btn").addEventListener("click", runKeywordSearch);
      $("search-scope").addEventListener("change", function () {
        S.searchScope = this.value;
        renderLatest(); renderArchive();
      });
      $("search-years").addEventListener("change", function () {
        S.yearRange = this.value;
        renderLatest(); renderArchive();
      });
      $("sem-btn").addEventListener("click", runSemantic);
      $("unread-only").addEventListener("change", function () {
        S.unreadOnly = this.checked;
        renderLatest(); renderArchive();
      });
      loadPersonalData();
      window.addEventListener("hashchange", route);
      route();
      if (localStorage.getItem("digest_local_ai") === "on" || localStorage.getItem("gh_token") ||
          localStorage.getItem("tr_provider")) connectAI(false);
    }).catch(function () {
      $("updated-line").textContent = "题录加载失败，请检查网络后刷新页面。";
    });
  }

  if ("serviceWorker" in navigator && !window.__DIGEST_PREVIEW__ && /^https?:$/.test(location.protocol)) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("./sw.js").catch(function () {});
    });
  }

  boot();
  fetchJson("site-config.json").then(function (cfg) {
    if (cfg && cfg.title) $("site-title").textContent = cfg.title;
  }).catch(function () { /* The default title is already in the HTML. */ });
})();
