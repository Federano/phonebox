// Federano extension, background: every 5 minutes reads your Jira cases (READ ONLY, with the login this Chrome already
// has) and hands them to the Federano agent on this PC (127.0.0.1). Nothing is written to Jira, nothing goes elsewhere.
// Loaded by background.js (importScripts).
// a new e-mail in Gmail (gmail.js) reads Jira at once; besides that, a look every 2 minutes (light on the Jira server)
const JIRA_EVERY_MIN = 2;
const TODAY_EVERY_MS = 5 * 60000;   // the 'Atualizados hoje' list changes slowly: read it every 5 minutes
const JIRA_FIELDS = 'summary,status,priority,updated,reporter';

const jiraSite = async () => (await chrome.storage.local.get('jiraSite')).jiraSite || null;

// Jira Cloud (*.atlassian.net) or your company's own Jira server (jira.polibrasnet.com.br): the REST API v2 is on both
const JIRA_SITE_RX = /^https:\/\/([a-z0-9-]+\.atlassian\.net|jira\.polibrasnet\.com\.br)$/;
// a person on Cloud (accountId) or on a server (key / name)
const who = (u) => u?.accountId || u?.key || u?.name || '';

// Atlassian's rich text (ADF, Cloud v3) -> plain text, for the alert's excerpt (v2 already gives text)
const adfText = (n) => !n ? '' : typeof n === 'string' ? n : n.text || (Array.isArray(n.content) ? n.content.map(adfText).join(n.type === 'doc' ? ' ' : '') : '');

// a read straight from here; if the Jira refuses it (its login cookie only goes with its own pages), the same read
// is made by an open Jira tab (jira.js), as the page itself
async function jget(site, path) {
  const r = await fetch(site + path, { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } });
  if (r.ok) return r.json();
  if (r.status === 401 || r.status === 403) {
    const [tab] = await chrome.tabs.query({ url: site + '/*' }).catch(() => []);
    if (tab) {
      const a = await chrome.tabs.sendMessage(tab.id, { type: 'federano-jira-get', path }).catch(() => null);
      if (a && a.ok) return a.json;
      if (a) throw Object.assign(new Error('jira ' + a.status), { status: a.status });
    }
  }
  throw Object.assign(new Error('jira ' + r.status), { status: r.status });
}
async function search(site, jql, max = 50) {
  const q = `jql=${encodeURIComponent(jql)}&fields=${JIRA_FIELDS}&maxResults=${max}`;
  if (!site.endsWith('.atlassian.net')) return (await jget(site, `/rest/api/2/search?${q}`)).issues || [];   // a server: v2 only
  try { return (await jget(site, `/rest/api/3/search/jql?${q}`)).issues || []; }
  catch (_) { return (await jget(site, `/rest/api/2/search?${q}`)).issues || []; }   // servers (and the relay) only have v2
}
const slim = (i) => ({
  key: i.key, title: i.fields?.summary || '', status: i.fields?.status?.name || '',
  cat: i.fields?.status?.statusCategory?.key || '', pri: i.fields?.priority?.name || '',
  updated: i.fields?.updated || '', reporter: who(i.fields?.reporter), client: i.fields?.reporter?.displayName || '',
});
// finished: ENCERRADO (SUP), CLOSED (OP), or Jira's own done category
const finished = (t) => t.cat === 'done' || /encerrad|closed|fechad|resolvid|conclu/i.test(t.status || '');
const day = () => { const d = new Date(); return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };

async function pollJira() {
  const site = await jiraSite();
  if (!site) return;
  let report;
  try {
    let { jiraMe: me } = await chrome.storage.local.get('jiraMe');
    if (!me || me.site !== site) { me = { site, ...(await jget(site, '/rest/api/2/myself')) }; await chrome.storage.local.set({ jiraMe: me }); }
    // the same cases as Fernando's board: OP and SUP, not resolved, his, newest first
    const open = (await search(site, 'project in (OP, SUP) AND resolutiondate is EMPTY AND assignee = currentUser() ORDER BY created DESC, updated ASC')).map(slim);
    let { jiraToday } = await chrome.storage.local.get('jiraToday');
    let today = jiraToday?.list || [];
    if (!jiraToday?.handled || jiraToday.site !== site || jiraToday.day !== day() || Date.now() - jiraToday.at > TODAY_EVERY_MS) {
      try { today = (await search(site, `issuekey in updatedBy(currentUser(), "${day()}") ORDER BY updated DESC`)).map(slim); }
      catch (_) { today = (await search(site, 'assignee = currentUser() AND updated >= startOfDay() ORDER BY updated DESC')).map(slim); }
      // every OP and SUP you ever had (open or closed), newest first: the "Tratados" tab
      let handled = [];
      try { handled = (await search(site, 'project in (OP, SUP) AND assignee was currentUser() ORDER BY updated DESC', 200)).map(slim); } catch (_) {}
      await chrome.storage.local.set({ jiraToday: { site, day: day(), at: Date.now(), list: today, handled } });
      jiraToday = { handled };
    }
    const handled = jiraToday?.handled || [];
    // what changed since the last look: one event per case (its newest comment, or a status change)
    const { jiraSeen } = await chrome.storage.local.get('jiraSeen');
    const seen = jiraSeen || null, next = {}, events = [];
    for (const t of open) {
      next[t.key] = { u: t.updated, s: t.status };
      if (!seen) continue;                                   // first look: only remember
      const was = seen[t.key];
      if (was && was.u === t.updated) continue;
      const ev = { id: t.key + '|' + t.updated, key: t.key, title: t.title, at: t.updated, kind: 'update', who: 'team', text: 'Chamado atualizado' };
      if (!was) { ev.kind = 'new'; ev.text = `Novo chamado de ${t.client || 'cliente'}`; ev.who = 'client'; }
      try {
        // the newest comment: ask how many there are, then for the last one (works on Cloud and on servers)
        const base = `/rest/api/2/issue/${encodeURIComponent(t.key)}/comment`;
        const total = (await jget(site, `${base}?maxResults=0`)).total || 0;
        const c = total ? (await jget(site, `${base}?startAt=${total - 1}&maxResults=1&expand=properties`)).comments?.[0] : null;
        if (c && Math.abs(Date.parse(c.updated || c.created) - Date.parse(t.updated)) < 120000) {
          const internal = (c.properties || []).some((p) => p.key === 'sd.public.comment' && p.value?.internal === true) || c.jsdPublic === false;
          ev.kind = internal ? 'private' : 'comment';
          ev.who = who(c.author) === who(me) ? 'mine' : who(c.author) === t.reporter ? 'client' : 'team';
          ev.by = c.author?.displayName || '';
          ev.text = adfText(c.body).replace(/\s+/g, ' ').trim().slice(0, 240);
        } else if (was && was.s !== t.status) {
          if (finished(t)) { ev.kind = 'closed'; ev.text = `Encerrado · ${t.status}`; }
          else { ev.kind = 'status'; ev.text = `Status: ${was.s} → ${t.status}`; }
        }
      } catch (_) {}
      events.push(ev);
    }
    // a case that left your open list: closed (an alert, "encerrado") or handed to someone else (no alert)
    for (const key of Object.keys(seen || {})) {
      if (next[key]) continue;
      try {
        const i = await jget(site, `/rest/api/2/issue/${encodeURIComponent(key)}?fields=${JIRA_FIELDS},resolution`);
        const t = slim(i);
        // A closed/reassigned case leaves open, but can still be in a five-minute cache. Keep its last read there.
        for (const list of [today, handled]) {
          const index = list.findIndex((cached) => cached.key === t.key);
          if (index >= 0) list[index] = t;
        }
        if (finished(t) || i.fields?.resolution) {
          if (!handled.some((cached) => cached.key === t.key)) handled.unshift(t);
          events.push({ id: key + '|closed|' + t.updated, key, title: t.title, at: t.updated, kind: 'closed', who: 'team', text: `Encerrado · ${i.fields?.resolution?.name || t.status}` });
        }
      } catch (_) {}
    }
    // Refresh versions in cached memberships with the live board, preserving the query's membership and order.
    const latest = new Map();
    for (const t of [...open, ...today, ...handled]) {
      const previous = latest.get(t.key);
      if (!previous || (Date.parse(t.updated) || 0) > (Date.parse(previous.updated) || 0)) latest.set(t.key, t);
    }
    for (const list of [open, today, handled]) for (let i = 0; i < list.length; i++) list[i] = latest.get(list[i].key);
    const cached = (await chrome.storage.local.get('jiraToday')).jiraToday;
    await chrome.storage.local.set({ jiraSeen: next, jiraToday: { ...cached, list: today, handled } });
    report = { ok: true, site, me: me.displayName || '', open, today, handled, events };
  } catch (e) {
    report = { ok: false, site, error: e.status === 401 || e.status === 403 ? 'login' : 'erro' };
  }
  try {
    await fetch(`${AGENT}/jira/report`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(report) });
  } catch (_) {}
}

// Cases opened by the agent share a named group per window (daily meeting or the selected current situation).
let grouping = Promise.resolve();
function addToGroup(tab, title) {
  grouping = grouping.then(async () => {
    const [g] = await chrome.tabGroups.query({ windowId: tab.windowId, title });
    const id = await chrome.tabs.group(g ? { groupId: g.id, tabIds: [tab.id] } : { tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
    if (!g) await chrome.tabGroups.update(id, { title, color: 'red' });
  }).catch(() => {});
}

// Gmail got a new e-mail (Jira writes one for every change): read Jira now, at most once every 10 s
let lastNow = 0;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'federano-jira-now' || Date.now() - lastNow < 10000) return false;
  lastNow = Date.now();
  setTimeout(pollJira, 3000);   // Jira writes the e-mail right after the change: the change is there by now
  return false;
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'federano-jira-site' || !JIRA_SITE_RX.test(msg.site || '')) return false;
  jiraSite().then((had) => { if (had !== msg.site) chrome.storage.local.set({ jiraSite: msg.site, jiraSeen: null }).then(pollJira); });
  if (sender.tab) {
    try {
      const url = new URL(sender.tab.url);
      const tag = new URLSearchParams(url.hash.slice(1)).get('federano-tag');
      if (url.origin === msg.site && /^\/browse\/[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/.test(url.pathname)) {
        if (msg.daily && url.hash === '#federano-daily') addToGroup(sender.tab, 'MEET DIARIA');
        else if (msg.group === tag && tag?.trim() && tag.length <= 120 && !/[\x00-\x1f\x7f]/.test(tag)) addToGroup(sender.tab, tag);
      }
    } catch (_) {}
  }
  return false;
});
// the worker restarts often: create the alarm only once (re-creating it would reset the 5 minutes)
chrome.alarms.get('federano-jira').then((a) => a?.periodInMinutes === JIRA_EVERY_MIN || chrome.alarms.create('federano-jira', { periodInMinutes: JIRA_EVERY_MIN, delayInMinutes: 0.1 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'federano-jira') pollJira(); });
