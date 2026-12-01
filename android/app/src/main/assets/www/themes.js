import { cfg, closeOverview, curPage, gotoPageRef, h, haptic, homeIndex, openNowPlaying, openOverview, pages, runShortcut, toast } from './main.js';
import { shortcutAppIcon } from './shortcut-icons.js';

// ---------------------------------------------------------------- Federano: themes
// "Temas" (overview › Temas): the panel's look, chosen on this tablet. Tema 00 is the look the panel always had; Tema 01
// "Minimalista" is pure black, thin type and a single red, with its own animations on the lyrics and podcast pages. The
// choice is kept on the tablet (localStorage) and set as body[data-ftheme]; widgets read it from there.

export const THEMES = [
  { id: '00', name: 'Tema 00', sub: 'Atual', desc: 'O visual de sempre: fundo escuro, cores da capa da música e linhas coloridas atrás da letra.' },
  { id: '01', name: 'Tema 01', sub: 'Minimalista', desc: 'Preto puro, letras finas e um vermelho só. A letra cantada brilha na batida e os botões ganham animações.' },
];
const KEY = 'federano.ftheme';

export function currentTheme() {
  let id = '00';
  try { id = localStorage.getItem(KEY) || '00'; } catch (_) {}
  return THEMES.some((t) => t.id === id) ? id : '00';
}

export function applyTheme(id = currentTheme()) {
  document.body.dataset.ftheme = id;
  window.dispatchEvent(new CustomEvent('federano-theme', { detail: id }));
}

export function setTheme(id) {
  try { localStorage.setItem(KEY, id); } catch (_) {}
  applyTheme(id);
}

// a small still picture of each theme (CSS only), drawn inside its card
const mini = (id) => id === '01'
  ? `<div class="th-mini th-m01"><i class="a"></i><i class="b"></i><i class="c"></i><span class="wave"></span><div class="cd"><i class="ph"></i><i class="t"></i><i class="r"></i></div></div>`
  : `<div class="th-mini th-m00"><i class="a"></i><i class="b"></i><i class="c"></i><span class="lines"></span><div class="cd"><i class="ph"></i><i class="t"></i><i class="r"></i></div></div>`;

let sheet = null;
export function openThemes() {
  haptic();
  closeOverview();   // the picker takes the whole screen
  if (sheet) sheet.remove();
  const cur = currentTheme();
  const close = h('button', 'th-close', '×'); close.setAttribute('aria-label', 'Fechar');
  const list = h('div', 'th-list');
  for (const t of THEMES) {
    const card = h('button', 'th-card' + (t.id === cur ? ' on' : ''));
    card.innerHTML = mini(t.id);
    card.append(h('div', 'th-name', h('b', null, t.name), h('span', null, t.sub), t.id === cur ? h('em', null, 'Em uso') : ''), h('p', 'th-desc', t.desc));
    card.onclick = () => { setTheme(t.id); closeOverview(); toast(`${t.name} · ${t.sub} aplicado`); sheet.remove(); sheet = null; };
    list.append(card);
  }
  sheet = h('div', 'th-sheet', h('div', 'th-head', h('b', null, 'Temas'), h('span', null, 'Escolha o visual do painel. Dá para voltar quando quiser.'), close), list);
  sheet.id = 'themes';
  close.onclick = () => { haptic(); sheet.remove(); sheet = null; };
  document.body.append(sheet);
}

// ---------------------------------------------------------------- Tema 01: the side rail (Modelo A)
// A column of icons on the left edge: Início, Reuniões, Chamados (when there is a Jira page), Música, Temas and Ajustes (all pages). Only in Tema 01.
const ICO = {
  home: '<path d="M4 11.5 12 5l8 6.5V20h-5v-5H9v5H4z"/>',
  meet: '<rect x="4" y="5.5" width="16" height="14" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  jira: '<path d="M5 4h14v16H5zM8 9h8M8 13h8M8 17h5"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  themes: '<path d="M12 4a8 8 0 1 0 0 16c1.2 0 1.6-.8 1.6-1.6 0-1.4-1.3-1.6-1.3-2.8 0-1 .8-1.6 1.8-1.6H16a4 4 0 0 0 4-4C20 6.6 16.4 4 12 4z"/><circle cx="8" cy="11" r="1"/><circle cx="11" cy="7.8" r="1"/><circle cx="15" cy="8.6" r="1"/>',
  more: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
};
const pageWith = (type) => pages.findIndex((p) => (p.widgets || []).some((w) => w.type === type));
const ITEMS = [
  ['home', 'Início', () => homeIndex(), () => gotoPageRef(pages[homeIndex()]?.id)],
  ['meet', 'Reuniões', () => pageWith('meetings'), () => gotoPageRef(pages[pageWith('meetings')]?.id)],
  ['jira', 'Chamados', () => pageWith('jira'), () => gotoPageRef(pages[pageWith('jira')]?.id)],
  ['music', 'Música', () => pageWith('lyrics'), () => openNowPlaying()],
  ['themes', 'Temas', () => -1, () => openThemes()],
  ['more', 'Ajustes', () => -1, () => openOverview()],
];
const rail = h('nav', 'f-rail'); rail.setAttribute('aria-label', 'Navegação');
const railBtn = (ico, label, go, svg = ICO[ico]) => {
  const b = h('button', 'f-rail-i'); b.dataset.k = ico; b.setAttribute('aria-label', label);
  b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg}</svg><span></span>`;
  b.querySelector('span').textContent = label;
  b.onclick = () => { haptic(); go(); };
  return b;
};
const fixed = ITEMS.map(([ico, label, , go]) => railBtn(ico, label, go));
// quick shortcuts: pages the user pins to the rail (kept on this tablet), between Temas and Ajustes
const PIN = '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>';
// ready-made icons for the most used pages, chosen by what the page holds (its first widget that has one)
const PAGE_ICO = {
  clock: ICO.home, analog: ICO.home, media: ICO.music, lyrics: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  meetings: ICO.meet, agenda: ICO.meet, calendar: ICO.meet,
  stat: '<path d="M3 12h4l2-6 4 12 2-6h6"/>', chart: '<path d="M3 12h4l2-6 4 12 2-6h6"/>', meters: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', gauge: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  processes: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  shortcuts: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>', button: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>', command: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  quotas: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  sessions: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3-10 6"/>', github: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3-10 6"/>',
  jira: '<path d="M5 4h14v16H5zM8 9h8M8 13h8M8 17h5"/>',
  fsystem: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
  federano: '<path d="M4 5h16v11H9l-5 4z"/>', forecast: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9z"/>', weather: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9z"/>',
  photos: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 8"/>', camera: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
};
const pageIcon = (p) => (p.widgets || []).map((w) => PAGE_ICO[w.type]).find(Boolean) || PIN;
const pinBox = h('div', 'f-rail-pins');
const addBtn = railBtn('add', 'Atalho', () => openPins(), '<path d="M12 5v14M5 12h14"/>');
let pins = [];
try { pins = JSON.parse(localStorage.getItem('federano.railPins') || '[]').filter((x) => typeof x === 'string'); } catch (_) {}
const savePins = () => { try { localStorage.setItem('federano.railPins', JSON.stringify(pins)); } catch (_) {} drawPins(); };
// a pin is a page ("<page id>") or one of the PC's shortcuts ("sc:<shortcut id>": runs it, like its key)
const BOLT = '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>';
const scOf = (id) => id.startsWith('sc:') ? (cfg.shortcuts || []).find((x) => x.id === id.slice(3)) : null;
const validPins = () => pins.filter((id) => pages.some((p) => p.id === id) || scOf(id));
function drawPins() {
  pinBox.replaceChildren(...validPins().map((id) => {
    const sc = scOf(id);
    if (sc) { const b = railBtn('pin', sc.label || sc.id, () => runShortcut(b, sc.id), shortcutAppIcon(sc)?.paths || BOLT); b.dataset.sc = sc.id; return b; }
    const p = pages.find((x) => x.id === id);
    const b = railBtn('pin', p.title || p.id, () => gotoPageRef(p.id), pageIcon(p)); b.dataset.page = p.id; return b;
  }));
}
// the Temas button can leave the rail (kept on this tablet); Temas stays in Ajustes
const themesOn = () => { try { return localStorage.getItem('federano.railThemes') !== '0'; } catch (_) { return true; } };
function openPins() {
  const list = h('div', 'th-list f-pin-list');
  {
    const on = themesOn();
    const ic = h('i', 'f-pin-ic'); ic.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO.themes}</svg>`;
    const row = h('button', 'f-pin' + (on ? ' on' : ''), ic, h('b', null, 'Temas'), h('span', null, on ? 'Na barra ✓' : 'Adicionar'));
    row.onclick = () => { haptic(); try { localStorage.setItem('federano.railThemes', on ? '0' : '1'); } catch (_) {} box.remove(); openPins(); };
    list.append(row);
  }
  for (const p of pages) {
    const on = pins.includes(p.id);
    const ic = h('i', 'f-pin-ic'); ic.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pageIcon(p)}</svg>`;
    const row = h('button', 'f-pin' + (on ? ' on' : ''), ic, h('b', null, p.title || p.id), h('span', null, on ? 'Na barra ✓' : 'Adicionar'));
    row.onclick = () => { haptic(); pins = on ? pins.filter((x) => x !== p.id) : [...pins, p.id]; savePins(); box.remove(); openPins(); };
    list.append(row);
  }
  // the PC's actions (the Shortcuts page's keys): pinned, a tap runs them on the PC
  const acts = (cfg.shortcuts || []).filter((x) => x && x.id);
  if (acts.length) list.append(h('div', 'f-pin-sec', 'Ações do PC'));
  for (const sc of acts) {
    const id = 'sc:' + sc.id, on = pins.includes(id);
    const ic = h('i', 'f-pin-ic'); ic.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shortcutAppIcon(sc)?.paths || BOLT}</svg>`;
    const row = h('button', 'f-pin' + (on ? ' on' : ''), ic, h('b', null, sc.label || sc.id), h('span', null, on ? 'Na barra ✓' : 'Adicionar'));
    row.onclick = () => { haptic(); pins = on ? pins.filter((x) => x !== id) : [...pins, id]; savePins(); box.remove(); openPins(); };
    list.append(row);
  }
  const close = h('button', 'th-close', '×'); close.setAttribute('aria-label', 'Fechar');
  const box = h('div', 'th-sheet', h('div', 'th-head', h('b', null, 'Atalhos da barra'), h('span', null, 'Toque numa página ou ação do PC para colocar ou tirar da barra lateral.'), close), list);
  box.id = 'railPins';
  close.onclick = () => { haptic(); box.remove(); };
  document.getElementById('railPins')?.remove();
  document.body.append(box);
}
rail.append(...fixed.slice(0, 5), pinBox, addBtn, fixed[5]);
setTimeout(drawPins, 1500);   // the pages arrive from the PC a moment after start
document.body.append(rail);
// a small tab on the rail's edge hides it (the pages take the whole width) and brings it back; kept on this tablet
const railTog = h('button', 'f-rail-tog');
const showRail = (hidden) => {
  document.body.classList.toggle('f-rail-off', hidden);
  railTog.setAttribute('aria-label', hidden ? 'Mostrar a barra lateral' : 'Esconder a barra lateral');
  railTog.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="${hidden ? 'M10 7l5 5-5 5' : 'M14 7l-5 5 5 5'}"/></svg>`;
  try { localStorage.setItem('federano.railHidden', hidden ? '1' : '0'); } catch (_) {}
};
let railHidden = false;
try { railHidden = localStorage.getItem('federano.railHidden') === '1'; } catch (_) {}
showRail(railHidden);
railTog.onclick = () => { haptic(); showRail(!document.body.classList.contains('f-rail-off')); };
document.body.append(railTog);
// shortcut: polls the current page twice a second to light its icon; an event from goPage would be exact
setInterval(() => {
  if (document.body.dataset.ftheme !== '01') return;
  ITEMS.forEach(([ico, , at], i) => {
    const b = fixed[i], n = at();
    b.hidden = ((ico === 'meet' || ico === 'jira') && n < 0) || (ico === 'themes' && !themesOn());
    b.classList.toggle('on', n >= 0 && n === curPage);
  });
  for (const b of pinBox.children) b.classList.toggle('on', pages[curPage]?.id === b.dataset.page);
  if (pinBox.children.length !== validPins().length) drawPins();
}, 500);

applyTheme();
