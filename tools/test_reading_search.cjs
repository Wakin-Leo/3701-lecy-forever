// Offline regression tests: synthetic articles, mock fetch, no real credentials or writes.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const sourcePath = process.env.DIGEST_TEST_SOURCE || path.join(__dirname, '..', 'app.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const marker = '  /* ---------- global event delegation ---------- */';
assert.equal(source.split(marker).length, 2, 'Locate the application logic without booting the site');
const instrumented = source.slice(0, source.indexOf(marker)) +
  '\n globalThis.testApi = {S, runKeywordSearch, runSemantic, translateEntry, loadPersonalData, saveRecords, requireSync, saveRead, renderFavs, renderNotes};\n})();';
const pause = () => new Promise(resolve => setTimeout(resolve, 2));
const response = (data, status = 200) => ({ok: status < 400, status, json: async () => data});

function harness(handler = () => { throw new Error('Unexpected request'); }) {
  const nodes = new Map();
  const storage = new Map();
  const entries = [];
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      textContent: '', innerHTML: '', hidden: false, disabled: false, dataset: {},
      classList: {toggle() {}}, querySelectorAll: () => [], closest: () => null,
      addEventListener() {}
    });
    return nodes.get(id);
  }
  const calls = [];
  const pending = {data: 0, embeddings: 0};
  const peak = {data: 0, embeddings: 0};
  const context = vm.createContext({
    document: {
      getElementById: node, addEventListener() {},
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
  return {api, node, calls, peak, configureKey, translationEntry, storage};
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
