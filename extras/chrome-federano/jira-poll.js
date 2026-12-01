// Federano extension, background: every 5 minutes reads your Jira cases (READ ONLY, with the login this Chrome already
// has) and hands them to the Federano agent on this PC (127.0.0.1). Nothing is written to Jira, nothing goes elsewhere.
// Loaded by background.js (importScripts).
const JIRA_EVERY_MIN = 5;
const JIRA_FIELDS = 'summary,status,priority,updated,reporter';

const jiraSite = async () => (await chrome.storage.local.get('jiraSite')).jiraSite || null;

// Atlassian's rich text (ADF) -> plain text, for the alert's excerpt
const adfText = (n) => !n ? '' : typeof n === 'string' ? n : n.text || (Array.isArray(n.content) ? n.content.map(adfText).join(n.type === 'doc' ? ' ' : '') : '');

async function jget(site, path) {
  const r = await fetch(site + path, { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!r.ok) throw Object.assign(new Error('jira ' + r.status), { status: r.status });
  return r.json();
}
async function search(site, jql) {
  const q = `jql=${encodeURIComponent(jql)}&fields=${JIRA_FIELDS}&maxResults=50`;
  try { return (await jget(site, `/rest/api/3/search/jql?${q}`)).issues || []; }
  catch (e) { if (e.status === 401 || e.status === 403) throw e; return (await jget(site, `/rest/api/2/search?${q}`)).issues || []; }
}
const slim = (i) => ({
  key: i.key, title: i.fields?.summary || '', status: i.fields?.status?.name || '',
  cat: i.fields?.status?.statusCategory?.key || '', pri: i.fields?.priority?.name || '',
  updated: i.fields?.updated || '', reporter: i.fields?.reporter?.accountId || '', client: i.fields?.reporter?.displayName || '',
});
const day = () => { const d = new Date(); return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };

async function pollJira() {
  const site = await jiraSite();
  if (!site) return;
  let report;
  try {
    const me = await jget(site, '/rest/api/3/myself');
    const open = (await search(site, 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC')).map(slim);
    let today = [];
    try { today = (await search(site, `issuekey in updatedBy(currentUser(), "${day()}") ORDER BY updated DESC`)).map(slim); }
    catch (_) { today = (await search(site, 'assignee = currentUser() AND updated >= startOfDay() ORDER BY updated DESC')).map(slim); }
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
        const c = (await jget(site, `/rest/api/3/issue/${encodeURIComponent(t.key)}/comment?orderBy=-created&maxResults=1&expand=properties`)).comments?.[0];
        if (c && Math.abs(Date.parse(c.updated || c.created) - Date.parse(t.updated)) < 120000) {
          const internal = (c.properties || []).some((p) => p.key === 'sd.public.comment' && p.value?.internal === true) || c.jsdPublic === false;
          ev.kind = internal ? 'private' : 'comment';
          ev.who = c.author?.accountId === me.accountId ? 'mine' : c.author?.accountId === t.reporter ? 'client' : 'team';
          ev.by = c.author?.displayName || '';
          ev.text = adfText(c.body).replace(/\s+/g, ' ').trim().slice(0, 240);
        } else if (was && was.s !== t.status) { ev.kind = 'status'; ev.text = `Status: ${was.s} → ${t.status}`; }
      } catch (_) {}
      events.push(ev);
    }
    // a case that left your open list (closed or handed over) is not an alert
    await chrome.storage.local.set({ jiraSeen: next });
    report = { ok: true, site, me: me.displayName || '', open, today, events };
  } catch (e) {
    report = { ok: false, site, error: e.status === 401 || e.status === 403 ? 'login' : 'erro' };
  }
  try {
    await fetch(`${AGENT}/jira/report`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) });
  } catch (_) {}
}

// the daily meeting: cases opened by the agent with "#federano-daily" go into one "MEET DIARIA" group per window
let grouping = Promise.resolve();
function addToDaily(tab) {
  grouping = grouping.then(async () => {
    const [g] = await chrome.tabGroups.query({ windowId: tab.windowId, title: 'MEET DIARIA' });
    const id = await chrome.tabs.group(g ? { groupId: g.id, tabIds: [tab.id] } : { tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
    if (!g) await chrome.tabGroups.update(id, { title: 'MEET DIARIA', color: 'red' });
  }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'federano-jira-site' || !/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(msg.site || '')) return false;
  jiraSite().then((had) => { if (had !== msg.site) chrome.storage.local.set({ jiraSite: msg.site, jiraSeen: null }).then(pollJira); });
  if (msg.daily && sender.tab) addToDaily(sender.tab);
  return false;
});
// the worker restarts often: create the alarm only once (re-creating it would reset the 5 minutes)
chrome.alarms.get('federano-jira').then((a) => a || chrome.alarms.create('federano-jira', { periodInMinutes: JIRA_EVERY_MIN, delayInMinutes: 0.1 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'federano-jira') pollJira(); });
