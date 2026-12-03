import { D, api, cfg, emit, h, haptic, online } from '../main.js';
import { W } from '../registry.js';
import { shortcutAppIcon, shortcutIconSvg } from '../shortcut-icons.js';

const NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const ICONS = { claude: 'claude', codex: 'chatgpt' };
// the agent's messages, in Portuguese
const PT = {
  'Not signed in to Claude Code': 'O Claude Code não está conectado neste PC: rode "claude" no terminal e entre na conta.',
  'No quota data in recent sessions': 'O Codex não informou limites nas sessões recentes (eles aparecem depois de usar o Codex).',
  'Credits not enabled': 'Créditos não ativados',
};
const value = (n) => typeof n === 'number' && Number.isFinite(n);
const number = (n) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const duration = (ms) => {
  const minutes = Math.max(0, Math.ceil(ms / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${Math.floor(hours / 24)} d${hours % 24 ? ` ${hours % 24} h` : ''}`;
};
const age = (at) => !value(at) || at <= 0 ? 'Sem leitura registrada' : Date.now() - at < 60000
  ? 'Leitura há menos de 1 min' : `Última leitura há ${duration(Date.now() - at)}`;

// Only the supplied window duration or an explicit provider label identifies a period.
function period(limit) {
  if (value(limit.windowSec) && limit.windowSec > 0) return limit.windowSec <= 86400 ? 'short' : 'long';
  const label = String(limit.label || '');
  if (/week|month|seman|mensal|di[áa]ri|daily/i.test(label)) return 'long';
  if (/session|sess[ãa]o|hour|\b\d+\s*h\b/i.test(label)) return 'short';
  return 'other';
}

function resetText(limit) {
  if (value(limit.resetsAt) && limit.resetsAt > 0) {
    return limit.resetsAt > Date.now() ? `Em ${duration(limit.resetsAt - Date.now())}` : 'Aguardando nova leitura';
  }
  return limit.resetDescription || 'Não informada';
}

function track(limit) {
  const known = value(limit?.percent) && limit.percent >= 0;
  const el = h('div', 'qb-track', h('i'));
  el.classList.toggle('qb-track-empty', !known);
  if (known) {
    el.firstChild.style.width = `${Math.min(100, limit.percent)}%`;
    el.setAttribute('role', 'progressbar');
    el.setAttribute('aria-label', `${limit.label || 'Limite'}: uso`);
    el.setAttribute('aria-valuemin', '0'); el.setAttribute('aria-valuemax', '100');
    el.setAttribute('aria-valuenow', String(Math.min(100, limit.percent)));
    el.setAttribute('aria-valuetext', `${number(limit.percent)}% usado`);
  } else el.setAttribute('aria-hidden', 'true');
  return el;
}

function row(label, content, cls = '') {
  return h('div', `qb-line ${cls}`, h('span', null, label), h('b', null, content));
}

// the agent's window names, in Portuguese: "5-hour session", "Weekly · Opus", "3-day"...
const ptLabel = (l) => !l ? '' : String(l).replace(/^5-hour session/, 'Sessão de 5 horas').replace(/^Weekly/, 'Semanal')
  .replace(/^(\d+)-hour$/, (_, n) => `${n} horas`).replace(/^(\d+)-day$/, (_, n) => `${n} dias`);
function windowCard(limit, kind, hero = false) {
  const known = value(limit?.percent) && limit.percent >= 0;
  const section = h('section', `qb-window${hero ? ' qb-window-hero' : ''}`);
  section.dataset.period = kind;
  const label = ptLabel(limit?.label) || (kind === 'short' ? 'Janela curta' : 'Janela longa');
  section.append(h('div', 'qb-label', label));
  if (hero) section.append(h('div', `qb-value${known ? '' : ' qb-value-empty'}`,
    known ? `${number(limit.percent)}%` : '—', h('small', null, known ? 'usado' : 'sem leitura')));
  else section.append(row(kind === 'long' ? 'Janela longa' : kind === 'short' ? 'Janela curta' : 'Limite informado', known ? `${number(limit.percent)}% usado` : 'Dados indisponíveis'));
  section.append(track(limit));
  if (known) section.append(row('Disponível', `${number(Math.max(0, 100 - limit.percent))}%`));
  if (limit) section.append(row('Renovação', resetText(limit)));
  else section.append(h('p', 'qb-unavailable', 'Dados indisponíveis'));
  if (limit?.severity === 'critical' || (known && limit.percent >= 95)) section.classList.add('qb-critical');
  else if (limit?.severity === 'warning' || (known && limit.percent >= 80)) section.classList.add('qb-warning');
  return section;
}

function localSession(codex) {
  if (!codex) return null;
  const details = h('details', 'qb-session', h('summary', null, 'Sessão local do Codex'));
  const body = h('div', 'qb-session-body');
  if (codex.model) body.append(row('Modelo', codex.model));
  if (codex.effort) body.append(row('Esforço', codex.effort));
  for (const [key, label] of [['totalTokens', 'Tokens da sessão'], ['totalInput', 'Entrada'], ['totalOutput', 'Saída'],
    ['totalCached', 'Entrada em cache'], ['totalReasoning', 'Raciocínio'], ['lastInput', 'Última entrada'], ['lastOutput', 'Última saída'], ['contextWindow', 'Janela de contexto']]) {
    if (value(codex[key])) body.append(row(label, number(codex[key])));
  }
  if (!body.childElementCount) return null;
  details.append(body);
  return details;
}

function providerCard(provider) {
  const card = h('article', 'qb-card'); card.dataset.provider = provider.id;
  const logo = h('span', 'qb-provider-icon'); logo.setAttribute('aria-hidden', 'true');
  logo.innerHTML = ICONS[provider.id] ? shortcutIconSvg(shortcutAppIcon({ icon: 'app:' + ICONS[provider.id] })) : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/></svg>';
  const description = [provider.plan, provider.source && `Fonte: ${provider.source}`].filter(Boolean).join(' · ');
  card.append(h('div', 'qb-provider-head', logo,
    h('div', null, h('h3', null, provider.name || NAMES[provider.id] || provider.id), h('p', null, description || 'Sem leitura disponível'))));
  const limits = (Array.isArray(provider.limits) ? provider.limits : []).filter((limit) => limit && typeof limit === 'object');
  if (!limits.length && !provider.codex) {
    card.classList.add('qb-card-empty');
    card.append(h('p', 'qb-unavailable', 'Sem leitura de limites agora.'));
    if (provider.extra) card.append(h('p', 'qb-extra', PT[provider.extra] || provider.extra));
    if (provider.error) card.append(h('p', 'qb-error', PT[provider.error] || provider.error));
    card.append(h('div', 'qb-provider-foot', age(provider.updatedAt)));
    return card;
  }
  const short = limits.filter((l) => period(l) === 'short').sort((a, b) => (a.windowSec || Infinity) - (b.windowSec || Infinity));
  const long = limits.filter((l) => period(l) === 'long').sort((a, b) => (a.windowSec || Infinity) - (b.windowSec || Infinity));
  const other = limits.filter((l) => period(l) === 'other');
  card.append(windowCard(short[0], 'short', true));
  for (const limit of short.slice(1)) card.append(windowCard(limit, 'short'));
  if (long.length) for (const limit of long) card.append(windowCard(limit, 'long'));
  else card.append(windowCard(null, 'long'));
  for (const limit of other) card.append(windowCard(limit, 'other'));
  const session = localSession(provider.codex);
  if (session) card.append(session);
  if (provider.extra) card.append(h('p', 'qb-extra', PT[provider.extra] || provider.extra));
  if (provider.error) card.append(h('p', 'qb-error', PT[provider.error] || provider.error));
  card.append(h('div', 'qb-provider-foot', age(provider.updatedAt)));
  return card;
}

function overviewCard(overview) {
  const card = h('article', 'qb-card qb-overview', h('div', 'qb-label', 'Visão geral de custos'));
  const money = (n, currency) => {
    if (!value(n)) return 'Dados indisponíveis';
    try { return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: currency || 'USD' }).format(n); }
    catch (_) { return `${currency || 'USD'} ${number(n)}`; }
  };
  card.append(row('Custo estimado pelo agente', money(overview.totalCost, overview.currencyCode)));
  if (value(overview.totalTokens)) card.append(row('Tokens registrados', number(overview.totalTokens)));
  if (value(overview.windowDays)) card.append(row('Período informado', `${number(overview.windowDays)} dias`));
  for (const item of Array.isArray(overview.subscriptions) ? overview.subscriptions : []) card.append(row(item.name || 'Serviço', money(item.cost, item.currencyCode || overview.currencyCode)));
  for (const item of Array.isArray(overview.topModels) ? overview.topModels : []) card.append(row(item.modelName || item.name || 'Modelo', money(item.cost, item.currencyCode || overview.currencyCode)));
  card.append(h('div', 'qb-provider-foot', age(overview.updatedAt)));
  return card;
}

// Keep the original widget types and data collectors. This module is loaded after basic.js.
W.quotas = {
  bare: true, needs: ['quotas', 'tick', 'state'],
  create(box, { o = {} } = {}) {
    box.classList.add('qb');
    const status = h('span', 'qb-status'), refresh = h('button', 'qb-refresh', 'Atualizar'); refresh.type = 'button';
    const grid = h('div', 'qb-grid'), paging = h('div', 'qb-paging');
    const note = h('p', 'qb-note', 'Cada janela mantém seu próprio período. Limites sem leitura aparecem como indisponíveis.');
    box.append(h('header', 'qb-head', h('div', null, h('h2', 'qb-title', 'Limites de IA'),
      h('p', 'qb-subtitle', 'Acompanhe o uso de cada serviço e a renovação dos limites.')), h('div', 'qb-actions', status, refresh)), grid, paging, note);
    let alive = true, busy = false, offset = 0, lastRotate = Date.now(), lastRender = 0;
    const providers = () => {
      const raw = Array.isArray(D.quotas?.providers) ? D.quotas.providers : [];
      const selected = Array.isArray(o.providers) ? o.providers : Array.isArray(cfg.codexBar?.providers) ? cfg.codexBar.providers : raw.map((p) => p.id);
      return [...new Set(selected.filter((id) => typeof id === 'string' && id))].map((id) => raw.find((p) => p.id === id) || { id, name: NAMES[id] || id, limits: [] });
    };
    const pageSize = () => {
      const n = Number(o.pageSize ?? cfg.codexBar?.pageSize ?? 2);
      return Number.isFinite(n) ? Math.min(6, Math.max(0, Math.floor(n))) : 2;
    };
    const rotating = () => o.rotate ?? cfg.codexBar?.rotate ?? true;
    const interval = () => {
      const n = Number(o.rotateInterval ?? cfg.codexBar?.rotateInterval ?? 8);
      return Number.isFinite(n) ? Math.max(2, Math.min(300, n)) * 1000 : 8000;
    };
    function render() {
      if (!alive) return;
      lastRender = Date.now();
      const list = providers().map((p) => ({ id: p.id, render: () => providerCard(p) }));
      if (o.showOverview === true && D.quotas?.overview) list.unshift({ id: '__overview__', render: () => overviewCard(D.quotas.overview) });
      grid.replaceChildren(); paging.replaceChildren();
      if (!list.length) {
        grid.append(h('div', 'qb-empty', !D.quotas ? 'Aguardando os dados de limites do PC.' : 'Nenhum serviço de IA selecionado para esta tela.'));
      } else {
        const size = pageSize(), paged = rotating() && size > 0 && list.length > size;
        if (offset >= list.length) offset = 0;
        const shown = paged ? Array.from({ length: size }, (_, i) => list[(offset + i) % list.length]) : list;
        grid.append(...shown.map((item) => item.render()));
        if (paged) {
          const previous = h('button', null, 'Anterior'), next = h('button', null, 'Próximos');
          previous.type = next.type = 'button';
          previous.onclick = () => { haptic(); offset = (offset - size + list.length) % list.length; lastRotate = Date.now(); render(); };
          next.onclick = () => { haptic(); offset = (offset + size) % list.length; lastRotate = Date.now(); render(); };
          paging.append(previous, h('span', null, `${offset + 1}–${Math.min(offset + size, list.length)} de ${list.length}`), next);
        }
      }
      if (!busy && !status.dataset.result) status.textContent = online === false ? 'PC desconectado · última leitura' : 'Leituras do agente';
    }
    refresh.onclick = async () => {
      if (busy) return;
      haptic(); busy = true; refresh.disabled = true; status.dataset.result = ''; status.textContent = 'Consultando…';
      try {
        const result = await api('/quotas');
        if (!alive) return;
        if (!result || !Array.isArray(result.providers)) throw new Error('Invalid quota response');
        D.quotas = result; emit('quotas'); status.dataset.result = 'ok'; status.textContent = 'Consultado agora';
      } catch (_) {
        if (alive) { status.dataset.result = 'error'; status.textContent = 'Sem conexão · mantendo última leitura'; }
      } finally {
        busy = false;
        if (alive) { refresh.disabled = false; render(); }
      }
    };
    render();
    return {
      update(kind) {
        if (kind === 'tick') {
          if (box.closest('.w-stack')?.dataset.stackPaused === '1' || box.contains(document.activeElement)) lastRotate = Date.now();
          if (rotating() && Date.now() - lastRotate >= interval()) { offset++; lastRotate = Date.now(); render(); }
          else if (Date.now() - lastRender >= 30000) render();
        } else { if (kind === 'state') status.dataset.result = ''; render(); }
      },
      destroy() { alive = false; refresh.onclick = null; },
    };
  },
};
W.codexbar = W.quotas;
