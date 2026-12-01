const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const site = 'https://jira.polibrasnet.com.br';
const source = fs.readFileSync(path.join(__dirname, '../../extras/chrome-federano/jira-poll.js'), 'utf8');
const issue = (key, status, updated, cat = 'indeterminate') => ({ key, fields: {
  summary: key, status: { name: status, statusCategory: { key: cat } }, updated,
} });
const slim = (i) => ({ key: i.key, title: i.key, status: i.fields.status.name, cat: i.fields.status.statusCategory.key, updated: i.fields.updated });

function worker({ open = [], cached = [], seen = null, departed = {} } = {}) {
  const d = new Date(), day = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  const state = { jiraSite: site, jiraMe: { site, key: 'me' }, jiraSeen: seen,
    jiraToday: { site, day, at: Date.now(), list: cached, handled: cached } };
  const reports = [], listeners = [], groups = [], moves = [], calls = [];
  let nextId = 1;
  const ctx = vm.createContext({ URL, URLSearchParams, Date, Map, setTimeout() {}, AGENT: 'http://127.0.0.1:8775/api',
    chrome: {
      storage: { local: { get: async (key) => structuredClone({ [key]: state[key] }), set: async (data) => Object.assign(state, structuredClone(data)) } },
      alarms: { get: async () => ({ periodInMinutes: 2 }), create() {}, onAlarm: { addListener() {} } },
      runtime: { onMessage: { addListener(fn) { listeners.push(fn); } } },
      tabs: { async group(opts) { const id = opts.groupId || nextId++; moves.push({ ...opts, id }); return id; } },
      tabGroups: { async query(q) { return groups.filter((g) => g.windowId === q.windowId && g.title === q.title); },
        async update(id, props) { const move = moves.find((m) => m.id === id); groups.push({ id, windowId: move.createProperties.windowId, ...props }); } },
    },
    async fetch(url, options) {
      calls.push(url);
      if (url.endsWith('/jira/report')) { reports.push(JSON.parse(options.body)); return { ok: true }; }
      const u = new URL(url);
      if (u.pathname.endsWith('/search')) return { ok: true, json: async () => ({ issues: open }) };
      const key = u.pathname.split('/').pop();
      if (departed[key]) return { ok: true, json: async () => departed[key] };
      throw new Error(`Unexpected request: ${url}`);
    },
  });
  vm.runInContext(source, ctx);
  return { state, reports, groups, moves, calls,
    poll: () => vm.runInContext('pollJira()', ctx),
    async announce(group, tabId, windowId = 1, url = `${site}/browse/SUP-${tabId}#federano-tag=${encodeURIComponent(group)}`) {
      const msg = { type: 'federano-jira-site', site, group, daily: group === 'MEET DIARIA' };
      for (const listen of listeners) listen(msg, { tab: { id: tabId, windowId, url } });
      await vm.runInContext('grouping', ctx);
    },
  };
}

test('PRODUTO → MEET: live status replaces old copies in both cached memberships', async () => {
  const fresh = issue('SUP-10', 'AGUARDANDO MEET', '2026-12-01T18:00:00Z');
  const w = worker({ open: [fresh], cached: [slim(issue('SUP-10', 'AGUARDANDO PRODUTO', '2026-12-01T17:00:00Z'))] });
  await w.poll();
  const report = w.reports[0];
  assert.equal(report.ok, true);
  for (const list of [report.open, report.today, report.handled, w.state.jiraToday.list, w.state.jiraToday.handled]) {
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'AGUARDANDO MEET');
  }
  assert.equal(w.calls.filter((url) => url.includes('/search?')).length, 1); // cache membership did not trigger another query
});

test('a more recent cached version wins when it was read after the board query', async () => {
  const w = worker({ open: [issue('SUP-10', 'AGUARDANDO PRODUTO', '2026-12-01T17:00:00Z')],
    cached: [slim(issue('SUP-10', 'AGUARDANDO MEET', '2026-12-01T18:00:00Z'))] });
  await w.poll();
  assert.equal(w.reports[0].open[0].status, 'AGUARDANDO MEET');
});

test('a closed case leaves open, refreshes the cache and stays closed on the next poll', async () => {
  const w = worker({ cached: [slim(issue('SUP-10', 'AGUARDANDO PRODUTO', '2026-12-01T17:00:00Z'))],
    seen: { 'SUP-10': { u: '2026-12-01T17:00:00Z', s: 'AGUARDANDO PRODUTO' } },
    departed: { 'SUP-10': issue('SUP-10', 'ENCERRADO', '2026-12-01T18:00:00Z', 'done') } });
  await w.poll(); await w.poll();
  for (const r of w.reports) {
    assert.equal(r.open.length, 0);
    assert.equal(r.today[0].status, 'ENCERRADO');
    assert.equal(r.handled[0].status, 'ENCERRADO');
  }
  assert.equal(w.reports[0].events[0].kind, 'closed');
  assert.equal(w.reports[1].events.length, 0);
});

test('same named group is reused, with distinct groups for another tag and window', async () => {
  const w = worker();
  await Promise.all([w.announce('AGUARDANDO PRODUTO', 1), w.announce('AGUARDANDO PRODUTO', 2)]);
  await w.announce('AGUARDANDO MEET', 3);
  await w.announce('AGUARDANDO PRODUTO', 4, 2);
  assert.equal(w.groups.length, 3);
  assert.equal(w.moves[0].id, w.moves[1].id);
  assert.equal(w.groups[0].title, 'AGUARDANDO PRODUTO');
  assert.notEqual(w.moves[2].id, w.moves[0].id);
  assert.notEqual(w.moves[3].id, w.moves[0].id);
});

test('daily meeting grouping remains compatible', async () => {
  const w = worker();
  await w.announce('MEET DIARIA', 1, 1, `${site}/browse/SUP-1#federano-daily`);
  assert.equal(w.groups[0].title, 'MEET DIARIA');
});

test('group marker must match the same Jira origin, case URL and valid title', async () => {
  const w = worker();
  await w.announce('AGUARDANDO PRODUTO', 1, 1, 'https://example.com/browse/SUP-1#federano-tag=AGUARDANDO%20PRODUTO');
  await w.announce('AGUARDANDO PRODUTO', 2, 1, `${site}/browse/SUP-2#federano-tag=OUTRA`);
  await w.announce('x\ny', 3);
  await w.announce('a'.repeat(121), 4);
  await w.announce('AGUARDANDO PRODUTO', 5, 1, `${site}/plugins/servlet#federano-tag=AGUARDANDO%20PRODUTO`);
  assert.equal(w.groups.length, 0);
});

test('content script announces tag names with accents and hash-only navigation', () => {
  const sent = [], events = {};
  const location = { origin: site, hash: '#federano-tag=REVIS%C3%83O%20%26%20QA' };
  const ctx = vm.createContext({ location, URLSearchParams,
    window: { addEventListener: (type, fn) => { events[type] = fn; } },
    chrome: { runtime: { sendMessage: (msg) => sent.push(msg), onMessage: { addListener() {} } } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../extras/chrome-federano/jira.js'), 'utf8'), ctx);
  assert.equal(sent[0].group, 'REVISÃO & QA');
  location.hash = '#federano-daily'; events.hashchange();
  assert.equal(sent[1].daily, true);
  assert.equal(sent[1].group, null);
});
