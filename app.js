/* Daily Digest — front-end logic. No build step, no dependencies. */
(function () {
  "use strict";

  var RECENT_WINDOW_DAYS = 30;
  var PALETTE = ["#1f3a5f", "#8c2f39", "#2f6f4f", "#7a5c1e", "#5b3a8c",
                 "#a34a1f", "#1e6e7a", "#6d3b5e", "#45526b", "#3f6212"];
  var ROUTES = ["latest", "journal", "archive", "favs", "notes", "admin"];

  /* field taxonomy: slug -> field key */
  var FIELD_ORDER = ["pa", "polisci", "psych", "ling", "crisis", "other"];
  var FIELD_LABEL = { pa: "PA", polisci: "政治学", psych: "心理学", ling: "语言学", crisis: "危机应对",
    other: "其他" };
  var JFIELD = {
    "pub-admin": "pa", "par": "pa", "pmr": "pa", "governance": "pa", "jpart": "pa",
    "ppmg": "pa", "reg-gov": "pa", "policy-sci": "pa", "policy-politics": "pa",
    "ppa": "pa", "policy-studies": "pa", "jpp": "pa", "rpr": "pa", "japp": "pa",
    "roppa": "pa", "giq": "pa", "arpa": "pa", "ipmj": "pa", "jpam": "pa",
    "polcomm": "polisci", "polpsych": "polisci", "bjps": "polisci",
    "apsr": "polisci", "ajps": "polisci", "jop": "polisci",
    "jesp": "psych", "johp": "psych", "aropob": "psych", "chb": "psych",
    "arpsych": "psych", "cognition": "psych", "bjsp": "psych", "jpsp": "psych",
    "bjp": "psych", "jepg": "psych",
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
    activeJournals: null,  // latest view only
    journalSlug: null,    // single journal, independent of the latest filter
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

  var loadingShards = new Map();
  function loadShard(slug, year) {
    var key = slug + "/" + year;
    if (S.shardCache[key]) return Promise.resolve(S.shardCache[key]);
    if (loadingShards.has(key)) return loadingShards.get(key);
    var pending = fetchJson("data/" + key + ".json").then(function (d) {
      S.shardCache[key] = d;
      return d;
    }).catch(function () { return null; }).finally(function () { loadingShards.delete(key); });
    loadingShards.set(key, pending);
    return pending;
  }

  // Only the local service authenticates with GitHub. Never send a token from the page.
  function localRequest(route, payload) {
    return fetch(AI_HOST + route, {
      method: "POST", mode: "cors", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", targetAddressSpace: "loopback", cache: "no-store",
      headers: { "Content-Type": "application/json", "X-Digest": "3701-lecy-forever" },
      body: JSON.stringify(payload)
    });
  }

  function loadPersonalData() {
    if (!S.localSync || S.personal === "ready") return Promise.resolve();
    if (S.loadingSync) return S.loadingSync;
    S.personal = "loading";
    $("sync-status").textContent = "正在同步个人记录…";
    S.loadingSync = localRequest("sync", {}).then(function (r) {
      if (!r.ok) throw new Error();
      return r.json();
    }).then(function (data) {
      if (!["favs", "read", "highlights"].every(function (k) {
        return data[k] && Array.isArray(data[k].items);
      }) || !Array.isArray(data.favs.categories) || !data.journals ||
          !Array.isArray(data.journals.journals) || !data.versions ||
          !["favs","read","highlights","journals","notes"].every(function (k) {
            return !!data.versions[k];
          })) throw new Error();
      S.favs = data.favs;
      S.highlights = data.highlights;
      S.read = data.read;
      S.versions = data.versions;
      S.journalsFile = data.journals;
      S.personal = "ready";
      $("sync-status").textContent = "收藏、笔记和已读记录已同步";
      if (S.adminList) {
        S.adminList = data.journals.journals.slice();
        renderAdminTable();
        $("commit-journals").disabled = false;
        $("add-search").disabled = false;
      }
    }).catch(function () {
      S.personal = "error";
      $("sync-status").textContent = personalMessage();
    }).then(function () {
      S.loadingSync = null;
      if (S.route === "favs" && S.personal !== "ready") renderFavs();
      if (S.route === "notes") renderNotes();
      if (S.personal !== "ready") return;
      refreshFavUi();
      document.querySelectorAll(".entry").forEach(function (entry) {
        updateReadButton(entry, isRead(entry.dataset.doi));
      });
      if (S.unreadOnly && isSearchView(S.route) && S.mode === "browse" && !S.semActive && !activeSearch) renderBrowse();
      if ($("arc-unread").checked && S.route === "archive") renderArchive();
    });
    return S.loadingSync;
  }

  function personalMessage() {
    if (S.personal === "loading") return "正在同步个人记录…";
    if (S.personal === "error") return "个人记录同步失败，请检查本机服务并刷新。";
    return "个人记录仅在连接站主的本机服务后显示。";
  }

  function requireSync() {
    if (S.personal === "ready") return true;
    toast(personalMessage());
    return false;
  }

  // Serialize edits within this tab and bind each save to the revision actually read.
  var pendingSave = Promise.resolve();
  function saveRecords(kind, value, notes) {
    if (S.personal !== "ready") return Promise.reject(new Error(personalMessage()));
    var body = {kind: kind, versions: {}};
    body[kind] = JSON.parse(JSON.stringify(value));
    if (kind === "highlights") body.notes = notes;
    pendingSave = pendingSave.catch(function () {}).then(function () {
      if (S.personal !== "ready") throw new Error(personalMessage());
      body.versions[kind] = S.versions[kind];
      if (kind === "highlights") body.versions.notes = S.versions.notes;
      return localRequest("save", body).then(function (r) {
        if (r.status === 409) throw new Error("记录已有其他更新，未覆盖，请刷新后重试");
        if (!r.ok) throw new Error("同步失败，请检查本机服务");
        return r.json();
      }).then(function (r) {
        Object.keys(body.versions).forEach(function (k) {
          if (!r.versions[k]) throw new Error("未确认保存，请刷新");
          S.versions[k] = r.versions[k];
        });
        $("sync-status").textContent = "已同步";
      });
    }).catch(function (e) {
      S.personal = "error";
      $("sync-status").textContent = "保存未确认，请刷新后核对。";
      throw e;
    });
    return pendingSave;
  }

  /* ---------- entry rendering ---------- */

  function oaLabel(status) { return status === "closed" ? "非 OA" : "OA"; }

  function isFaved(doi) {
    return S.favs.items.some(function (x) { return x.doi === doi; });
  }

  function isRead(doi) {
    return S.read.items.indexOf(doi) >= 0;
  }

  // Convert Chinese for display only. Keep original metadata for citations and sync.
  var toSimplified;
  function simplified(text) {
    if (!text || !/[\u3400-\u9fff]/.test(text)) return text;
    if (typeof OpenCC === "undefined") return text;
    if (!toSimplified) toSimplified = OpenCC.Converter({ from: "tw", to: "cn" });
    return toSimplified(text);
  }

  function chineseOnly(text) {
    return /[\u3400-\u9fff]{3}/.test(text) && !/[a-z]{3,}\s+[a-z]{3,}|[\u3040-\u30ff\uac00-\ud7af]/i.test(text);
  }

  function abstractParts(text) {
    if (!/[\u3400-\u9fff]/.test(text)) return { source: text, zh: "" };
    // Require an explicit heading or a substantial Chinese block after a complete
    // English sentence. A quoted Chinese term in an English sentence is not a split.
    var marker = /(?:^|\s)(?:Chinese\s+Abstract|Abstract\s+in\s+Chinese|中文摘要|摘要)\s*[:：]?\s*(?=[《「“\u3400-\u9fff])/i.exec(text);
    var start = marker ? marker.index + marker[0].length : 0;
    if (!marker) {
      var boundary = /[.!?]\s+(?=[《「“]?[\u3400-\u9fff]{2})/.exec(text);
      if (boundary && (text.slice(boundary.index).match(/[\u3400-\u9fff]/g) || []).length >= 40) {
        start = boundary.index + boundary[0].length;
      } else if (!chineseOnly(text)) {
        return { source: /[\u3040-\u30ff]/.test(text) ? text : simplified(text), zh: "" };
      }
    }
    var source = text.slice(0, marker ? marker.index : start).trim();
    var zh = text.slice(start).trim().replace(/。[.]$/, "。");
    // Keep any additional language version in the source display.
    var extra = /\[(?:Chinese|Mandarin)\]\s*|(?=\(Chinese Translation Credit:)|\s+(?=[¿¡]?[A-ZÀ-Ý][^。\u3400-\u9fff]{120,}$)/i.exec(zh);
    var tail = extra ? zh.slice(extra.index + extra[0].length) : "";
    if (extra) zh = zh.slice(0, extra.index).trim();
    zh = simplified(zh).replace(/([\u3400-\u9fff]),\s*(?=[\u3400-\u9fff])/g, "$1，");
    return { source: source, zh: zh, tail: tail };
  }

  function translationLabel(parts) {
    return parts.zh ? "逐句翻译英文摘要" : "翻译摘要";
  }

  function abstractHtml(text) {
    var parts = abstractParts(text);
    return '<details class="abs"><summary>摘要</summary>' +
      (parts.source ? "<p>" + esc(parts.source) + "</p>" : "") +
      (parts.zh ? '<div class="abs-source-zh" lang="zh-Hans"><strong>原附中文摘要（简体）</strong><p>' +
        esc(parts.zh) + "</p></div>" : "") +
      (parts.tail ? "<p>" + esc(parts.tail) + "</p>" : "") +
      (parts.source ? '<div class="abs-zh" lang="zh-Hans" hidden></div><button class="tr-btn">' +
        translationLabel(parts) + "</button>" : "") + "</details>";
  }

  function entryHtml(w, journalName) {
    var doiUrl = "https://doi.org/" + w.doi;
    var color = S.jColor[w._slug] || "var(--line)";
    var oaCls = w.oa === "closed" ? "oa-badge closed" : "oa-badge";
    var abs = w.abs
      ? abstractHtml(w.abs)
      : (w.oa ? '<div class="kws"><span class="kw">摘要缺失</span></div>' : "");
    var star = isFaved(w.doi) ? "★" : "☆";
    var read = isRead(w.doi);
    return '<div class="entry' + (read ? " is-read" : "") + '" style="--jc:' + color + '" data-doi="' + esc(w.doi) + '">' +
      '<button class="read-toggle' + (read ? " on" : "") + '" data-doi="' + esc(w.doi) +
      '" title="' + (read ? "取消已读" : "标为已读") + '">' + (read ? "已读" : "标为已读") + "</button>" +
      '<div class="entry-title">' + esc(chineseOnly(w.t) ? simplified(w.t) : w.t || '来源未提供标题') + '</div><div class="title-zh" lang="zh-Hans" hidden></div>' +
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
  }

  function includesJournal(slug) {
    if (S.route === "journal") return slug === S.journalSlug;
    return !S.activeJournals || S.activeJournals.has(slug);
  }

  function passesFilters(w, ignoreQuery) {
    if (!includesJournal(w._slug)) return false;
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
      if (hay.indexOf(S.query) < 0 && (!/[\u3400-\u9fff]/.test(S.query) ||
          simplified(hay).indexOf(simplified(S.query)) < 0)) return false;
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
    cancelSearch();
    stopTitles();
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
      if (!includesJournal(j.slug)) return;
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
      translateTitles(container);
      var lm = $("load-more");
      lm.hidden = false;
      var atEarliest = S.minYear != null && +cut.slice(0, 4) <= S.minYear;
      lm.disabled = atEarliest;
      lm.textContent = atEarliest ? "已追溯到有记录的最早年份" : "向前追溯 90 天";
    });
  }

  /* ---------- journal and archive views ---------- */

  function isSearchView(route) { return route === "latest" || route === "journal"; }

  // One toolbar and result list, two independent sets of search preferences.
  var searchForms = {};
  function switchSearchView(from, to) {
    if (isSearchView(from)) {
      searchForms[from] = { text: $("search").value, scope: S.searchScope,
        range: S.yearRange, unread: S.unreadOnly };
    }
    if (!isSearchView(to)) return;
    var form = searchForms[to] || {};
    $("view-" + to).appendChild($("search-panel"));
    $("journal-chips").hidden = to === "journal";
    $("search").placeholder = to === "journal" ? "在本刊搜索，回车查关键词" : "输入检索词，回车搜索";
    $("search").value = form.text || "";
    S.query = $("search").value.trim().toLowerCase();
    S.searchScope = $("search-scope").value = form.scope || "full";
    S.yearRange = form.range || "";
    S.unreadOnly = $("unread-only").checked = !!form.unread;
    if (to === "journal") {
      S.journalSlug = $("journal-select").value;
    }
    setSearchYears(to);
  }

  function setSearchYears(route) {
    var sel = $("search-years");
    var previous = sel.querySelector("optgroup");
    if (previous) previous.remove();
    var j = S.jBySlug[S.journalSlug];
    if (route === "journal" && j) {
      var group = document.createElement("optgroup");
      group.label = "指定年份";
      Object.keys(j.years || {}).sort().reverse().forEach(function (y) {
        var age = new Date().getFullYear() - Number(y);
        group.appendChild(new Option(y + " 年", age + ":" + age));
      });
      sel.appendChild(group);
    }
    sel.value = S.yearRange;
    if (sel.selectedIndex < 0) S.yearRange = sel.value = "";
  }

  function renderBrowse() {
    if (S.route === "latest") return renderLatest();
    if (S.route !== "journal") return;
    cancelSearch();
    stopTitles();
    S.semActive = false;
    S.mode = "browse";
    var generation = S.latestGeneration = (S.latestGeneration || 0) + 1;
    var container = $("latest-list"), j = S.jBySlug[S.journalSlug];
    $("load-more").hidden = true;
    $("stats").textContent = "";
    var years = Object.keys(j && j.years || {}).sort();
    var total = years.reduce(function (n, y) { return n + j.years[y]; }, 0);
    $("journal-info").textContent = years.length
      ? "本刊收录 " + years[0] + (years.length > 1 ? "–" + years[years.length - 1] : "") +
        " 年 · " + total.toLocaleString("zh-CN") + " 条题录" +
        (j.backfill_until ? " · 往期补录中" : "") + " · 语义搜索支持中英文，按标题匹配"
      : "本刊暂无题录";
    var pairs = semScopePairs().sort(function (a, b) { return +b[1] - +a[1]; });
    if (!pairs.length) { container.textContent = "所选时间范围内暂无题录。"; return; }
    container.innerHTML = '<div class="loading">正在加载本刊题录…</div>';
    var jmap = {}; jmap[j.slug] = j.name;
    // Preview only the newest available year. Searches cover all selected years.
    return loadShard(j.slug, pairs[0][1]).then(function (d) {
      if (generation !== S.latestGeneration || S.mode !== "browse" || S.semActive) return;
      if (!d) { container.textContent = "本刊题录加载失败，请刷新重试。"; return; }
      d.forEach(function (w) { w._slug = j.slug; });
      var recent = d.filter(function (w) { return passesFilters(w, true); })
        .sort(function (a, b) { return b.d.localeCompare(a.d); }).slice(0, 12);
      $("stats").textContent = pairs[0][1] + " 年预览 · " +
        (S.unreadOnly ? "未读 " : "最近 ") + recent.length + " 条 · " +
        (pairs.length === 1 ? "仅检索该年" : "检索覆盖 " + pairs.length + " 年");
      renderGrouped(recent, container, jmap);
      translateTitles(container);
    });
  }

  function initArchive() {
    var sel = $("arc-journal"), single = $("journal-select");
    S.manifest.journals.forEach(function (j) {
      sel.appendChild(new Option(j.name, j.slug));
      single.appendChild(new Option(j.name, j.slug));
    });
    if (soloJournal()) single.value = soloJournal();
    single.onchange = function () {
      S.journalSlug = single.value;
      setSearchYears("journal");
      renderBrowse();
    };
    $("to-journal").onclick = function () {
      single.value = sel.value;
      // Start with the entire journal when arriving from a year in the archive.
      if (searchForms.journal) searchForms.journal.range = "";
    };
    $("to-archive").onclick = function () {
      if (sel.value !== single.value) {
        sel.value = single.value;
        fillYears();
      }
      if (S.yearRange) {
        var range = S.yearRange.split(":");
        if (range[0] === range[1]) $("arc-year").value = String(new Date().getFullYear() - Number(range[0]));
      }
    };
    sel.onchange = fillYears;
    $("arc-year").onchange = renderArchive;
    $("arc-unread").onchange = renderArchive;
    fillYears();
  }

  function fillYears() {
    var j = S.jBySlug[$("arc-journal").value];
    var ys = $("arc-year");
    $("history-status").textContent = j && j.backfill_until
      ? j.backfill_until + " 及以前的题录正在分批补录。" : "";
    ys.innerHTML = "";
    Object.keys(j && j.years || {}).sort().reverse().forEach(function (y) {
      ys.appendChild(new Option(y + "（" + j.years[y] + " 条）", y));
    });
    if (S.route === "archive") renderArchive();
  }

  var archiveGeneration = 0;
  function renderArchive() {
    if (S.route !== "archive") return;
    stopTitles();
    var generation = ++archiveGeneration;
    var slug = $("arc-journal").value, year = $("arc-year").value;
    var container = $("archive-list");
    if (!slug || !year) { container.innerHTML = '<div class="empty">该刊暂无回溯数据</div>'; return; }
    container.innerHTML = '<div class="loading">正在加载题录…</div>';
    var jmap = {}; jmap[slug] = S.jBySlug[slug].name;
    return loadShard(slug, year).then(function (d) {
      if (generation !== archiveGeneration || S.route !== "archive") return;
      if (!d) { container.textContent = "该年度题录加载失败，请刷新重试。"; return; }
      d.forEach(function (w) { w._slug = slug; });
      renderGrouped(d.filter(function (w) { return !$("arc-unread").checked || !isRead(w.doi); }), container, jmap);
      translateTitles(container);
    });
  }

  /* ---------- favorites ---------- */

  function saveFavsToRepo() {
    return saveRecords("favs", S.favs);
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
    if (!requireSync()) return;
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
      if (S.personal === "ready") {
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
    if (S.personal === "loading" || (S.connecting && S.personal === "guest")) { toast("正在同步个人记录…"); return; }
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
    if (on && (S.route === "archive" ? $("arc-unread").checked : S.unreadOnly)) toast("已标为已读，刷新或重新勾选「仅看未读」后隐藏");
  }

  function saveRead() {
    if (S.personal !== "ready") {
      toast("已读标记仅本次有效，请连接本机服务后同步");
      return;
    }
    return saveRecords("read", S.read).catch(function (e) { toast("已读保存失败：" + e.message); });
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
    if (!requireSync()) return;
    var w = S.workIndex[doi];
    if (!w) { toast("找不到该条目数据"); return; }
    text = text.replace(/\s+/g, " ").trim();
    if (!text) return;
    toast("保存中…", true);
    S.highlights.items.push({ doi: doi, t: w.t, a: w.a, d: w.d, j: w._j || "", text: text, ts: nowStr() });
    saveRecords("highlights", S.highlights, notesMd()).then(function () {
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
    if (!requireSync()) return;
    var h = S.highlights.items[idx];
    if (!h) return;
    if (!confirm("删除这条划线笔记？\n\n" + h.text.slice(0, 80) + (h.text.length > 80 ? "…" : ""))) return;
    S.highlights.items.splice(idx, 1);
    toast("保存中…", true);
    saveRecords("highlights", S.highlights, notesMd()).then(function () {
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
      btn.className = "danger"; btn.textContent = "删除"; btn.disabled = S.personal !== "ready";
      btn.onclick = function () {
        if (confirm("从清单删除《" + j.name + "》？已抓取的数据会保留在仓库里，仅停止更新。")) {
          S.adminList.splice(i, 1); renderAdminTable();
        }
      };
      td.appendChild(btn); tr.appendChild(td); tb.appendChild(tr);
    });
  }

  function initAdmin() {
    S.adminList = S.journalsFile ? S.journalsFile.journals.slice() : JSON.parse(JSON.stringify(S.manifest.journals.map(function (j) {
      return { slug: j.slug, name: j.name, issns: j.issns, publisher: j.publisher };
    })));
    renderAdminTable();

    $("add-search").disabled = $("commit-journals").disabled = S.personal !== "ready";
    $("ai-connect").onclick = function () { connectAI(true); };
    $("ai-auto").checked = localStorage.getItem("digest_auto_titles") !== "off";
    $("ai-auto").onchange = function () {
      localStorage.setItem("digest_auto_titles", this.checked ? "on" : "off");
    };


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
      if (!requireSync()) { st.textContent = personalMessage(); return; }
      st.textContent = "写入中…";
      saveRecords("journals", Object.assign({}, S.journalsFile, {journals: S.adminList})).then(function () {
        st.textContent = "已保存。后台任务会在下一次运行时生效；新增期刊先收录近期文章，再分批补录往期。";
      }).catch(function (e) {
        st.textContent = "保存失败：" + e.message;
      });
    };
  }

  /* ---------- translation ---------- */

  // The browser never receives the OpenAI credential. Only the local owner
  // bridge can perform inference and repository operations.
  var AI_MODEL = "text-embedding-3-large";
  var AI_HOST = "http://127.0.0.1:18736/";
  var AI_OFFLINE = "请在「期刊管理」中连接本机 OpenAI 服务";
  var AI_LIMIT = "已达到本机今日费用保护上限，翻译和语义检索暂停";
  var AI_QUOTA = "OpenAI 可用额度不足，请检查项目账单";

  function aiStatus(message) {
    $("ai-status").textContent = message;
  }

  function aiCall(route, payload) {
    return localRequest(route, payload).catch(function () { throw new Error(AI_OFFLINE); }).then(function (r) {
      if (r.ok) return r.json();
      var msg = {401: "OpenAI 身份验证失败", 402: AI_QUOTA, 409: AI_LIMIT,
        429: "OpenAI 请求较多，请稍后重试", 422: "译文不完整，请缩短原文后重试"}[r.status];
      throw new Error(msg || "HTTP " + r.status);
    }).catch(function (e) {
      if (e.message === AI_OFFLINE || e.message === AI_LIMIT || e.message === AI_QUOTA ||
          e.message === "OpenAI 身份验证失败") {
        S.aiReady = false;
        S.aiError = e.message;
        S.reconnectOnVisit = e.message === AI_OFFLINE;
        aiStatus(e.message);
        if (route !== "status") toast(e.message);
      }
      throw e;
    });
  }

  function connectAI(manual) {
    if (window.__DIGEST_PREVIEW__) {
      S.localSync = !window.__DIGEST_PREVIEW__.guest;
      loadPersonalData();
      aiStatus("隔离预览已禁用外部模型。");
      return Promise.resolve(false);
    }
    if (S.connecting) return S.connecting;
    aiStatus("正在连接本机服务…");
    S.connecting = aiCall("status", {}).then(function (d) {
      S.localSync = d.sync === true;
      if (S.localSync) {
        try { localStorage.setItem("digest_local_ai", "on"); } catch (_) {}
        loadPersonalData();
      }
      if (!d.ai) throw new Error("翻译和语义检索暂不可用，请检查本机服务。");
      if (d.model !== AI_MODEL || d.dim !== 1024 ||
          d.chat !== "gpt-6.1-terra" || d.abstract !== "gpt-6.1-terra") {
        throw new Error("本机模型配置与网站不一致，请更新本机服务。");
      }
      S.aiReady = true;
      S.aiError = "";
      S.reconnectOnVisit = false;
      var spent = Number(d.today_usd) || 0;
      aiStatus("已连接 · 今日交互费用估算 $" + spent.toFixed(4) +
        " / $" + Number(d.daily_limit).toFixed(2) + (spent >= d.daily_limit * 0.8 ? " · 接近本机上限" : ""));
      if (manual) toast("已连接本机 OpenAI 服务");
      return true;
    }).catch(function (e) {
      S.aiReady = false;
      aiStatus(e.message === AI_OFFLINE ? "未连接。请确认本机服务已启动，并允许本站访问本机网络。" : e.message);
      S.aiError = $("ai-status").textContent;
      if (manual) toast(S.aiError);
      return false;
    }).then(function (ok) {
      S.connecting = null;
      if (isSearchView(S.route)) translateTitles($("latest-list"));
      if (S.route === "archive") translateTitles($("archive-list"));
      return ok;
    });
    return S.connecting;
  }

  function trChat(prompt, kind) {
    return aiCall("translate", { text: prompt, kind: kind }).then(function (d) {
      if (!d.text || !d.text.trim()) throw new Error("返回内容为空");
      return d.text.trim();
    });
  }

  /* ----- title auto-translation (batched, cached in this browser) ----- */

  var TITLE_ZH_KEY = "title_zh_terra_6_1_v1";
  try {
    S.titleZh = JSON.parse(localStorage.getItem(TITLE_ZH_KEY) || "{}") || {};
    Object.keys(S.titleZh).forEach(function (doi) {
      if (!/[\u3400-\u9fff]/.test(S.titleZh[doi])) delete S.titleZh[doi];
      else S.titleZh[doi] = simplified(S.titleZh[doi]);
    });
  }
  catch (e) { S.titleZh = {}; }
  var titleView = null;
  var titleBusy = false;

  function persistTitleZh() {
    try { localStorage.setItem(TITLE_ZH_KEY, JSON.stringify(S.titleZh)); } catch (e) { /* quota */ }
  }

  function fillTitleZh(entry, text) {
    var el = entry.querySelector(".title-zh");
    if (el) { el.classList.remove("pending"); el.textContent = text; el.hidden = false; }
  }

  function stopTitles() {
    if (!titleView) return;
    if (titleView.observer) titleView.observer.disconnect();
    if (titleView.timer) clearTimeout(titleView.timer);
    if (titleView.fallback) window.removeEventListener("scroll", titleView.fallback);
    titleView.status.hidden = true;
    titleView = null;
  }

  function titleStatus(view, message, action) {
    var el = view.status;
    el.hidden = !message;
    el.textContent = message || "";
    if (!action) return;
    var btn = document.createElement("button");
    btn.textContent = action;
    btn.onclick = function () {
      if (titleView !== view) return;
      if (action === "开启自动翻译") {
        localStorage.setItem("digest_auto_titles", "on");
        $("ai-auto").checked = true;
      }
      if (!S.aiReady) {
        titleStatus(view, "正在连接本机服务…");
        connectAI(true);
      } else translateTitles(view.container);
    };
    el.appendChild(btn);
  }

  function titleAvailability(view) {
    if (typeof window !== "undefined" && window.__DIGEST_PREVIEW__) return false;
    if (localStorage.getItem("digest_auto_titles") === "off") {
      titleStatus(view, "标题自动翻译已关闭", "开启自动翻译");
      return false;
    }
    if (S.aiReady) return true;
    if (S.connecting) titleStatus(view, "正在连接本机翻译服务…");
    else if (S.aiError === AI_LIMIT || S.aiError === AI_QUOTA) titleStatus(view, S.aiError);
    else titleStatus(view, S.aiError || "自动翻译需连接本机服务", "连接本机服务");
    return false;
  }

  function translateTitles(container) {
    var sec = container.closest("section");
    if (sec && sec.hidden) return;
    stopTitles();
    var entries = [];
    container.querySelectorAll(".entry").forEach(function (entry) {
      var doi = entry.dataset.doi;
      if (S.workIndex[doi] && chineseOnly(S.workIndex[doi].t)) return;
      if (S.titleZh[doi]) fillTitleZh(entry, S.titleZh[doi]);
      else if (S.workIndex[doi] && S.workIndex[doi].t) entries.push(entry);
    });
    if (!entries.length) return;
    var view = titleView = {
      container: container, status: $(S.route === "archive" ? "archive-translation" : "search-translation"),
      near: new Set(), attempts: new Map(), failed: new Set()
    };
    if (!titleAvailability(view)) return;
    // Keep observing untranslated rows: leaving the viewport drops queued work.
    if (typeof IntersectionObserver !== "undefined") {
      view.observer = new IntersectionObserver(function (changes) {
        if (view !== titleView) return;
        changes.forEach(function (change) {
          if (change.isIntersecting) view.near.add(change.target);
          else view.near.delete(change.target);
        });
        pumpTitles();
      }, { rootMargin: "480px 0px" });
      entries.forEach(function (entry) { view.observer.observe(entry); });
    } else {
      // Limit the fallback to the reading position even on older browsers.
      entries.forEach(function (entry) { view.near.add(entry); });
      if (typeof window !== "undefined") {
        view.fallback = pumpTitles;
        window.addEventListener("scroll", view.fallback, { passive: true });
      }
    }
    // Warm the first screen immediately, including direct links to #archive.
    entries.slice(0, 10).forEach(function (entry) {
      if (nearReader(entry)) view.near.add(entry);
    });
    pumpTitles();
  }

  function nearReader(entry) {
    if (!entry.getBoundingClientRect) return true;
    var rect = entry.getBoundingClientRect();
    return rect.height > 0 && rect.bottom >= -480 && rect.top <= window.innerHeight + 480;
  }

  function titlePrompt(batch) {
    return "把下列英文学术论文标题逐条翻译成简体中文，保持学术语气，专业术语准确。" +
      "每条译文中最多挑选 3 个专业术语，以「中文（English）」的形式括注英文原词。括注必须紧跟在对应中文术语之后，绝不要集中到句末。" +
      "示例：输入 The career advancement of street-level bureaucrats in China，正确：中国街头官僚（street-level bureaucrats）的职业晋升；错误：中国街头官僚的职业晋升（street-level bureaucrats）——括注被挪到句末，禁止这样输出。" +
      "若译文直接保留了英文原词（如 EFL），则无需再括注；括号内只放英文原词或原形词组，不要加逗号、分号等标点，每条绝不超过 3 处括注，宁可少注也不要超过。" +
      "输出格式：每行一条译文，以原序号加英文句点开头（如 1. 译文），序号与输入一一对应，" +
      "不要输出任何解释或其他内容。\n\n" +
      batch.map(function (b, k) { return (k + 1) + ". " + b.t; }).join("\n");
  }

  function acceptTitles(batch, text) {
    var lines = text.trim().split(/\r?\n/).filter(function (l) { return l.trim(); });
    var numbered = lines.map(function (line) {
      return line.match(/^\s*(\d+)\s*[.．、)）:：]\s*(.+)$/);
    });
    var byNumber = new Map();
    numbered.forEach(function (m) {
      if (m) byNumber.set(+m[1], byNumber.has(+m[1]) ? "" : m[2].trim());
    });
    batch.forEach(function (b, i) {
      // Positional fallback is safe only for complete, entirely unnumbered output.
      var zh = byNumber.size ? byNumber.get(i + 1) : (lines.length === batch.length && lines[i].trim());
      if (!zh || !/[\u3400-\u9fff]/.test(zh)) return;
      S.titleZh[b.doi] = simplified(zh);
    });
    persistTitleZh();
  }

  // A single queue across lists prevents a scrolling archive from flooding the bridge.
  function pumpTitles() {
    var view = titleView;
    if (!view || view.timer) return;
    var pending = new Map(), failed = false;
    view.near.forEach(function (entry) {
      var doi = entry.dataset.doi;
      if (entry.isConnected === false || S.titleZh[doi]) {
        if (S.titleZh[doi]) fillTitleZh(entry, S.titleZh[doi]);
        if (view.observer) view.observer.unobserve(entry);
        view.near.delete(entry);
      } else if (nearReader(entry)) {
        var exhausted = view.failed.has(doi);
        var label = entry.querySelector(".title-zh");
        if (label) {
          label.classList.add("pending");
          label.hidden = !S.aiReady;
          var message = exhausted ? "标题暂未译出，可在列表顶部重试" : "正在翻译标题…";
          if (label.textContent !== message) label.textContent = message;
        }
        if (exhausted) failed = true;
        else pending.set(doi, { doi: doi, t: S.workIndex[doi].t });
      }
    });
    if (!titleAvailability(view)) return;
    if (!pending.size) {
      if (failed) titleStatus(view, "部分标题暂未译出", "重试翻译");
      else titleStatus(view, "");
      return;
    }
    titleStatus(view, "正在翻译附近的 " + pending.size + " 个标题…");
    if (titleBusy) return;
    var batch = Array.from(pending.values()).slice(0, 10);
    batch.forEach(function (b) { view.attempts.set(b.doi, (view.attempts.get(b.doi) || 0) + 1); });
    titleBusy = true;
    trChat(titlePrompt(batch), "titles").then(function (text) {
      acceptTitles(batch, text);
    }).catch(function (e) {
      if (/^HTTP 4/.test(e.message)) batch.forEach(function (b) { view.attempts.set(b.doi, 2); });
    }).finally(function () {
      titleBusy = false;
      if (view !== titleView) { pumpTitles(); return; }
      var retry = false;
      batch.forEach(function (b) {
        if (S.titleZh[b.doi]) return;
        if (view.attempts.get(b.doi) < 2) retry = true;
        else view.failed.add(b.doi);
      });
      if (retry && S.aiReady) {
        view.near.forEach(function (entry) {
          var zh = S.titleZh[entry.dataset.doi];
          if (zh) fillTitleZh(entry, zh);
        });
        titleStatus(view, "正在重试未译出的标题…");
        view.timer = setTimeout(function () {
          view.timer = null;
          if (titleView === view) pumpTitles();
        }, 1500);
      } else pumpTitles();
    });
  }

  /* ----- abstract: sentence-by-sentence EN/ZH with term annotations ----- */

  function parseInterleaved(text) {
    var pairs = [], en = null;
    text.split("\n").forEach(function (line) {
      var mEn = line.match(/^\s*EN\s*[:：]\s*(.+)$/i);
      var mZh = line.match(/^\s*ZH\s*[:：]\s*(.+)$/i);
      if (mEn) { en = mEn[1].trim().replace(/^(abstract)\s*[:：]\s*/i, ""); }
      else if (mZh && en) {
        pairs.push({ en: en, zh: simplified(mZh[1].trim().replace(/^摘要\s*[:：]\s*/, "")) });
        en = null;
      }
    });
    return pairs;
  }

  var abstractTranslations = new WeakMap();
  function translateEntry(btn) {
    var entry = btn.closest(".entry");
    var box = entry.querySelector(".abs-zh");
    var w = S.workIndex[entry.dataset.doi];
    if (!w) return;
    var parts = abstractParts(w.abs || "");
    if (!parts.source) return;
    var cached = abstractTranslations.get(w);
    if (cached) {
      if (box.hidden) box.innerHTML = cached;
      box.hidden = !box.hidden;
      btn.textContent = box.hidden ? translationLabel(parts) : "收起译文";
      if (!box.hidden && !isRead(entry.dataset.doi)) setRead(entry.dataset.doi, true);
      return;
    }
    if (!S.aiReady) {
      btn.textContent = AI_OFFLINE;
      setTimeout(function () { btn.textContent = translationLabel(parts); }, 2500);
      return;
    }
    btn.disabled = true;
    btn.textContent = "翻译中…";
    var prompt = "把下面的英文论文摘要逐句翻译成简体中文。所有中文译文只使用简体字。要求：\n" +
      "1. 按原文句子顺序，先输出英文原句（保持原文不变），再输出它的中文翻译；\n" +
      "2. 输出格式严格为每句两行：第一行以「EN: 」开头，第二行以「ZH: 」开头；\n" +
      "3. 中文保持学术语气、术语准确；每句中文里最多挑选 2 个专业术语，在译文中以「中文（English）」的形式括注英文原词——括注必须紧跟在对应中文术语之后，不要放到句末；示例：「街头官僚（street-level bureaucrats）拥有自由裁量权」是正确的，「街头官僚拥有自由裁量权（street-level bureaucrats）」是错误的；若译文直接保留了英文原词（如 EFL），则无需再括注；每句绝不超过 2 个括注，宁可不注也不要超过，不要额外列术语表；\n" +
      "4. 不要翻译标题，不要在译文中重复「Abstract/摘要」字样，不要输出任何解释或其他内容。\n\n" +
      parts.source;
    return trChat(prompt, "abstract").then(function (text) {
      var pairs = parseInterleaved(text);
      if (pairs.length) {
        var html = pairs.map(function (pr) {
          return '<div class="iz-en" lang="en">' + esc(pr.en) + '</div><div class="iz-zh">' + esc(pr.zh) + "</div>";
        }).join("");
        abstractTranslations.set(w, html);
        box.innerHTML = html;
      } else {
        var plain = simplified(text);
        abstractTranslations.set(w, esc(plain));
        box.textContent = plain;
      }
      box.hidden = false;
      btn.textContent = "收起译文";
      if (!isRead(entry.dataset.doi)) setRead(entry.dataset.doi, true);
    }).catch(function (e) {
      btn.textContent = "翻译失败：" + e.message;
      setTimeout(function () { btn.textContent = translationLabel(parts); }, 3000);
    }).then(function () {
      btn.disabled = false;
    });
  }

  /* ---------- keyword search (button-triggered; full corpus in scope) ---------- */

  var SEARCH_CAP = 300;
  var activeSearch = null;

  function cancelSearch() {
    if (!activeSearch) return;
    activeSearch = null;
    $("kw-btn").disabled = $("sem-btn").disabled = false;
    $("toast").hidden = true;
  }

  function beginSearch() {
    var current = {};
    activeSearch = current;
    $("kw-btn").disabled = $("sem-btn").disabled = true;
    return function () { return activeSearch === current; };
  }

  function showResults(html, stats, semantic, unavailable) {
    S.mode = "search";
    S.semActive = semantic;
    $("load-more").hidden = true;
    $("latest-list").innerHTML = html;
    $("stats").textContent = stats;
    $("sem-exit").onclick = renderBrowse;
    cancelSearch();
    toast(unavailable ? "搜索结果可能不完整" : (semantic ? "语义搜索完成" : "搜索完成"));
    translateTitles($("latest-list"));
  }

  // Each worker waits for its current shard before taking another one.
  function loadSearchPairs(pairs, visit, onProgress, current) {
    var next = 0, done = 0;
    function worker() {
      if (!current() || next >= pairs.length) return Promise.resolve();
      var pair = pairs[next++];
      return Promise.resolve().then(function () { return visit(pair); }).then(function () {
        done++;
        if (current() && onProgress) onProgress(done, pairs.length);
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
    var current = beginSearch();
    toast("正在搜索题录…", true);
    var hits = [], scanned = 0, unavailable = 0;
    function finish() {
      if (!current()) return;
      hits.sort(function (a, b) { return a.d < b.d ? 1 : -1; });
      var jmap = {};
      S.manifest.journals.forEach(function (j) { jmap[j.slug] = j.name; });
      var shown = hits.slice(0, SEARCH_CAP);
      var html = '<div class="sem-banner">搜索：「' + esc(q) + '」 · 命中 ' + hits.length +
        ' 条' + (hits.length > SEARCH_CAP ? "，按日期显示前 " + SEARCH_CAP + " 条" : "") +
        ' <button id="sem-exit">退出搜索</button></div>';
      shown.forEach(function (w) {
        w._j = jmap[w._slug] || "";
        w._score = null;
        w._showDate = true;
        S.workIndex[w.doi] = w;
        html += entryHtml(w, w._j);
      });
      showResults(html, "搜索模式 · 扫描 " + scanned + " 条" +
        (unavailable ? " · 有 " + unavailable + " 份题录加载失败，请重新搜索" : " · 退出后返回浏览"),
        false, unavailable);
    }
    return loadSearchPairs(pairs, function (p) {
      return loadShard(p[0], p[1]).then(function (d) {
        if (!current()) return;
        if (!d) { unavailable++; return; }
        d.forEach(function (w) {
          w._slug = p[0];
          scanned++;
          if (passesFilters(w)) hits.push(w);
        });
      });
    }, function (done, total) {
      if (done % 10 === 0) toast("加载数据分片 " + done + "/" + total + "…", true);
    }, current).then(finish).catch(function (e) {
      if (!current()) return;
      cancelSearch();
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
    var lo = -Infinity, hi = Infinity;
    if (S.yearRange) { var p = S.yearRange.split(":"); lo = +p[0]; hi = +p[1]; }
    var pairs = [];
    S.manifest.journals.forEach(function (j) {
      if (!includesJournal(j.slug)) return;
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
    var pairs = semScopePairs();
    if (!pairs.length) { toast("当前筛选范围内没有数据"); return; }
    var current = beginSearch();
    toast("正在理解查询语义…", true);
    var scope = pairs.map(function (p) {
      return [p[0], p[1], (S.jBySlug[p[0]].vectors || {})[p[1]] || ""];
    });
    return aiCall("embeddings", { text: q, scope: scope }).then(function (res) {
      if (!current()) return;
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
        if (!current()) return;
        top = top.filter(function (r) { return !S.unreadOnly || !isRead(r.doi); });
        top.sort(function (a, b) { return b.score - a.score; });
        top = top.slice(0, KEEP);
        var shardsNeeded = {};
        top.forEach(function (r) { shardsNeeded[r.slug + "/" + r.year] = true; });
        return loadSearchPairs(Object.keys(shardsNeeded), function (k) {
          var p = k.split("/");
          return loadShard(p[0], p[1]).then(function (d) { if (!d) unavailable++; });
        }, null, current).then(function () {
          if (!current()) return;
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
          showResults(html, unavailable
            ? "有 " + unavailable + " 份索引或题录未加载，结果可能不完整，请稍后重试"
            : "语义搜索模式 · 退出后返回普通列表", true, unavailable);
        });
      }
      return loadSearchPairs(pairs, function (p) {
        return fetchJson("data/emb/" + p[0] + "/" + p[1] + ".json")
          .then(function (shard) { consider(p[0], p[1], shard); })
          .catch(function () { unavailable++; });
      }, function (done, total) {
        if (done % 10 === 0) toast("加载向量分片 " + done + "/" + total + "…", true);
      }, current).then(finish);
    }).catch(function (e) {
      if (!current()) return;
      cancelSearch();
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
      if (!requireSync()) { pk.hidden = true; return; }
      addFav(pk.dataset.doi, t.dataset.cat);
      pk.hidden = true;
      return;
    }
    if (t.id === "fp-add") {
      var pk2 = $("fav-picker");
      var name = $("fp-input").value.trim();
      if (name) {
        if (!requireSync()) { pk2.hidden = true; return; }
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
    cancelSearch();
    stopTitles();
    S.latestGeneration = (S.latestGeneration || 0) + 1;
    archiveGeneration++;
    switchSearchView(S.route, r);
    S.route = r;
    ROUTES.forEach(function (v) { $("view-" + v).hidden = v !== r; });
    document.querySelectorAll("nav a").forEach(function (a) {
      a.classList.toggle("active", a.dataset.route === r);
    });
    if (isSearchView(r)) renderBrowse();
    if (r === "archive") renderArchive();
    if ((isSearchView(r) || r === "archive") && S.reconnectOnVisit &&
        localStorage.getItem("digest_local_ai") === "on") connectAI(false);
    if (r === "favs") renderFavs();
    if (r === "notes") renderNotes();
    if (r === "admin") {
      if (!S.adminList) initAdmin();
      if (S.aiReady) connectAI(false);
    }
  }

  function boot() {
    // One-time migration also runs when the manifest is unavailable.
    try {
      var upgrading = "gh_token" in localStorage;
      localStorage.removeItem("gh_token");
      if (upgrading) localStorage.setItem("digest_local_ai", "on");
    } catch (_) {}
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
        cancelSearch();
        S.query = this.value.trim().toLowerCase();   // 仅记录，不触发搜索
      });
      $("search").addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !e.isComposing && !activeSearch) { e.preventDefault(); runKeywordSearch(); }
      });
      $("kw-btn").addEventListener("click", runKeywordSearch);
      $("search-scope").addEventListener("change", function () {
        S.searchScope = this.value;
        renderBrowse();
      });
      $("search-years").addEventListener("change", function () {
        S.yearRange = this.value;
        renderBrowse();
      });
      $("sem-btn").addEventListener("click", runSemantic);
      $("unread-only").addEventListener("change", function () {
        S.unreadOnly = this.checked;
        renderBrowse();
      });
      window.addEventListener("hashchange", route);
      route();
      if (window.__DIGEST_PREVIEW__ || localStorage.getItem("digest_local_ai") === "on" ||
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
