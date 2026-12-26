// Offline regression tests: synthetic articles, mock fetch, no real credentials or writes.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const OpenCC = require('../vendor/opencc-js/t2cn.js');
const sourcePath = process.env.DIGEST_TEST_SOURCE || path.join(__dirname, '..', 'app.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const marker = '  /* ---------- global event delegation ---------- */';
assert.equal(source.split(marker).length, 2, 'Locate the application logic without booting the site');
const instrumented = source.slice(0, source.indexOf(marker)) +
  '\n globalThis.testApi = {S, abstractParts, abstractHtml, entryHtml, translateTitles, renderArchive, renderBrowse, runKeywordSearch, runSemantic, translateEntry, loadPersonalData, saveRecords, requireSync, saveRead, renderFavs, renderNotes};\n})();';
const pause = () => new Promise(resolve => setTimeout(resolve, 2));
const response = (data, status = 200) => ({ok: status < 400, status, json: async () => data});

function harness(handler = () => { throw new Error('Unexpected request'); }, initial = []) {
  const nodes = new Map();
  const storage = new Map(initial);
  const entries = [];
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      textContent: '', innerHTML: '', hidden: false, disabled: false, dataset: {},
      classList: {toggle() {}}, querySelectorAll: () => [], closest: () => null,
      appendChild(child) { this.child = child; }, addEventListener() {}
    });
    return nodes.get(id);
  }
  const calls = [];
  const pending = {data: 0, embeddings: 0};
  const peak = {data: 0, embeddings: 0};
  const context = vm.createContext({
    OpenCC,
    document: {
      getElementById: node, createElement: () => ({}), addEventListener() {},
      querySelectorAll: () => entries
    },
    localStorage: {getItem: key => storage.get(key) || null, setItem: (k, v) => storage.set(k, v)},
    setTimeout: () => 1, clearTimeout() {},
    atob: text => Buffer.from(text, 'base64').toString('binary'),
    btoa: text => Buffer.from(text, 'binary').toString('base64'),
    fetch: async (url, options) => {
      const clean = String(url).split('?')[0];
      calls.push({url: clean, method: options?.method || 'GET'});
      const group = clean.startsWith('data/emb/') ? 'embeddings' : clean.startsWith('data/') ? 'data' : null;
      if (group) { pending[group]++; peak[group] = Math.max(peak[group], pending[group]); }
      try { await pause(); return await handler(clean, options); }
      finally { if (group) pending[group]--; }
    }
  });
  vm.runInContext(instrumented, context, {filename: sourcePath});
  const api = context.testApi;
  function configureKey() {
    api.S.aiReady = true;
    storage.set('tr_key', 'synthetic-test-key');
  }
  function translationEntry(doi = '10.test/abstract') {
    const box = {hidden: true, innerHTML: '', textContent: ''};
    const readButton = {textContent: '', classList: {toggle() {}}};
    const entry = {
      dataset: {doi}, classList: {toggle() {}},
      querySelector: sel => sel === '.abs-zh' ? box : readButton
    };
    const btn = {textContent: '翻译摘要', disabled: false, closest: () => entry};
    api.S.workIndex[doi] = {doi, abs: 'A synthetic English sentence.'};
    entries.push(entry);
    return {doi, btn, box, readButton};
  }
  return {api, node, calls, peak, configureKey, translationEntry, storage, context};
}

test('a guest can open the site without reading or writing personal files', async () => {
  const h = harness();
  await h.api.loadPersonalData();
  h.api.renderFavs();
  h.api.renderNotes();
  h.api.saveRead();
  assert.equal(h.api.requireSync(), false);
  assert.match(h.node('fav-list').textContent, /站主/);
  assert.match(h.node('notes-list').textContent, /站主/);
  assert.deepEqual(h.calls, []);
});

test('an unverified owner cannot use the local sync route', async () => {
  const h = harness(() => response({}, 403));
  h.api.S.localSync = true;
  await h.api.loadPersonalData();
  assert.equal(h.api.requireSync(), false);
  assert.deepEqual(h.calls, [{url: 'http://127.0.0.1:18736/sync', method: 'POST'}]);
});

function ownerSession(broken, save) {
  const h = harness((url, opts) => {
    assert.ok(!JSON.stringify(opts).includes('synthetic-credential'));
    assert.equal(opts.credentials, 'omit');
    if (url.endsWith('/save')) return save(JSON.parse(opts.body));
    assert.equal(url, 'http://127.0.0.1:18736/sync');
    return response({versions:{favs:'a',highlights:'b',read:'c',notes:'d',journals:'e'},
      favs:{categories:['待读'],items:[]},highlights:broken ? null : {items:[]},
      read:{items:['10.test/example']},journals:{journals:[]}});
  });
  h.storage.set('gh_token','synthetic-credential');
  h.api.S.localSync = true;
  return h;
}

test('partial personal data never enables saving empty records', async () => {
  const h = ownerSession(true);
  await h.api.loadPersonalData();
  h.api.saveRead();
  assert.equal(h.api.S.personal, 'error');
  assert.equal(h.api.requireSync(), false);
  assert.equal(h.calls.length, 1);
});

test('owner sync checks versioned data and decodes Chinese categories', async () => {
  const h = ownerSession(false);
  await h.api.loadPersonalData();
  assert.equal(h.api.requireSync(), true);
  assert.equal(h.api.S.favs.categories[0], '待读');
  assert.equal(h.api.S.read.items[0], '10.test/example');
  assert.equal(h.calls.length, 1);
});

test('pending changes use the previous successful version and no credentials', async () => {
  const sent = [];
  const h = ownerSession(false, body => {
    sent.push(body);
    return response({versions:{read:'rev'+sent.length}});
  });
  await h.api.loadPersonalData();
  const first = h.api.saveRead();
  h.api.S.read.items.push('10.test/two');
  await Promise.all([first, h.api.saveRead()]);
  assert.equal(sent[0].versions.read,'c');
  assert.equal(sent[0].read.items.length,1);
  assert.equal(sent[1].versions.read,'rev1');
  assert.equal(sent[1].read.items.length,2);
  assert.equal(h.api.S.versions.read,'rev2');
  assert.ok(h.calls.every(c=>c.url.startsWith('http://127.0.0.1:18736/')));
});

test('external changes block overwrites and stop queued writes', async () => {
  const h = ownerSession(false, () => response({},409));
  await h.api.loadPersonalData();
  await assert.rejects(h.api.saveRecords('highlights', {items:[]}, '# 摘要笔记\n'),/未覆盖/);
  assert.equal(h.api.requireSync(),false);
  await h.api.saveRead();
  assert.equal(h.calls.length,2);
});

test('admin page does not handle GitHub credentials', () => {
  const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.doesNotMatch(html,/gh-token|save-token|令牌|github_pat_|硅基流动|GPT-4\.1/i);
  assert.doesNotMatch(source,/api\.github\.com|[gs]etItem\(["']gh_token|Authorization/);
  assert.match(source,/removeItem\("gh_token"\)/);
});

function mockEmbedding(data) {
  const n = [...data].filter(([p]) => !p.startsWith('data/emb/')).length;
  return response({model:'text-embedding-3-large',dim:1024,hits:[],scanned:0,
    missing: Array.from({length:n}, (_,i)=>i),embedding:[1,...Array(1023).fill(0)]});
}

function corpus(h, count, readCount = 0) {
  const year = new Date().getFullYear();
  const years = {}, data = new Map(), read = [];
  for (let i = 0; i < count; i++) {
    const y = String(year - i), doi = '10.test/article-' + i;
    years[y] = 1;
    data.set('data/test/' + y + '.json', [{doi, t: 'Synthetic article ' + i,
      a: [], d: y + '-01-01', abs: 'Synthetic abstract about accountability.', k: []}]);
    data.set('data/emb/test/' + y + '.json', {model:"text-embedding-3-large", dim:1024, items: {
      [doi]: Buffer.from([...(i < readCount ? [127, 0] : [100, 70]), ...Array(1022).fill(0)]).toString('base64')
    }});
    if (i < readCount) read.push(doi);
  }
  h.api.S.manifest = {embedding_model:'text-embedding-3-large', embedding_dim:1024, journals: [{slug: 'test', name: 'Synthetic Journal', years}]};
  h.api.S.jBySlug.test = h.api.S.manifest.journals[0];
  h.api.S.query = 'accountability';
  h.api.S.read.items = read;
  return data;
}

async function settled(button) {
  const deadline = Date.now() + 2000;
  while (button.disabled && Date.now() < deadline) await pause();
  assert.equal(button.disabled, false, 'Search must finish and re-enable its button');
}

test('keyword search bounds parallel shard loads and completes every shard', async () => {
  let data;
  const h = harness(url => response(data.get(url)));
  data = corpus(h, 23);
  h.api.runKeywordSearch();
  await settled(h.node('kw-btn'));
  assert.equal(h.peak.data, 6);
  assert.equal(h.calls.length, 23);
  assert.equal((h.node('latest-list').innerHTML.match(/class="entry(?: is-read)?"/g) || []).length, 23);
  assert.match(h.node('latest-list').innerHTML, /命中 23 条/);
});

test('incomplete keyword results are labeled and a retry reloads the missing shard', async () => {
  let data, failed = false;
  const h = harness(url => {
    if (!failed) { failed = true; return response({}, 503); }
    return response(data.get(url));
  });
  data = corpus(h, 3);
  await h.api.runKeywordSearch();
  assert.match(h.node('stats').textContent, /1 份题录加载失败/);
  assert.match(h.node('latest-list').innerHTML, /命中 2 条/);
  await h.api.runKeywordSearch();
  assert.doesNotMatch(h.node('stats').textContent, /加载失败/);
  assert.match(h.node('latest-list').innerHTML, /命中 3 条/);
  assert.equal(h.calls.length, 4);
});

test('keyword search keeps title-only, year and unread filters', async () => {
  let data;
  const h = harness(url => response(data.get(url)));
  data = corpus(h, 8, 1);
  h.api.S.unreadOnly = true;
  h.api.S.yearRange = '0:4';
  h.api.S.query = 'synthetic';
  h.api.S.searchScope = 'title';
  h.api.runKeywordSearch();
  await settled(h.node('kw-btn'));
  assert.equal(h.calls.length, 5);
  const html = h.node('latest-list').innerHTML;
  assert.match(html, /命中 4 条/);
  assert.doesNotMatch(html, /data-doi="10.test\/article-0"/);
});

test('semantic search filters read items before top-50 and bounds hydration too', async () => {
  let data;
  const h = harness(url => url.endsWith('/embeddings') ? mockEmbedding(data) : response(data.get(url)));
  data = corpus(h, 72, 54);
  h.configureKey();
  h.api.S.unreadOnly = true;
  h.api.S.query = 'a meaning absent from the literal titles';
  h.api.runSemantic();
  await settled(h.node('sem-btn'));
  assert.equal(h.peak.embeddings, 6);
  assert.equal(h.peak.data, 6);
  const html = h.node('latest-list').innerHTML;
  assert.match(html, /按相关度取前 18 条/);
  assert.equal((html.match(/class="entry(?: is-read)?"/g) || []).length, 18);
  assert.doesNotMatch(html, /data-doi="10.test\/article-0"/);
  assert.match(html, /data-doi="10.test\/article-71"/);
});

test('semantic search reports zero for all-read scope without loading article shards', async () => {
  let data;
  const h = harness(url => url.endsWith('/embeddings') ? mockEmbedding(data) : response(data.get(url)));
  data = corpus(h, 8, 8);
  h.configureKey();
  h.api.S.unreadOnly = true;
  h.api.runSemantic();
  await settled(h.node('sem-btn'));
  assert.match(h.node('latest-list').innerHTML, /按相关度取前 0 条/);
  assert.equal(h.peak.data, 0);
});

test('semantic search retains top-50 when read filtering is off and skips absent vectors', async () => {
  let data;
  const h = harness(url => url.endsWith('/embeddings') ? mockEmbedding(data) :
    data.has(url) ? response(data.get(url)) : response({}, 404));
  data = corpus(h, 60, 54);
  data.delete('data/emb/test/' + (new Date().getFullYear() - 2) + '.json');
  h.configureKey();
  h.api.runSemantic();
  await settled(h.node('sem-btn'));
  assert.match(h.node('latest-list').innerHTML, /已扫描 59 条标题 · 按相关度取前 50 条/);
  assert.equal((h.node('latest-list').innerHTML.match(/class="entry(?: is-read)?"/g) || []).length, 50);
});

test('semantic service failure restores the button and reports failure', async () => {
  const h = harness(() => response({}, 503));
  corpus(h, 1);
  h.configureKey();
  h.api.runSemantic();
  await settled(h.node('sem-btn'));
  assert.match(h.node('toast').textContent, /语义搜索失败：HTTP 503/);
});

test('unavailable local service leaves the article unread without a request', async () => {
  const h = harness();
  const entry = h.translationEntry();
  await h.api.translateEntry(entry.btn);
  assert.equal(h.api.S.read.items.length, 0);
  assert.equal(h.calls.length, 0);
  assert.match(entry.btn.textContent, /本机 OpenAI 服务/);
});

test('translation service failure preserves unread state', async () => {
  const h = harness(() => response({}, 403));
  h.configureKey();
  const entry = h.translationEntry();
  h.api.translateEntry(entry.btn);
  await settled(entry.btn);
  assert.equal(h.api.S.read.items.length, 0);
  assert.equal(entry.box.hidden, true);
  assert.match(entry.btn.textContent, /翻译失败：HTTP 403/);
});

test('translation marks read only after success; cached hide/show makes no request', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = harness(async () => { await gate; return response({text: 'EN: A synthetic English sentence.\nZH: 一句合成测试译文。'
  }); });
  h.configureKey();
  const entry = h.translationEntry();
  h.api.translateEntry(entry.btn);
  assert.equal(h.api.S.read.items.length, 0, 'Pending translation must remain unread');
  release();
  await settled(entry.btn);
  assert.equal(h.api.S.read.items[0], entry.doi);
  assert.equal(entry.box.hidden, false);
  assert.match(entry.box.innerHTML, /一句合成测试译文/);
  h.api.S.read.items = []; // The reader explicitly marks it unread.
  h.api.translateEntry(entry.btn); // Hiding a cached translation should preserve that choice.
  assert.equal(entry.box.hidden, true);
  assert.equal(h.api.S.read.items.length, 0);
  h.api.translateEntry(entry.btn);
  assert.equal(entry.box.hidden, false);
  assert.equal(h.api.S.read.items[0], entry.doi);
  assert.equal(h.calls.length, 1);
});

test('local search respects unread filtering and never sends saved credentials or read lists', async () => {
  const h = harness((url, options) => {
    if (url.endsWith('/embeddings')) {
      assert.equal(url, 'http://127.0.0.1:18736/embeddings');
      assert.equal(options.credentials, 'omit');
      assert.deepEqual(Object.keys(JSON.parse(options.body)).sort(), ['scope','text']);
      assert.ok(!JSON.stringify(options).includes('synthetic-test-key'));
      return response({model:'text-embedding-3-large',dim:1024,scanned:3,missing:[],
        hits:[[0,'10.test/article-0',0.89],[1,'10.test/article-1',0.77]]});
    }
    return response(data.get(url));
  });
  const data = corpus(h, 3, 1);
  h.configureKey();
  h.api.S.unreadOnly = true;
  await h.api.runSemantic();
  assert.equal(h.calls.length, 2);
  assert.match(h.node('latest-list').innerHTML, /已扫描 3 条标题 · 按相关度取前 1 条/);
});

test('an exhausted quota halts retries without marking an article read', async () => {
  const h = harness(() => response({}, 402));
  h.configureKey();
  const entry = h.translationEntry();
  await h.api.translateEntry(entry.btn);
  await h.api.translateEntry(entry.btn);
  assert.equal(h.calls.length, 1);
  assert.equal(h.api.S.read.items.length, 0);
  assert.match(h.node('ai-status').textContent, /额度不足/);
});

function singleJournal(h, data) {
  const s = h.api.S;
  const year = String(new Date().getFullYear());
  const other = {slug: 'other', name: 'Another Journal', years: {[year]: 1}};
  s.jBySlug.other = other;
  s.manifest.journals.push(other);
  s.activeJournals = new Set(['other']);
  s.route = 'journal';
  s.journalSlug = 'test';
  data.set('data/other/' + year + '.json', [{doi: '10.test/other', t: 'Other accountability',
    a: [], d: year + '-01-01'}]);
  return s;
}

test('single journal uses all its own years, supports an exact year and preserves latest scope', async () => {
  const h = harness(url => response(data.get(url)));
  const data = corpus(h, 13, 1);
  const s = singleJournal(h, data);
  s.unreadOnly = true;
  await h.api.runKeywordSearch();
  assert.match(h.node('latest-list').innerHTML, /命中 12 条/);
  assert.equal(h.calls.length, 13);
  assert.ok(h.calls.every(c => c.url.startsWith('data/test/')));
  assert.equal(h.peak.data, 6);
  s.yearRange = '7:7';
  s.query = 'synthetic';
  s.searchScope = 'title';
  await h.api.runKeywordSearch();
  assert.match(h.node('latest-list').innerHTML, /命中 1 条/);
  assert.match(h.node('latest-list').innerHTML, /article-7/);
  assert.equal(h.calls.length, 13, 'reuses cached data');
  s.route = 'latest'; s.query = 'accountability'; s.yearRange = '';
  await h.api.runKeywordSearch();
  assert.match(h.node('latest-list').innerHTML, /Another Journal/);
  assert.doesNotMatch(h.node('latest-list').innerHTML, /Synthetic Journal/);
});

test('single journal semantic query sends only selected years and honors unread before display', async () => {
  let scope;
  const h = harness((url, opt) => {
    if (!url.endsWith('/embeddings')) return response(data.get(url));
    scope = JSON.parse(opt.body).scope;
    return response({model:'text-embedding-3-large',dim:1024,scanned:2,missing:[],
      hits:[[1,'10.test/article-0',0.89],[0,'10.test/article-1',0.77]]});
  });
  const data = corpus(h, 12, 1);
  const s = singleJournal(h, data);
  s.unreadOnly = true; s.yearRange = '0:1'; h.configureKey();
  await h.api.runSemantic();
  const year = new Date().getFullYear();
  assert.deepEqual(scope, [['test',String(year-1),''],['test',String(year),'']]);
  assert.match(h.node('latest-list').innerHTML, /相关度 0.77/);
  assert.doesNotMatch(h.node('latest-list').innerHTML, /article-0|Another Journal/);
  assert.equal(h.calls.length, 2);
});

test('changing journals discards stale semantic and keyword results and stops scheduling more years', async () => {
  for (const method of ['runKeywordSearch','runSemantic']) {
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    const h = harness(async url => {
      if (!url.includes('/other/')) await blocked;
      return url.endsWith('/embeddings') ? mockEmbedding(data) : response(data.get(url));
    });
    const data = corpus(h, 30);
    const s = singleJournal(h, data);
    h.configureKey();
    const first = h.api[method]();
    await pause();
    s.journalSlug = 'other';
    await h.api.renderBrowse();
    release();
    await first;
    assert.match(h.node('latest-list').innerHTML, /Another Journal/);
    assert.doesNotMatch(h.node('latest-list').innerHTML, /搜索|Synthetic Journal/);
    assert.ok(h.calls.length <= (method === 'runSemantic' ? 2 : 7));
    assert.equal(h.node('sem-btn').disabled, false);
  }
});

test('concurrent archive and journal reads share a shard without rendering a hidden archive', async () => {
  const h = harness(url => response(data.get(url)));
  const data = corpus(h, 2);
  const s = singleJournal(h, data);
  s.route = 'archive';
  h.node('arc-journal').value = 'test';
  h.node('arc-year').value = String(new Date().getFullYear());
  const first = h.api.renderArchive();
  s.route = 'journal';
  await Promise.all([first, h.api.renderBrowse()]);
  assert.equal(h.calls.length, 1);
  assert.doesNotMatch(h.node('archive-list').innerHTML, /Synthetic Journal/);
  assert.match(h.node('latest-list').innerHTML, /Synthetic Journal/);
});

function titleFixture(handler, n = 2) {
  const h = harness((url, options) => handler(JSON.parse(options.body), url));
  const s = h.api.S;
  s.route = 'archive';
  h.configureKey();
  h.context.setTimeout = (fn, ms) => ms === 1500 ? setTimeout(fn, 1) : 0;
  const entries = Array.from({length:n}, (_, i) => {
    const doi = '10.test/title-' + i;
    s.workIndex[doi] = {doi, t: 'Example ' + i};
    const label = {hidden:true, classList:{add(){}, remove(){}}};
    return {dataset:{doi}, label, querySelector: () => label, isConnected:true};
  });
  const list = h.node('archive-list');
  list.querySelectorAll = () => entries;
  return {h, s, list, entries, status: h.node('archive-translation')};
}

async function waitFor(test) {
  const until = Date.now() + 1500;
  while (!test() && Date.now() < until) await pause();
  assert.ok(test(), 'Expected UI state was not reached');
}

test('archive translates automatically, retries only missing positions, and reuses the DOI cache', async () => {
  const calls = [];
  const {h,s,list,entries,status} = titleFixture(body => {
    calls.push(body);
    return response({text: calls.length === 1 ? '2. 乙文\n3. 丙文' : '1. 甲文'});
  }, 3);
  h.api.translateTitles(list);
  assert.match(status.textContent, /正在翻译/);
  await waitFor(() => status.hidden);
  assert.deepEqual(entries.map(x => x.label.textContent), ['甲文','乙文','丙文']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].kind, 'titles');
  assert.match(calls[1].text, /Example 0/);
  assert.doesNotMatch(calls[1].text, /Example [12]/);
  assert.equal(s.read.items.length, 0);
  s.route = 'journal';
  entries[0].label.hidden = true;
  h.api.translateTitles(list);
  assert.equal(entries[0].label.hidden, false);
  assert.equal(h.calls.length, 2);
});

test('archive retries a temporary failure once, exposes manual retry and stops at quota', async () => {
  let code = 503;
  const {h,list,status,entries} = titleFixture(() => response({text:'1. 标题'},code),1);
  h.api.translateTitles(list);
  await waitFor(() => status.child);
  assert.equal(h.calls.length, 2);
  assert.equal(status.child.textContent, '重试翻译');
  code = 200;
  status.child.onclick();
  await waitFor(() => status.hidden);
  assert.equal(entries[0].label.textContent, '标题');
  const capped = titleFixture(() => response({},409));
  capped.h.api.translateTitles(capped.list);
  await waitFor(() => !capped.s.aiReady);
  assert.match(capped.status.textContent, /费用保护上限/);
  assert.equal(capped.h.calls.length, 1);
  assert.equal(capped.s.read.items.length, 0);
});

test('late archive translations populate the active list without duplicate requests or offscreen work', async () => {
  let onChange;
  const {h,s,list,entries} = titleFixture(() => response({text:'1. 译文'}),12);
  h.context.window = {innerHeight:800};
  h.context.IntersectionObserver = class {
    constructor(cb) { onChange = cb; }
    observe() {} disconnect() {} unobserve() {}
  };
  let visible = 0;
  entries.forEach((entry,i) => {
    entry.getBoundingClientRect = () => ({height:100, top: i===visible ? 100 : 3000, bottom:3200});
  });
  h.api.translateTitles(list);
  s.route = 'journal';
  const target = h.node('latest-list');
  target.querySelectorAll = () => entries;
  h.api.translateTitles(target);
  await waitFor(() => entries[0].label.textContent === '译文');
  assert.equal(h.calls.length, 1);
  visible = 11;
  onChange([{target:entries[11],isIntersecting:true},{target:entries[0],isIntersecting:false}]);
  await waitFor(() => entries[11].label.textContent === '译文');
  assert.equal(h.calls.length, 2);
  assert.equal(Object.keys(s.titleZh).length, 2);
});

test('embedded Traditional Chinese abstract is separate, simplified and does not change source metadata', () => {
  const h = harness();
  const source = 'A public employee speaks up. Chinese Abstract 公務人員舉報不法事件, 可能帶來風險。臺灣文官調查 (TGBS) 測量計劃行為理論 (TPB)。.';
  const parts = h.api.abstractParts(source);
  assert.equal(parts.source, 'A public employee speaks up.');
  assert.equal(parts.zh, '公务人员举报不法事件，可能带来风险。台湾文官调查 (TGBS) 测量计划行为理论 (TPB)。');
  const work = {doi:'10.test/bilingual',t:'Reporting',a:[],abs:source};
  const html = h.api.entryHtml(work, 'Journal');
  assert.match(html, /原附中文摘要（简体）/);
  assert.match(html, /逐句翻译英文摘要/);
  assert.doesNotMatch(html, /Chinese Abstract|公務|風險/);
  assert.equal(work.abs, source);
  assert.deepEqual(h.calls, []);
  assert.equal(h.api.S.read.items.length, 0);
});

test('only English is submitted, translated pairs use simplified characters, rerender restores cached HTML', async () => {
  let request;
  const h = harness((url,options) => {
    request = JSON.parse(options.body);
    return response({text:'EN: Reporting concerns.\nZH: 舉報違規行為與組織風險。'});
  });
  h.configureKey();
  const entry = h.translationEntry();
  const work = h.api.S.workIndex[entry.doi];
  work.abs = 'Reporting concerns. Chinese Abstract 中文題錄包含額外資料。';
  await h.api.translateEntry(entry.btn);
  assert.match(request.text, /简体中文/);
  assert.match(request.text, /Reporting concerns\.$/);
  assert.equal(request.text.split('\n\n').at(-1), 'Reporting concerns.');
  assert.match(entry.box.innerHTML, /举报违规行为与组织风险。/);
  assert.match(entry.box.innerHTML, /Reporting concerns\./);
  const html = entry.box.innerHTML;
  entry.box.innerHTML = ''; entry.box.hidden = true;
  h.api.translateEntry(entry.btn);
  assert.equal(entry.box.innerHTML, html);
  assert.equal(h.calls.length, 1);
});

test('unstructured abstract translation is simplified and safely displayed as plain text', async () => {
  const h = harness(() => response({text:'臺灣的公務人員與治理 <test>'}));
  h.configureKey();
  const entry = h.translationEntry();
  await h.api.translateEntry(entry.btn);
  assert.equal(entry.box.textContent, '台湾的公务人员与治理 <test>');
  entry.box.hidden = true;
  h.api.translateEntry(entry.btn);
  assert.match(entry.box.innerHTML, /&lt;test&gt;/);
});

test('new and cached title translations use simplified characters and preserve technical abbreviations', async () => {
  const {h,list,entries,status} = titleFixture(() => response({text:'1. 組織內的舉報行為（TPB）'}),1);
  h.api.translateTitles(list);
  await waitFor(() => status.hidden);
  assert.equal(entries[0].label.textContent,'组织内的举报行为（TPB）');
  const old = harness(undefined, [['title_zh_terra_6_1_v1',JSON.stringify({'10.test/old':'臺灣公務人員的風險意識'})]]);
  assert.equal(old.api.S.titleZh['10.test/old'], '台湾公务人员的风险意识');
  assert.equal(old.calls.length, 0);
});

test('Chinese-only, multilingual and quoted Chinese text stay distinct', () => {
  const {api} = harness();
  const html = api.abstractHtml('摘要: 公務人員的組織認同與舉報意圖。');
  assert.match(html, /公务人员的组织认同与举报意图。/);
  assert.doesNotMatch(html, /tr-btn/);
  const inline = api.abstractParts('The policy (健康扶貧政策) was introduced in 2020.');
  assert.equal(inline.zh, '');
  assert.match(inline.source, /健康扶贫政策/);
  const zh = '公務員舉報違規行為可能面臨風險。'.repeat(4);
  const p = api.abstractParts('Some English text. '+zh+'[Mandarin] 한국어');
  assert.equal(p.source, 'Some English text.');
  assert.equal(p.zh, '公务员举报违规行为可能面临风险。'.repeat(4));
  assert.equal(p.tail, '한국어');
  assert.equal(api.abstractParts('Some English text. '+zh+' (Chinese Translation Credit: Example) Otra versión.').tail,
    '(Chinese Translation Credit: Example) Otra versión.');
  assert.doesNotMatch(api.abstractHtml('English. Chinese Abstract 組織管理。<script>'), /<script>/);
});

test('simplified keyword finds Traditional Chinese source text', async () => {
  const h = harness(url => response(data.get(url)));
  const data = corpus(h, 1);
  const row = data.get('data/test/'+new Date().getFullYear()+'.json')[0];
  row.abs = 'Example. Chinese Abstract 公務人員的舉報意圖。';
  h.api.S.query = '举报意图';
  await h.api.runKeywordSearch();
  assert.match(h.node('latest-list').innerHTML, /命中 1 条/);
  assert.match(h.node('latest-list').innerHTML, /公务人员的举报意图/);
  assert.match(row.abs, /舉報/);
});
