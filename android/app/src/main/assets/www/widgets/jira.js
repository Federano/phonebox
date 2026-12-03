import { API, PANEL_HEADERS, buzz, curPage, gotoSkillPage, h, haptic, pages, toast } from '../main.js';
import { W } from '../registry.js';

// ---------------------------------------------------------------- Federano "Chamados" (Jira)
// Your open Jira cases and the ones you worked on today, as the Chrome extension on the PC reads them every 5 minutes
// (read only, with the work Chrome's own login). Every update (a comment from the client, the team or you, public or
// internal, a status change, a new case) shows an alert with a sound over whatever screen is open. A tap opens the case
// in the work Chrome on the PC; "Abrir todos" opens today's cases there in a "MEET DIARIA" tab group.
// Data: GET /api/jira; buttons: POST /api/jira/open|daily.

const post = (path) => fetch(`${API}${path}`, { method: 'POST', cache: 'no-store', headers: PANEL_HEADERS }).then((r) => r.json()).catch(() => ({ ok: false, error: 'Sem conexão com o PC.' }));
const jiraPage = () => pages.find((p) => (p.widgets || []).some((w) => w.type === 'jira'));
const ls = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (_) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hm = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const ago = (t) => { const m = Math.round((Date.now() - Date.parse(t)) / 60000); return !(m >= 0) ? '' : m < 1 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} d`; };
const waiting = (t) => /aguardando (o )?cliente|waiting for (the )?customer/i.test(t.status || '');
// each status has its own colour: a fixed start from its name, moved on when another status of the list already has it
const TAG_COLORS = ['#ffb547', '#6fb6ff', '#8ee0a8', '#c59bff', '#ff7a90', '#5fd4d4', '#f2e05a', '#ff9a5c', '#9fa8ff', '#e98bd8', '#b5d86a', '#d4b08c'];
function tagColors(statuses) {
  const used = new Set(), out = {};
  // "aguardando cliente" keeps the yellow of its counter
  const wait = (st) => waiting({ status: st });
  for (const st of [...new Set(statuses)].sort((a, b) => wait(b) - wait(a) || a.localeCompare(b))) {
    let i = wait(st) ? 0 : [...st.toLowerCase()].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % TAG_COLORS.length;
    for (let k = 0; k < TAG_COLORS.length && used.has(i); k++) i = (i + 1) % TAG_COLORS.length;
    used.add(i); out[st] = TAG_COLORS[i];
  }
  return out;
}
// finished: ENCERRADO (SUP), CLOSED (OP), or Jira's own done category
const finished = (t) => t.cat === 'done' || /encerrad|closed|fechad|resolvid|conclu/i.test(t.status || '');
const stCls = (t) => finished(t) ? 'done' : waiting(t) ? 'wait' : t.cat === 'indeterminate' ? 'prog' : 'open';
const hot = (p) => /cr[ií]tic|highest|alt|high|urgent/i.test(p || '');

const KIND = {
  client: { label: 'Cliente comentou', color: '#ffb547', notes: [880, 1318] },
  team: { label: 'Equipe comentou', color: '#6fb6ff', notes: [660, 880] },
  mine: { label: 'Seu comentário', color: '#8ee0a8', notes: [784, 784] },
  private: { label: 'Nota interna', color: '#c59bff', notes: [523, 659] },
  status: { label: 'Status mudou', color: '#6fb6ff', notes: [587, 784] },
  new: { label: 'Novo chamado', color: '#ff2a4f', notes: [988, 1318] },
  update: { label: 'Chamado atualizado', color: '#6fb6ff', notes: [587, 784] },
  closed: { label: 'Chamado encerrado', color: '#8ee0a8', notes: [784, 988, 1318] },
};
const kindOf = (e) => e.kind === 'comment' ? (KIND[e.who] ? e.who : 'team') : e.kind === 'private' ? 'private' : KIND[e.kind] ? e.kind : 'update';
const ICO = {
  client: '<path d="M4 20a8 8 0 0 1 16 0"/><circle cx="12" cy="8" r="4"/>',
  team: '<circle cx="8" cy="9" r="3"/><circle cx="17" cy="9" r="3"/><path d="M2 20a6 6 0 0 1 12 0M12 20a6 6 0 0 1 10 0"/>',
  private: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  mine: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  status: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4"/>',
  new: '<path d="M12 5v14M5 12h14"/>',
  update: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4"/>',
  closed: '<path d="m5 12 5 5 9-10"/>',
};

// ---- shared data: one poll for the page and the alerts
let data = null;
const subs = new Set();
// a case has news until you open it: the update time you last saw, per case
let read = ls('federano.jiraRead', {});
const isNew = (t) => read[t.key] !== undefined && read[t.key] !== t.updated;
const markRead = (t) => { read[t.key] = t.updated; lsSet('federano.jiraRead', read); subs.forEach((f) => f()); };
async function load() {
  if (!jiraPage()) return;
  try {
    const r = await fetch(`${API}/jira`, { cache: 'no-store', headers: PANEL_HEADERS });
    if (!r.ok) return;
    data = await r.json();
  } catch (_) { return; }
  // cases seen for the first time are not news; later updates are
  for (const t of data.open || []) if (read[t.key] === undefined) read[t.key] = t.updated;
  lsSet('federano.jiraRead', read);
  subs.forEach((f) => f());
  alertNew();
}
setInterval(load, 10000);   // the PC is on the cable: asking often costs nothing, and an update shows at once
setTimeout(load, 3000);

// for the Início: the cases, news, colours, and a tap that opens one here (marked) and on the PC
let focusKey = null, focusTimer = 0;
export const jiraData = () => data;
export const jiraIsNew = (t) => isNew(t);
export const jiraFinished = (t) => finished(t);
export const jiraColors = (list) => tagColors(list.map((t) => t.status || ''));
export const onJira = (f) => { subs.add(f); load(); };
export const openChamados = () => { const p = jiraPage(); if (p) gotoSkillPage(p.id); };
export function focusCase(key) {
  focusKey = key; clearTimeout(focusTimer); focusTimer = setTimeout(() => { focusKey = null; subs.forEach((f) => f()); }, 8000);
  const p = jiraPage(); if (p) gotoSkillPage(p.id);
  openCase(key);
}
const openCase = async (key) => {
  haptic();
  const t = (data?.open || []).find((x) => x.key === key); if (t) markRead(t);
  const r = await post(`/jira/open?key=${encodeURIComponent(key)}`);
  toast(r.ok ? `Abrindo ${key} no Chrome do trabalho…` : r.error || 'Não consegui abrir o chamado.', r.ok ? '' : 'err');
};

// ---- the sound: two short notes, a different pair for each kind of update
let ac = null;
function chime(kind) {
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    KIND[kind].notes.forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), t0 = ac.currentTime + i * 0.16;
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.3, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.5);
      o.connect(g).connect(ac.destination); o.start(t0); o.stop(t0 + 0.55);
    });
  } catch (_) {}
}

// ---- the alert: a card in the middle of the screen over a dimmed background, 30 s on screen; "Lembrar de novo" brings it
// back in 5 minutes (the screen under it keeps running)
const SHOW_S = 30, LATER_MS = 5 * 60000;
let alerted = new Set(ls('federano.jiraAlerted', null) || []), first = !ls('federano.jiraAlerted', null), box = null, veil = null, timer = 0;
function alertNew() {
  const evs = (data?.events || []).filter((e) => e && e.id && !alerted.has(e.id));
  evs.forEach((e) => alerted.add(e.id));
  lsSet('federano.jiraAlerted', [...alerted].slice(-200));
  if (first) { first = false; return; }                   // the first look after installing: only remember
  if (!evs.length || document.body.classList.contains('night')) return;
  show(evs[evs.length - 1], evs.length - 1);
}
function show(e, more) {
  const kind = kindOf(e), k = KIND[kind];
  clearInterval(timer); box?.remove(); veil?.remove();
  const done = () => { clearInterval(timer); const b = box, v = veil; box = veil = null; b?.classList.add('out'); v?.classList.remove('in'); setTimeout(() => { b?.remove(); v?.remove(); }, 320); };
  veil = h('div', 'jr-veil'); veil.onclick = () => { haptic(); done(); };
  const ico = h('div', 'jr-ico'); ico.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[kind]}</svg>`;
  const tag = h('span', 'jr-tag' + (kind === 'private' ? ' priv' : ''), kind === 'private' ? 'Privado' : kind === 'closed' ? 'Resolvido' : e.kind === 'comment' ? 'Público' : 'Jira');
  const go = h('button', 'jr-btn go', 'Abrir no navegador'), later = h('button', 'jr-btn', 'Lembrar de novo'), ok = h('button', 'jr-btn', 'Ok, vi');
  go.onclick = () => { done(); focusCase(e.key); };
  later.onclick = () => { haptic(); done(); setTimeout(() => show(e, 0), LATER_MS); toast(`${e.key}: lembro de novo em 5 minutos.`); };
  ok.onclick = () => { haptic(); done(); };
  const bar = h('i'), left = h('div', 'jr-left');
  box = h('div', 'jr-alert', h('div', 'jr-top', ico, h('div', null, h('div', 'jr-who', k.label + (e.by ? ` · ${e.by}` : ''), tag), h('div', 'jr-key2', e.key))),
    h('div', 'jr-title', e.title || ''), h('div', 'jr-text', e.text || ''), h('div', 'jr-row', go, later, ok), h('div', 'jr-bar', bar), left,
    more > 0 ? h('span', 'jr-more', `+${more} novidades`) : '');
  box.style.setProperty('--who', k.color);
  box.setAttribute('role', 'alertdialog');
  document.body.append(veil, box);
  requestAnimationFrame(() => requestAnimationFrame(() => { veil?.classList.add('in'); box?.classList.add('in'); }));
  chime(kind); buzz('0,120,80,120');
  const start = Date.now();
  const tick = () => { const s = (Date.now() - start) / 1000; bar.style.transform = `scaleX(${Math.max(0, 1 - s / SHOW_S)})`; left.textContent = `some em ${Math.max(0, Math.ceil(SHOW_S - s))} s`; if (s >= SHOW_S) done(); };
  tick(); timer = setInterval(tick, 250);
}

W.jira = {
  bare: true, needs: [],
  create(box) {
    box.classList.add('w-jira');
    let filter = 'all', q = '', proj = '';   // proj: '' (both), 'SUP' or 'OP'
    const tagSel = new Set();
    const stats = h('div', 'jr-stats'), sync = h('div', 'jr-sync');
    const daily = h('button', 'jr-daily', 'MEET DIARIA');
    daily.onclick = async () => { haptic(); const r = await post('/jira/daily'); toast(r.ok ? `Abrindo ${r.count} chamados no grupo MEET DIARIA…` : r.error || 'Não consegui abrir.', r.ok ? '' : 'err'); };
    const fb = (f, label) => { const b = h('button', 'jr-f', label, h('b')); b.dataset.f = f; b.onclick = () => { haptic(); filter = f; tagSel.clear(); draw(); }; return b; };
    // the magnifier opens into a search field (number, title or client)
    const input = h('input'); input.type = 'search'; input.placeholder = 'Número, título ou cliente'; input.autocomplete = 'off'; input.setAttribute('aria-label', 'Procurar chamado');
    const lupa = h('button', 'jr-lupa'); lupa.setAttribute('aria-label', 'Procurar chamado');
    lupa.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
    const search = h('div', 'jr-search', lupa, input);
    lupa.onclick = () => { haptic(); const open = !search.classList.contains('open'); search.classList.toggle('open', open); if (open) input.focus(); else { input.value = ''; q = ''; draw(); } };
    input.oninput = () => { q = input.value; draw(); };
    const pill = h('div', 'jr-pill');
    const filters = h('div', 'jr-filters', pill, fb('all', 'TODOS'), fb('wait', 'AGUARDANDO CLIENTE'), fb('today', 'MEET DO DIA'), fb('done', 'FINALIZADOS'), fb('handled', 'TRATADOS'), search, daily);
    const tags = h('div', 'jr-tags');
    let groupOpening = false;
    const openAll = h('button', 'jr-openall'), groupLbl = h('span', 'jr-group-lbl');
    // an arrow folds the bar to just its count, and opens it again
    const hideBar = h('button', 'jr-group-hide'); hideBar.setAttribute('aria-label', 'Recolher');
    hideBar.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    let folded = false;
    hideBar.onclick = () => { haptic(); folded = !folded; draw(); };
    const groupbar = h('div', 'jr-groupbar', groupLbl, h('div', 'jr-group-act', openAll, hideBar)); groupbar.hidden = true;
    groupbar.setAttribute('aria-label', 'Abrir os chamados filtrados');
    const list = h('div', 'jr-list'), note = h('div', 'jr-note');
    box.append(h('div', 'jr-head', h('div', 'jr-h', h('h1', null, 'JIRA'), stats), sync), filters, tags, groupbar, note, list);
    let colors = {};
    const mark = (s, needle) => { const e = esc(s); if (!needle) return e; const i = String(s).toLowerCase().indexOf(needle); return i < 0 ? e : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + needle.length)) + '</mark>' + esc(s.slice(i + needle.length)); };
    const row = (t, past, needle) => {
      const r = h('button', 'jr-r' + (!past && isNew(t) ? ' new' : '') + (t.key === focusKey ? ' focus' : ''));
      const sub = past ? `${mark(t.client, needle)} · ${finished(t) ? 'encerrado' : 'atualizado'} ${filter === 'today' ? 'às ' + hm(t.updated) : ago(t.updated)}` : `${mark(t.client, needle)} · atualizado ${ago(t.updated)}`;
      r.innerHTML = `<div class="jr-key">${mark(t.key, needle)}</div><div class="jr-ttl"><b>${mark(t.title, needle)}</b><span>${sub}</span></div><div class="jr-st ${stCls(t)}" style="color:${colors[t.status] || ''}">${esc(t.status)}</div><div class="jr-pri">Prioridade<b class="${hot(t.pri) ? 'hi' : ''}">${esc(t.pri || '—')}</b></div>`;
      r.onclick = () => openCase(t.key);
      return r;
    };
    let drawGen = 0, lastView = '', lastAt = 0, lastNew = -1, popTag = '';
    const movePill = () => { const b = filters.querySelector('.jr-f.on'); if (!b) return; pill.style.left = b.offsetLeft + 'px'; pill.style.top = b.offsetTop + 'px'; pill.style.width = b.offsetWidth + 'px'; pill.style.height = b.offsetHeight + 'px'; };
    const bump = (el) => { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); };
    function draw() {
      if (!box.isConnected && box.dataset.drawn) { subs.delete(draw); return; }
      box.dataset.drawn = '1';
      if (focusKey) { filter = 'all'; tagSel.clear(); }   // a case tapped on the Início: show it among all
      // the board lists some finished cases (an OP CLOSED without a resolution date): they go to FINALIZADOS, not Todos
      const all = data?.open || [], open = all.filter((t) => !finished(t)), today = data?.today || [], handled = data?.handled || [];
      colors = tagColors([...all, ...today, ...handled].map((t) => t.status || ''));
      const nNew = open.filter(isNew).length, nWait = open.filter(waiting).length;
      stats.innerHTML = `<div><b>${open.length}</b><span>Em aberto</span></div><div class="wt"><b>${nWait}</b><span>Aguardando cliente</span></div><div class="hot"><b>${nNew}</b><span>Com novidade</span></div>`;
      if (lastNew >= 0 && nNew > lastNew) bump(stats.querySelector('.hot b'));   // 4. the "com novidade" counter jumps
      lastNew = nNew;
      const done = [...all.filter(finished), ...handled.filter((t) => finished(t) && !all.some((o) => o.key === t.key))];
      const counts = { today: today.length, done: done.length, handled: handled.length };
      filters.querySelectorAll('.jr-f').forEach((b) => { b.classList.toggle('on', b.dataset.f === filter); b.querySelector('b').textContent = counts[b.dataset.f] || ''; });
      daily.hidden = filter !== 'today' || !today.length;
      sync.replaceChildren(h('i', data?.stale || data?.error ? 'off' : ''), data?.at ? `Jira · Atualizado às ${hm(data.at)} · Na hora pelo Gmail` : 'Jira');
      if (data?.at && lastAt && data.at !== lastAt) bump(sync);   // 5. the green dot pings after a new Jira read
      lastAt = data?.at || 0;
      note.textContent = !data ? 'Carregando…'
        : data.error === 'none' ? 'Aguardando a primeira leitura do Jira. Se demorar, abra um chamado no Chrome do trabalho com a extensão do Federano.'
        : data.error === 'login' ? 'O Jira pediu login: entre no Jira no Chrome do trabalho.'
        : data.stale ? 'Sem notícias do Jira há mais de 5 minutos: o Chrome do trabalho está aberto?' : '';
      note.hidden = !note.textContent;
      const base0 = filter === 'today' ? today : filter === 'handled' ? handled : filter === 'done' ? done : open.filter((t) => filter === 'all' || waiting(t));
      if (filter !== 'done') proj = '';   // SUP / OP only matters among the finished ones
      const base = proj ? base0.filter((t) => t.key.startsWith(proj + '-')) : base0;
      // the tags of what this tab shows, with their counts: tap one or more to see only those
      const per = {}; base.forEach((t) => { per[t.status] = (per[t.status] || 0) + 1; });
      for (const s of [...tagSel]) if (!per[s]) tagSel.delete(s);
      // SUP or OP only (tap again: both)
      const pj = (p) => { const b = h('button', 'jr-proj' + (proj === p ? ' on' : ''), p); b.onclick = () => { haptic(); proj = proj === p ? '' : p; draw(); }; return b; };
      tags.replaceChildren(...(filter === 'done' ? [pj('SUP'), pj('OP')] : []), h('span', 'jr-tl', 'Tags'), ...Object.keys(per).sort().map((s) => {
        const b = h('button', 'jr-tag2' + (tagSel.has(s) ? ' on' : ''), s, h('i', null, String(per[s])));
        b.style.color = colors[s] || ''; b.setAttribute('aria-pressed', String(tagSel.has(s)));
        if (s === popTag) { b.classList.add('pop'); popTag = ''; }   // 3. the tapped tag hops
        b.onclick = () => { haptic(); tagSel.has(s) ? tagSel.delete(s) : tagSel.add(s); popTag = s; draw(); };
        return b;
      }), ...(tagSel.size ? [Object.assign(h('button', 'jr-clear', 'limpar'), { onclick: () => { haptic(); tagSel.clear(); draw(); } })] : []));
      const needle = q.trim().toLowerCase();
      const shown = base.filter((t) => (!tagSel.size || tagSel.has(t.status)) && (!needle || `${t.key} ${t.title} ${t.client}`.toLowerCase().includes(needle)));
      // "abrir todos os filtrados": when a tag, a search or SUP/OP narrows the list, one button opens exactly what is listed
      const narrowed = tagSel.size || needle || proj;
      groupbar.hidden = !narrowed || !shown.length;
      groupbar.classList.toggle('folded', folded);
      hideBar.setAttribute('aria-label', folded ? 'Abrir' : 'Recolher'); hideBar.setAttribute('aria-expanded', String(!folded));
      if (!groupbar.hidden) {
        const name = [...tagSel].join(' + ') || (needle ? `Busca: ${q.trim()}` : '') || proj || 'JIRA';
        const n = Math.min(60, shown.length);
        openAll.textContent = `Abrir ${n === 1 ? 'o chamado' : `os ${n} chamados`} no Chrome do trabalho`;
        openAll.disabled = groupOpening;
        openAll.onclick = async () => {
          if (groupOpening) return;
          haptic(); groupOpening = true; draw();
          try {
            const r = await post(`/jira/many?keys=${encodeURIComponent(shown.slice(0, 60).map((t) => t.key).join(','))}&name=${encodeURIComponent(name)}`);
            toast(r.ok ? `Abrindo ${r.count} chamados no grupo "${name}"…` : r.error || 'Não consegui abrir.', r.ok ? '' : 'err');
          } finally { groupOpening = false; draw(); }
        };
        groupLbl.textContent = `${shown.length} ${shown.length === 1 ? 'chamado filtrado' : 'chamados filtrados'}${shown.length > 60 ? ' · abre os 60 primeiros' : ''}`;
      }
      // the first rows now, the rest in the next frame: a 200-case tab does not freeze the screen
      const past = filter === 'today' || filter === 'handled' || filter === 'done';
      list.replaceChildren(...shown.slice(0, 30).map((t) => row(t, past, needle)));
      const gen = ++drawGen;
      if (shown.length > 30) requestAnimationFrame(() => { if (gen === drawGen) list.append(...shown.slice(30).map((t) => row(t, past, needle))); });
      const view = [filter, [...tagSel].join(','), needle, proj].join('|');
      if (view !== lastView) [...list.children].slice(0, 14).forEach((el, i) => { el.style.setProperty('--i', i); el.classList.add('enter'); });
      lastView = view;
      requestAnimationFrame(movePill);
      list.querySelector('.focus')?.scrollIntoView({ block: 'nearest' });
      if (data && !data.error && !shown.length) list.append(h('div', 'jr-empty', needle ? `Nenhum chamado com “${q}”.` : tagSel.size ? 'Nenhum chamado com essas tags.' : filter === 'today' ? 'Nenhum chamado mexido hoje.' : filter === 'done' ? 'Nenhum chamado finalizado na lista (ela chega na próxima leitura do Jira).' : filter === 'handled' ? 'A lista de tratados chega na próxima leitura do Jira (até 5 minutos).' : 'Nada aqui.'));
    }
    subs.add(draw); draw(); load();
    return { update() {} };
  },
};
