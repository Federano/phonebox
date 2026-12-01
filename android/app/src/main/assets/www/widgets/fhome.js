import { API, LOCALE, fmtTime, h, haptic, media, openNowPlaying } from '../main.js';
import { W } from '../registry.js';
import { joinMeeting, meetingsToday } from './meetings.js';
import { focusCase, jiraColors, jiraData, jiraFinished, jiraIsNew, onJira, openChamados } from './jira.js';

// ---------------------------------------------------------------- Federano "Home" (Início), for work
// The approved option 2 (01/12): the clock and date, a small "tocando agora" and the next meeting at the top; today's
// meetings as a strip with "agora"; the newest open SUPs as cards in two columns. A SUP tapped goes to Chamados (marked)
// and opens in the work Chrome on the PC.
const two = (n) => String(n).padStart(2, '0');
const hm = (t) => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ago = (t) => { const m = Math.round((Date.now() - Date.parse(t)) / 60000); return !(m >= 0) ? '' : m < 1 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} d`; };
const MAX_SUPS = 6;

W.fhome = {
  bare: true, needs: ['tick', 'fast'],
  create(box) {
    const wday = h('b'), dmon = h('span'), date = h('div', 'fh-date', wday, dmon), time = h('div', 'fh-time');
    // now playing, small (tap: the screen of what is playing)
    const art = h('img', 'fh-art'); art.alt = '';
    art.onerror = () => art.removeAttribute('src');
    const song = h('b'), who = h('span'), fill = h('i');
    const np = h('button', 'fh-np', h('div', 'fh-artw', art), h('div', 'fh-song', song, who, h('div', 'fh-prog', fill)));
    np.onclick = () => { haptic(); openNowPlaying(); };
    // the next meeting
    const nextIn = h('span', 'fh-in'), nextT = h('b'), nextGo = h('button', 'fh-go', 'Entrar');
    const next = h('div', 'fh-next', h('div', 'fh-nx', h('span', 'fh-lbl', 'Próxima reunião · ', nextIn), nextT), nextGo);
    const head = h('div', 'fh-head', h('div', 'fh-clock', time, date), h('div', 'fh-headr', np, next));
    // today's meetings as a strip
    const strip = h('div', 'fh-strip'), stripN = h('span');
    const agenda = h('div', 'fh-card fh-ag', h('div', 'fh-lbl fh-agl', h('span', null, 'Agenda de hoje'), stripN), strip);
    // the newest open SUPs
    const count = h('div', 'fh-count'), sups = h('div', 'fh-sups'), all = h('button', 'fh-all', 'Ver todas →');
    all.onclick = () => { haptic(); openChamados(); };
    const supCard = h('div', 'fh-card fh-supc', h('div', 'fh-lbl fh-agl', h('span', null, 'Últimas SUPs abertas'), all), count, sups);
    box.append(head, agenda, supCard);

    let meetAt = 0, artId = -1, nextEv = null;
    async function drawMeet() {
      if (Date.now() - meetAt < 30000) return;
      meetAt = Date.now();
      try {
        const j = await meetingsToday();
        const now = Date.now(), evs = j?.today || [];
        stripN.textContent = evs.length ? `${evs.length} ${evs.length === 1 ? 'reunião' : 'reuniões'}` : '';
        const items = [];
        let nowPut = false;
        for (const ev of evs) {
          if (!nowPut && ev.start > now) { items.push(h('div', 'fh-now')); nowPut = true; }
          const e = h('div', 'fh-ev' + (ev.end < now ? ' past' : ''), h('span', 'fh-h', hm(ev.start)), h('b', null, ev.title || 'Reunião'),
            h('span', 'fh-d', `${Math.round((ev.end - ev.start) / 60000)} min${ev.meet ? ' · Meet' : ev.location ? ' · ' + ev.location : ''}`));
          if (ev.meet && ev.end > now) { const b = h('button', 'fh-btn', 'Entrar'); b.onclick = () => { haptic(); joinMeeting(ev); }; e.append(b); }
          items.push(e);
        }
        if (!nowPut && evs.length) items.push(h('div', 'fh-now'));
        strip.replaceChildren(...(items.length ? items : [h('div', 'fh-empty', j?.error || 'Nenhuma reunião hoje.')]));
        nextEv = evs.find((e) => e.end > now && e.meet) || evs.find((e) => e.end > now) || null;
      } catch (_) { strip.replaceChildren(h('div', 'fh-empty', 'Não deu para ler a agenda agora.')); }
    }
    function drawNext() {
      next.hidden = !nextEv;
      if (!nextEv) return;
      const m = Math.round((nextEv.start - Date.now()) / 60000);
      nextIn.textContent = m > 0 ? (m < 60 ? `em ${m} min` : `às ${hm(nextEv.start)}`) : 'agora';
      nextT.textContent = nextEv.title || 'Reunião';
      nextGo.hidden = !nextEv.meet;
      nextGo.onclick = () => { haptic(); joinMeeting(nextEv); };
    }
    function drawSups() {
      if (!box.isConnected && box.dataset.drawn) return;
      box.dataset.drawn = '1';
      const d = jiraData(), open = (d?.open || []).filter((t) => !jiraFinished(t));
      const nNew = open.filter(jiraIsNew).length;
      count.innerHTML = `${open.length}<small>em aberto${nNew ? ` · ${nNew} com novidade` : ''}</small>`;
      const colors = jiraColors(open);
      sups.replaceChildren(...open.slice(0, MAX_SUPS).map((t) => {
        const c = h('button', 'fh-sup' + (jiraIsNew(t) ? ' new' : ''));
        c.innerHTML = `<span class="k">${esc(t.key)}</span><span class="t"><b>${esc(t.title)}</b><span>${esc(t.client)} · atualizado ${ago(t.updated)}</span></span><span class="st" style="color:${colors[t.status] || ''}">${esc(t.status)}</span>`;
        c.onclick = () => focusCase(t.key);
        return c;
      }));
      if (!open.length) sups.append(h('div', 'fh-empty', d?.error === 'none' || !d ? 'Aguardando os chamados do Jira…' : 'Nenhum chamado em aberto.'));
    }
    onJira(drawSups);
    function drawMedia() {
      const m = media;
      np.hidden = !m || !m.title;
      if (np.hidden) return;
      song.textContent = m.title; who.textContent = [m.artist, m.app].filter(Boolean).join(' · ');
      if (m.artId && m.artId !== artId) { artId = m.artId; art.src = `${API}/art?v=${m.artId}`; }
      const p = Math.min(m.durMs || 0, (m.posMs || 0) + (m.playing && m.at ? performance.now() - m.at : 0));
      fill.style.width = m.durMs > 0 ? (p / m.durMs * 100).toFixed(1) + '%' : '0%';
      np.title = m.durMs > 0 ? `${fmtTime(p)} / ${fmtTime(m.durMs)}` : '';
    }
    return {
      update(kind) {
        if (kind === 'tick') {
          const d = new Date();
          wday.textContent = d.toLocaleDateString(LOCALE, { weekday: 'long' }); dmon.textContent = d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'long' });
          time.replaceChildren(two(d.getHours()), h('span', 'fh-colon', ':'), two(d.getMinutes()));
          drawMeet().then(drawNext); drawMedia();
        }
        if (kind === 'fast') drawMedia();
      },
    };
  },
};
