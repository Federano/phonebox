import { API, D, PANEL_HEADERS, api, averageColor, bridge, curPage, h, haptic, idle, media as liveMedia, pages, streaming, toast } from '../main.js';
import { W } from '../registry.js';
import { mirrorNow } from '../mirror.js';

// ---------------------------------------------------------------- Federano "Letra"
// The song playing on the PC: the lyrics take most of the screen, centred, with the line being sung lit up and kept in
// the middle and a Portuguese translation under each line (switch "Tradução"); a card on the right has the artist's
// photo (Spotify), the song, the controls and the next songs of the queue (tap one to play it). Data: GET /api/lyrics/now (lyrics from LRCLIB and the translation,
// sent once per song). Without timed lyrics the text is shown still.

const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), p2 = (n) => String(n).padStart(2, '0'); return s >= 3600 ? `${Math.floor(s / 3600)}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}` : `${Math.floor(s / 60)}:${p2(s % 60)}`; };
const LEAD = 250;   // light a line a moment before it is sung (its slide into the middle takes a little time)

// ---- background: the artist's photo blurred behind the lyrics, and many thin lines waving together like fabric. The
// lines follow the PC's sound (the agent's spectrum analyser, the same as the Spectrum bars widget) and take the
// cover's colours. Drawn ~30 times a second, only while the page is on screen.
// st: bass / mid / high (0..1, smoothed), pulse (1 on a beat, fading), act (1 playing .. ~0 paused), ph (phase, moves
// with act so a paused song almost stops the lines), now (ms) and waveAt (ms: a new lyric line started)
function weave(g, W, H, st, cols) {
  g.clearRect(0, 0, W, H);
  const n = 16, s = W / 660, ph = st.ph, t = st.now / 1000;
  const rgb = cols.map((c) => c.split(',').map(Number));
  const waveT = (st.now - st.waveAt) / 1000, waveR = waveT * 520 * s;
  for (let k = 0; k < n; k++) {
    const f = k / (n - 1);                       // 0 = top line, 1 = bottom line
    const y0 = H * (.1 + .85 * f);
    // depth: three layers; near lines sharper, bolder and faster, far ones softer and slower
    const layer = k % 3, depth = [1, .7, .45][layer];
    // the cover's colours drift slowly from line to line
    const L = rgb.length, ci = (((k + t * .35) % L) + L) % L || 0, c0 = rgb[Math.floor(ci)], c1 = rgb[(Math.floor(ci) + 1) % rgb.length], fr = ci % 1;
    const col = c0.map((v, i) => Math.round(v + (c1[i] - v) * fr)).join(',');
    // the bottom lines follow the bass, the middle ones the voice, the top ones the highs
    const lvl = (f > .6 ? st.bass : f < .35 ? st.high : st.mid) * 1.3;
    const amp = ((6 + 34 * lvl * st.act) * depth) + 4;
    const sp = depth;
    g.beginPath();
    for (let x = 0; x <= W; x += 16 * s) {
      let y = y0 + (Math.sin(x / s * .009 + ph * .9 * sp + k * .35) * amp + Math.sin(x / s * .021 - ph * 1.4 * sp + k * .2) * 6 * depth) * s;
      // a ring of light moving out from the centre when a new lyric line starts
      if (waveT < 1.4) { const d = Math.hypot(x - W / 2, y0 - H * .45); y += Math.exp(-((d - waveR) ** 2) / (1800 * s * s)) * 14 * s * (1 - waveT / 1.4); }
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    // a beat makes the lines glow and thicken for a moment
    const alpha = (.16 + .08 * Math.sin(k + ph)) * [1.25, .85, .55][layer] * (.35 + .65 * st.act) + .45 * st.pulse;
    g.strokeStyle = `rgba(${col},${Math.min(.9, alpha).toFixed(3)})`;
    g.lineWidth = (1.2 + 1.8 * st.pulse) * [1.4, 1, .8][layer] * s;
    g.stroke();
  }
}
// Federano: podcast background (animation 1, voice wave): three soft lines across the screen that move when someone talks
// and lie almost flat in the pauses. st.voice is the PC's voice band (0..1), st.act fades it out when paused.
function voiceWave(g, W, H, st, cols) {
  g.clearRect(0, 0, W, H);
  const s = W / 1000, t = st.now / 1000, v = st.voice * st.act;
  const rgb = cols.map((c) => c.split(',').map(Number));
  for (let k = 0; k < 3; k++) {
    const c = rgb[k % rgb.length].join(','), y0 = H * .84, amp = (8 + 90 * v) * (1 - k * .25) * s;
    g.beginPath();
    for (let x = 0; x <= W; x += 4 * s) {
      const env = Math.sin(Math.PI * x / W) ** 2, xs = x / s;
      const y = y0 + env * amp * Math.sin(xs * (.018 + k * .006) + t * (3 + k)) * Math.cos(xs * .004 - t * .7);
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.strokeStyle = `rgba(${c},${(.5 - k * .12) * (.45 + .55 * st.act)})`;
    // soft glow: a wide faint stroke under the line (much lighter than a canvas shadow)
    g.lineWidth = (9 - k * 2) * s; g.globalAlpha = .18; g.stroke(); g.globalAlpha = 1;
    g.lineWidth = (3 - k * .7) * s; g.stroke();
  }
}

// Federano, Tema 01 (Minimalista): pure black, red lines waving with the music (with the voice on a podcast) and a
// very faint red light breathing on the beat
function minimalBg(g, W, H, st) {
  g.clearRect(0, 0, W, H);
  const s = W / 1000, t = st.now / 1000, beat = st.pulse, lvl = st.pod ? st.voice * st.act : (.4 + st.bass) * st.act;
  const gr = g.createRadialGradient(W * .5, H * 1.05, 0, W * .5, H * 1.05, H * .9);
  gr.addColorStop(0, `rgba(255,42,79,${(.06 + .04 * Math.sin(t * .8) + .07 * beat).toFixed(3)})`); gr.addColorStop(1, 'rgba(255,42,79,0)');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  // five sound lines (music and podcast alike): the bright one in front, four fainter ones around it, each on its own beat
  const LINES = [[0, 1, .7, 1.6], [-7, .75, .32, 1.1], [7, .6, .26, 1], [-15, .45, .16, .9], [15, .35, .12, .8]];
  LINES.forEach(([dy, size, alpha, width], k) => {
    g.beginPath();
    for (let x = 0; x <= W; x += 6 * s) {
      const amp = (st.pod ? (2 + 22 * lvl) : (6 + 14 * lvl) * (1 + 1.4 * beat)) * size * s;
      const y = H * .9 + dy * s + Math.sin(x / s * (.013 + k * .002) + t * (1.6 + k * .35)) * amp * Math.sin(t * (.7 + k * .1) + x / s * .004 + k * 1.3);
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.strokeStyle = `rgba(255,42,79,${alpha})`; g.lineWidth = width * s; g.stroke();
    if (!k) { g.lineWidth = 6 * s; g.globalAlpha = .12; g.stroke(); g.globalAlpha = 1; }
  });
}

// the worker's own loop: same smoothing and beat as on the page; the page only sends the sound levels and the state
function fxWorker() {
  let cv = null, g = null, cols = ['150,120,220', '120,90,200', '200,120,180', '90,140,220'];
  const st = { bass: .3, mid: .3, high: .3, avgBass: .3, pulse: 0, lastBeat: 0, act: 1, ph: 0, lastMs: 0, now: 0, waveAt: -1e9, voice: 0 };
  const inp = { nb: .3, nm: .3, nh: .3, bands: false, playing: false, pod: false, vis: true, theme: '00' };
  const raf = self.requestAnimationFrame ? (f) => self.requestAnimationFrame(f) : (f) => setTimeout(() => f(performance.now()), 16);
  let frames = 0, queued = false;
  function schedule() {
    if (queued || !cv || !inp.vis) return;
    queued = true; raf(loop);
  }
  function loop() {
    queued = false;
    const ms = performance.now();   // the worker's own clock (the frame time it is given can come from another one)
    if (!inp.vis || !cv.width) return;
    if (++frames % 30 === 0) self.postMessage({ frames });   // a heartbeat for the page (and the tests)
    st.bass += (inp.nb - st.bass) * .18; st.mid += (inp.nm - st.mid) * .15; st.high += (inp.nh - st.high) * .15;
    st.avgBass += (inp.nb - st.avgBass) * .03;
    if (inp.playing && inp.bands && inp.nb > st.avgBass * 1.35 + .08 && ms - st.lastBeat > 280) { st.pulse = 1; st.lastBeat = ms; }
    const dt = Math.min(50, ms - (st.lastMs || ms));
    st.pulse *= Math.pow(.88, dt / 16.7);
    st.act += ((inp.playing ? 1 : .06) - st.act) * .05;
    st.ph += dt / 1000 * (.5 + .7 * st.act);
    st.lastMs = ms; st.now = ms;
    if (inp.pod) st.voice += (inp.nm * 1.4 - st.voice) * .12;
    st.pod = inp.pod;
    if (inp.theme === '01') minimalBg(g, cv.width, cv.height, st);
    else if (inp.pod) voiceWave(g, cv.width, cv.height, st, cols);
    else weave(g, cv.width, cv.height, st, cols);
    schedule();
  }
  self.onmessage = (e) => {
    const d = e.data;
    if (d.canvas) { cv = d.canvas; g = cv.getContext('2d'); }
    if (d.size && cv && (cv.width !== d.size[0] || cv.height !== d.size[1])) { cv.width = d.size[0]; cv.height = d.size[1]; }
    if (d.inp) Object.assign(inp, d.inp);
    if (d.cols) cols = d.cols;
    if (d.wave) st.waveAt = performance.now();
    schedule();
  };
}

/** The cover's own colours: its pixels grouped by hue, the four strongest groups (vivid and common first), each
 * brightened enough to show on a dark background. Greys and near-black are left out unless the cover has nothing else. */
export function coverPalette(img) {
  const c = document.createElement('canvas'); c.width = c.height = 40;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, 40, 40);
  const d = g.getImageData(0, 0, 40, 40).data;
  const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let grey = { w: 0, r: 0, g: 0, b: 0 };
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], gg = d[i + 1], b = d[i + 2], mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), sat = mx ? (mx - mn) / mx : 0;
    if (mx < 35) continue;
    if (sat < .18) { grey.w += 1; grey.r += r; grey.g += gg; grey.b += b; continue; }
    let hue;
    if (mx === r) hue = ((gg - b) / (mx - mn) + 6) % 6; else if (mx === gg) hue = (b - r) / (mx - mn) + 2; else hue = (r - gg) / (mx - mn) + 4;
    const bin = bins[Math.floor(hue * 2) % 12], w = sat * (mx / 255);
    bin.w += w; bin.r += r * w; bin.g += gg * w; bin.b += b * w;
  }
  const lift = (rgb) => { const m2 = Math.max(...rgb) || 1, k = Math.max(1, 200 / m2); return rgb.map((v) => Math.round(Math.min(255, v * k))); };
  const picked = bins.filter((b) => b.w > 1).sort((a, b) => b.w - a.w).slice(0, 4).map((b) => lift([b.r / b.w, b.g / b.w, b.b / b.w]));
  if (!picked.length && grey.w) picked.push(lift([grey.r / grey.w, grey.g / grey.w, grey.b / grey.w]));
  if (!picked.length) picked.push([150, 120, 220]);
  while (picked.length < 4) picked.push(picked[picked.length % Math.max(1, picked.length)].map((v) => Math.round(v * .8)));
  return picked;
}
const SVG = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M12 5a7 7 0 1 1-6.6 9.3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 2.2v5.6L8.2 5z" fill="currentColor"/><text x="12" y="15.6" text-anchor="middle" font-size="6.6" font-weight="700" fill="currentColor" font-family="system-ui,sans-serif">10</text></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M12 5a7 7 0 1 0 6.6 9.3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 2.2v5.6L15.8 5z" fill="currentColor"/><text x="12" y="15.6" text-anchor="middle" font-size="6.6" font-weight="700" fill="currentColor" font-family="system-ui,sans-serif">10</text></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M18 5.5v13l-9-6.5z" fill="currentColor"/><rect x="5.4" y="5.5" width="2.6" height="13" rx="1" fill="currentColor"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20.3s-7.3-4.4-7.3-10A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 7.3 2.7c0 5.6-7.3 10-7.3 10z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  heartOn: '<svg viewBox="0 0 24 24"><path d="M12 20.3s-7.3-4.4-7.3-10A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 7.3 2.7c0 5.6-7.3 10-7.3 10z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h3.5c4 0 5 10 9 10H20M17 14l3 3-3 3M4 17h3.5c1.4 0 2.4-1.2 3.2-2.8M14 9.2c.7-1.3 1.6-2.2 2.9-2.2H20M17 4l3 3-3 3"/></svg>',
  repeat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4"/></svg>',
  repeatOne: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4"/><text x="12" y="14.6" text-anchor="middle" font-size="7" font-weight="800" fill="currentColor" stroke="none" font-family="system-ui,sans-serif">1</text></svg>',
  lists: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h11M4 11h11M4 16h7"/><circle cx="17.5" cy="17" r="2.5"/><path d="M20 17V8.5l2 .8"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M6 5.5v13l9-6.5z" fill="currentColor"/><rect x="16" y="5.5" width="2.6" height="13" rx="1" fill="currentColor"/></svg>',
};

W.lyrics = {
  needs: [],
  create(box, { page }) {
    box.classList.add('ly');
    const img = h('img', 'ly-photo'); img.alt = '';
    // The chosen photo effect: two decorative copies stay inside the existing picture area.
    const artLayers = [0, 1].map(() => {
      const layer = h('img', 'ly-art-layer'); layer.alt = ''; layer.setAttribute('aria-hidden', 'true'); layer.decoding = 'async'; return layer;
    });
    const pic = h('div', 'ly-pic', ...artLayers, img);
    let artVersion = 0, cinemaReady = false, artTrack = '';
    const chip = h('div', 'ly-chip', '');
    const trBtn = h('button', 'ly-tr', h('i'), 'Tradução'); trBtn.hidden = true;
    // "Só ouvir" (a video on the PC): see the video itself on the tablet, or switch between its lyrics and its details
    const vidBtn = h('button', 'ly-vbtn', 'Ver vídeo'), lyrBtn = h('button', 'ly-vbtn', 'Letra');
    let vidView = 'lyrics', vidKey = '', vidWords = null;
    try { vidView = localStorage.getItem('federano.videoView') || 'lyrics'; } catch (_) {}
    vidBtn.onclick = () => { haptic(); mirrorNow(m?.title); };
    // no lyrics in the database: a Google search for them opens on the tablet
    const searchLyrics = () => {
      haptic();
      const q = `${m?.title || ''} ${m?.artist || ''} letra`.replace(/\s*[\(\[][^\)\]]*[\)\]]/g, '').trim();
      if (!bridge?.openVideo || !bridge.openVideo(`https://www.google.com/search?q=${encodeURIComponent(q)}`)) toast('Atualize o app do tablet para buscar a letra.', 'err');
    };
    const findBtn = h('button', 'ly-vbtn ly-find', 'Buscar a letra'); findBtn.hidden = true; findBtn.onclick = searchLyrics;
    // the Chrome extension tells the PC about YouTube videos; without it there is no clock, list or Meet
    const extNote = h('div', 'ly-ext', 'A extensão do Chrome não está respondendo. Abra chrome://extensions no PC e recarregue o Federano (ou instale pela pasta extras/chrome-federano).'); extNote.hidden = true;
    lyrBtn.onclick = () => {
      if (lyrBtn.dataset.find === '1') { searchLyrics(); return; }
      haptic(); vidView = vidView === 'lyrics' ? 'info' : 'lyrics';
      try { localStorage.setItem('federano.videoView', vidView); } catch (_) {}
      clearTimeout(timer); key = ''; poll();
    };
    // discreet full-screen switch: only the lyrics, centred, bigger (the card with the photo and controls goes away)
    const FS_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/></svg>';
    const FS_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h5V3M21 8h-5V3M3 16h5v5M21 16h-5v5"/></svg>';
    const fsBtn = h('button', 'ly-fsbtn');
    let fullOnly = false;
    try { fullOnly = localStorage.getItem('federano.lyricsFull') === '1'; } catch (_) {}
    const applyFs = () => {
      box.classList.toggle('ly-fs', fullOnly);
      fsBtn.innerHTML = fullOnly ? FS_OFF : FS_ON;
      fsBtn.setAttribute('aria-label', fullOnly ? 'Mostrar o cartão' : 'Só a letra em tela cheia');
      fsBtn.title = fsBtn.getAttribute('aria-label');
    };
    applyFs();
    fsBtn.onclick = () => { haptic(); fullOnly = !fullOnly; applyFs(); syncCinema(); try { localStorage.setItem('federano.lyricsFull', fullOnly ? '1' : '0'); } catch (_) {} active = -2; };
    const title = h('div', 'ly-title', '');
    const artist = h('div', 'ly-artist', '');
    const fill = h('i');
    const bar = h('div', 'ly-bar', fill);
    const now = h('span', null, '0:00'), total = h('span', null, '');
    const times = h('div', 'ly-times', now, total);
    const btn = (cls, svg, label) => { const b = h('button', 'ly-btn ' + cls); b.innerHTML = svg; b.setAttribute('aria-label', label); b.title = label; return b; };
    const bBack = btn('ly-back', SVG.back, 'Voltar 10 segundos'), bPrev = btn('ly-prev', SVG.prev, 'Música anterior');
    const bPlay = btn('ly-play', SVG.pause, 'Play / pausa'), bNext = btn('ly-next', SVG.next, 'Próxima música'), bFwd = btn('ly-fwd', SVG.fwd, 'Avançar 10 segundos');
    const ctl = h('div', 'ly-ctl', bBack, bPrev, bPlay, bNext, bFwd);
    // Federano: Spotify's shuffle, like and repeat, and the playlist picker (only while Spotify plays)
    const bShuf = btn('ly-mini ly-shuf', SVG.shuffle, 'Aleatório'), bLike = btn('ly-mini ly-like', SVG.heart, 'Curtir');
    const bRep = btn('ly-mini ly-rep', SVG.repeat, 'Repetir'), bLists = btn('ly-mini ly-lists', SVG.lists, 'Suas playlists');
    const ctl2 = h('div', 'ly-ctl2', bShuf, bLike, bRep, bLists);
    const plList = h('div', 'ly-plist'), plNote = h('div', 'ly-pnote', '');
    const plClose = h('button', 'ly-pclose', '×'); plClose.setAttribute('aria-label', 'Fechar');
    const sheet = h('div', 'ly-sheet', h('div', 'ly-shead', h('b', null, 'Suas playlists'), plClose), plNote, plList); sheet.hidden = true;
    const inner = h('div', 'ly-inner');
    const list = h('div', 'ly-lines', inner);
    // podcast episode: show, episode name, date / length / publisher and the description, where the lyrics go
    const pShow = h('div', 'ly-pshow', ''), pName = h('div', 'ly-pname', ''), pMeta = h('div', 'ly-pmeta', ''), pDesc = h('div', 'ly-pdesc', '');
    const pod = h('div', 'ly-pod', pShow, pName, pMeta, pDesc);
    let podMode = false;
    const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const longTime = (ms) => { const mi = Math.round(ms / 60000); return mi >= 60 ? `${Math.floor(mi / 60)} h ${mi % 60} min` : `${mi} min`; };
    const niceDate = (d) => { const x = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ''); return x ? `${+x[3]} ${MONTHS[+x[2] - 1]} ${x[1]}` : (d || ''); };
    const note = h('div', 'ly-note', '');
    const qHead = h('div', 'ly-qh', 'A seguir'), queue = h('div', 'ly-queue');
    const bgPhoto = h('canvas', 'ly-bgphoto'); bgPhoto.width = 120; bgPhoto.height = 80;
    const paintBg = (pic) => {
      // same shape as the screen area, tiny: 120 px wide
      const cw = bgPhoto.clientWidth, chh = bgPhoto.clientHeight;
      if (cw && chh) { const hh = Math.max(40, Math.round(120 * chh / cw)); if (bgPhoto.height !== hh) bgPhoto.height = hh; }
      const g = bgPhoto.getContext('2d'), W2 = bgPhoto.width, H2 = bgPhoto.height;
      g.clearRect(0, 0, W2, H2);
      if (!pic || !pic.naturalWidth) return;
      // cover crop to the canvas shape
      const r = Math.max(W2 / pic.naturalWidth, H2 / pic.naturalHeight), dw = pic.naturalWidth * r, dh = pic.naturalHeight * r;
      try { g.filter = 'blur(3px) saturate(1.2) brightness(.48)'; } catch (_) {}
      g.drawImage(pic, (W2 - dw) / 2, (H2 - dh) / 2, dw, dh);
      g.filter = 'none';
      if (!('filter' in g)) { g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(0, 0, W2, H2); }
    };
    const fx = h('canvas', 'ly-fx');
    // breathing vignette: the dark edges slowly close in and open up, a little more on the beat
    const vig = h('div', 'ly-vig');
    const fxs = { bass: .3, mid: .3, high: .3, avgBass: .3, pulse: 0, lastBeat: 0, act: 1, ph: 0, lastMs: 0, now: 0, waveAt: -1e9, voice: 0 };
    let cols = ['150,120,220', '120,90,200', '200,120,180', '90,140,220'], lastWant = 0, raf = 0, lastFrame = 0;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let fallbackFrames = 0;
    let worker = null, sent = '';
    if (fx.transferControlToOffscreen && typeof Worker === 'function' && !reducedMotion.matches) {
      try {
        const url = URL.createObjectURL(new Blob([`${weave}\n${voiceWave}\n${minimalBg}\n(${fxWorker})();`], { type: 'text/javascript' }));
        worker = new Worker(url); URL.revokeObjectURL(url);
        worker.onmessage = (e) => { box.dataset.fxFrames = e.data.frames; };
        const off = fx.transferControlToOffscreen();
        worker.postMessage({ canvas: off, cols, inp: { vis: false } }, [off]);
      } catch (_) { worker = null; }
    }
    const wave = () => { if (worker) worker.postMessage({ wave: 1 }); else fxs.waveAt = performance.now(); };
    function animate(ms) {
      raf = requestAnimationFrame(animate);
      if (!visible()) { if (worker && sent !== 'off') { sent = 'off'; worker.postMessage({ inp: { vis: false } }); } return; }
      lineCheck();   // the line being sung is checked every frame: it lights up right on time
      if (ms - lastFrame < 15) return;   // the tablet is always plugged in: up to 60 fps
      lastFrame = ms;
      const w = Math.round(fx.clientWidth), hgt = Math.round(fx.clientHeight);
      if (!w || !hgt) return;
      // Tema 01 draws only two thin lines: at the screen's full sharpness (soft lines of Tema 00 stay at 60 %, lighter)
      const res = document.body.dataset.ftheme === '01' ? Math.min(2, window.devicePixelRatio || 1) : .6;
      const cw = Math.round(w * res), ch = Math.round(hgt * res);
      if (!worker && (fx.width !== cw || fx.height !== ch)) { fx.width = cw; fx.height = ch; }
      // the PC's sound (48 bands): bass, voice and highs, smoothed; a beat when the bass jumps well over its average
      const bands = Date.now() - (D.spectrumAt || 0) < 800 ? D.spectrum : null;
      const playing = !!(m && m.playing);
      const part = (a, b) => bands ? Math.min(1, bands.slice(a, b).reduce((x, v) => x + v, 0) / (b - a) / 60) : .3;
      const nb = part(0, 10), nm = part(10, 30), nh = part(30, 48);
      // the line being sung is checked every frame (not 7 times a second): it lights up right on time
      if (document.body.dataset.ftheme === '01') {
        if (playing && bands && nb > fxs.avgBass * 1.35 + .08 && ms - fxs.lastBeat > 280) { fxs.pulse = 1; fxs.lastBeat = ms; }
        fxs.pulse *= .88; fxs.avgBass += (nb - fxs.avgBass) * .03;
        const el = lines.length && active >= 0 && lines[active] ? lines[active].el : null, b = Math.round(fxs.pulse * 20) / 20;
        if (el && el._beat !== b) { el._beat = b; el.style.setProperty('--ly-beat', b); }
        if (podMode) { fxs.voice += (nm * 1.4 - fxs.voice) * .15; box.classList.toggle('ly-quiet', fxs.voice < .12 || !playing); }
      }
      if (worker) {
        const theme = document.body.dataset.ftheme || '00';
        const msg = { nb, nm, nh, bands: !!bands, playing, pod: podMode, vis: true, theme };
        const key2 = `${nb.toFixed(3)}|${nm.toFixed(3)}|${nh.toFixed(3)}|${playing}|${podMode}|${theme}|${cw}x${ch}`;
        if (key2 !== sent) { sent = key2; worker.postMessage({ inp: msg, size: [cw, ch] }); }
      } else {
      fxs.bass += (nb - fxs.bass) * .25; fxs.mid += (nm - fxs.mid) * .2; fxs.high += (nh - fxs.high) * .2;
      fxs.avgBass += (nb - fxs.avgBass) * .03;
      if (playing && bands && nb > fxs.avgBass * 1.35 + .08 && ms - fxs.lastBeat > 280) { fxs.pulse = 1; fxs.lastBeat = ms; }
      fxs.pulse *= .88;
      fxs.act += ((playing ? 1 : .06) - fxs.act) * .05;
      fxs.ph += (ms - (fxs.lastMs || ms)) / 1000 * (.5 + .7 * fxs.act);
      fxs.lastMs = ms;
      fxs.now = ms;
      if (podMode) fxs.voice += (nm * 1.4 - fxs.voice) * .15;
      fxs.pod = podMode;
      if (document.body.dataset.ftheme === '01') minimalBg(fx.getContext('2d'), cw, ch, fxs);
      else if (podMode) voiceWave(fx.getContext('2d'), cw, ch, fxs, cols);
      else weave(fx.getContext('2d'), cw, ch, fxs, cols);
      if (++fallbackFrames % 30 === 0) box.dataset.fxFrames = String(fallbackFrames);
      }
      // the vignette's breathing and the photo's slow zoom are CSS animations: the GPU runs them on its own
      // keep the agent's analyser running while this page shows (it stops a few seconds after the last ask)
      if (Date.now() - lastWant > 2000) {
        lastWant = Date.now();
        api('/spectrum', 'GET', 1500).then((r) => { if (!streaming() && r && r.b) { D.spectrum = r.b; D.spectrumAt = Date.now(); } }).catch(() => {});
      }
    }
    if (!reducedMotion.matches) raf = requestAnimationFrame(animate);
    box.append(
      h('div', 'ly-main', bgPhoto, h('div', 'ly-bgveil'), fx, vig, h('div', 'ly-top', h('div', 'ly-chipw', chip, h('span', 'ly-talk', h('b'), h('b'), h('b'))), h('div', 'ly-topr', vidBtn, lyrBtn, findBtn, trBtn, fsBtn)), h('div', 'ly-words', list, note, pod), extNote),
      h('div', 'ly-card', pic, h('div', 'ly-meta', title, artist), h('div', 'ly-prog', bar, times), ctl, ctl2, qHead, queue, sheet));
    // the next songs; tapping one plays it (Spotify connected in the settings)
    let qKey = '', lastQueue = [];
    function fillQueue(items, nowTitle) {
      let list2 = Array.isArray(items) ? items.filter((q) => q && q.name) : [];
      // right after a skip Spotify can answer with an empty queue for a moment: keep the last one, minus the song now playing
      if (!list2.length && nowTitle && lastQueue.length) list2 = lastQueue.filter((q) => q.name !== nowTitle);
      if (nowTitle) lastQueue = list2;
      const k = JSON.stringify(list2.map((q) => q.id));
      if (k === qKey) return;
      qKey = k;
      qHead.hidden = !list2.length;
      queue.replaceChildren(...list2.map((q) => {
        const row = h('button', 'ly-q', h('b', null, q.name), h('span', null, q.artist || ''));
        row.onclick = async () => {
          haptic();
          try {
            // a YouTube playlist item is played by the YouTube page itself (through the agent and the Chrome extension)
            const url = q.yt ? `${API}/browser/playlist/play?v=${encodeURIComponent(q.id)}` : `${API}/controls/spotify/action/play-queued?id=${encodeURIComponent(q.id)}`;
            const r = await fetch(url, { method: 'POST', cache: 'no-store', headers: PANEL_HEADERS });
            const j = await r.json();
            if (j && j.ok === false) toast(j.error || 'Não deu para tocar essa música.', 'err');
          } catch (_) { toast('Sem conexão com o PC.', 'err'); }
          setTimeout(() => { clearTimeout(timer); poll(); }, 1200);
        };
        return row;
      }));
    }
    // translation on/off, remembered on this panel
    let showTr = true;
    try { showTr = localStorage.getItem('federano.lyricsTr') !== '0'; } catch (_) {}
    const applyTr = () => { box.classList.toggle('ly-show-tr', showTr); trBtn.classList.toggle('on', showTr); };
    applyTr();
    trBtn.onclick = () => { haptic(); showTr = !showTr; applyTr(); try { localStorage.setItem('federano.lyricsTr', showTr ? '1' : '0'); } catch (_) {} active = -2; draw(); };

    let lastArtistPending = false, follow = false, alive = true, key = '', pendingKey = '', lines = [], active = -2, m = null, at = 0, artId = -1, timer = 0;
    const visible = () => pages[curPage] === page && !document.body.classList.contains('night');
    function syncCinema() {
      const enabled = cinemaReady;   // music, podcast and "Só ouvir" alike
      pic.classList.toggle('ly-cinema', enabled);
      pic.classList.toggle('ly-cinema-playing', enabled && alive && !!m?.playing && visible() && !idle() && !fullOnly && !reducedMotion.matches);
    }
    document.addEventListener('visibilitychange', syncCinema);
    if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', syncCinema);
    else reducedMotion.addListener(syncCinema);
    // offset: how far Windows' position runs behind the player's own clock (the agent measures it for Spotify)
    let offset = 0, clockSource = 'system', clockRate = 1, clockAdvancing = true, clockAd = false;
    const pos = () => {
      if (!m) return 0;
      const advancing = m.playing && (clockSource !== 'youtube' || clockAdvancing);
      const elapsed = advancing ? ((m.ageMs || 0) + performance.now() - at) * (clockSource === 'youtube' ? clockRate : 1) + offset : 0;
      return Math.max(0, Math.min(m.durMs || Infinity, m.posMs + elapsed));
    };

    // ---- controls: the PC's player through the media API (same as the media widget and the mirror)
    let holdUntil = 0;
    async function media(action, q = '', optimistic) {
      haptic();
      holdUntil = Date.now() + 1200;
      // A response already in flight contains the position from before this control was used.
      pollVersion++; pollController?.abort(); clearTimeout(timer);
      if (optimistic) optimistic();
      try {
        const r = await fetch(`${API}/media/${action}${q}`, { method: 'POST', cache: 'no-store', headers: PANEL_HEADERS });
        if (!r.ok) { timer = setTimeout(poll, 250); toast(action.startsWith('seek') ? 'Esse player não deixa pular pelo Windows.' : 'O player do PC não respondeu.', 'err'); return; }
        const j = await r.json();
        // Windows answers media controls with its own clock. YouTube's next report is authoritative.
        if (j.media && m && clockSource !== 'youtube') { m = { ...m, ...j.media }; at = performance.now(); showPlay(); active = -2; draw(); }
      } catch (_) { toast('Sem conexão com o PC.', 'err'); }
      clearTimeout(timer); timer = setTimeout(poll, clockSource === 'youtube' || action === 'next' || action === 'prev' ? 250 : 1000);
    }
    const showPlay = () => {
      bPlay.innerHTML = m && m.playing ? SVG.pause : SVG.play;
      box.classList.toggle('ly-paused', !!m && !m.playing);
      if (m) chip.textContent = `● ${podMode ? (box.classList.contains('ly-video') ? 'Vídeo' : 'Podcast') : (m.app || 'PC')} · ${m.playing ? 'tocando' : 'pausado'}`;
      syncCinema();
    };
    const jumpTo = (ms) => { if (!m) return; m = { ...m, posMs: Math.max(0, Math.min(m.durMs || Infinity, ms)), ageMs: 0 }; at = performance.now(); active = -2; draw(); };
    bPlay.onclick = () => media('playpause', '', () => { if (m) { m = { ...m, posMs: pos(), ageMs: 0, playing: !m.playing }; at = performance.now(); showPlay(); } });
    let backMs = 10000, fwdMs = 10000;
    const setSkips = (b, f) => {
      if (b === backMs && f === fwdMs) return;
      backMs = b; fwdMs = f;
      bBack.innerHTML = SVG.back.replace('>10<', `>${b / 1000}<`); bFwd.innerHTML = SVG.fwd.replace('>10<', `>${f / 1000}<`);
      bBack.setAttribute('aria-label', `Voltar ${b / 1000} segundos`); bBack.title = bBack.getAttribute('aria-label');
      bFwd.setAttribute('aria-label', `Avançar ${f / 1000} segundos`); bFwd.title = bFwd.getAttribute('aria-label');
    };
    bBack.onclick = () => media('seekby', `?ms=-${backMs}`, () => jumpTo(pos() - backMs));
    bFwd.onclick = () => media('seekby', `?ms=${fwdMs}`, () => jumpTo(pos() + fwdMs));
    bPrev.onclick = () => media('prev');
    bNext.onclick = () => media('next');
    // ---- Spotify modes: the state comes from the agent (Spotify's own), a tap changes it and shows it at once
    let pState = null;
    const showModes = () => {
      const st = pState || {};
      bShuf.classList.toggle('on', !!st.shuffle);
      bRep.classList.toggle('on', st.repeat === 'track' || st.repeat === 'context');
      bRep.innerHTML = st.repeat === 'track' ? SVG.repeatOne : SVG.repeat;
      bRep.setAttribute('aria-label', st.repeat === 'track' ? 'Repetindo esta música' : st.repeat === 'context' ? 'Repetindo a playlist' : 'Repetir');
      bLike.classList.toggle('on', st.liked === true);
      bLike.innerHTML = st.liked === true ? SVG.heartOn : SVG.heart;
      bLike.setAttribute('aria-label', st.liked === true ? 'Descurtir' : 'Curtir');
    };
    async function loadModes() {
      try {
        const r = await fetch(`${API}/controls/spotify/player`, { cache: 'no-store', headers: PANEL_HEADERS });
        const j = await r.json();
        if (j && j.connected) { pState = j; showModes(); }
      } catch (_) {}
    }
    async function spAct(action, optimistic) {
      haptic();
      if (pState && optimistic) { optimistic(pState); showModes(); }
      try {
        const r = await fetch(`${API}/controls/spotify/action/${action}`, { method: 'POST', cache: 'no-store', headers: PANEL_HEADERS });
        const j = await r.json();
        if (j && j.ok === false) toast(/403/.test(j.error || '') ? 'O Spotify recusou: reconecte o Spotify nas configurações do PC.' : (j.error || 'O Spotify não respondeu.'), 'err');
      } catch (_) { toast('Sem conexão com o PC.', 'err'); }
      setTimeout(loadModes, 600);
    }
    const replay = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
    bShuf.onclick = () => { replay(bShuf, 'ly-spin'); spAct('shuffle', (st) => { st.shuffle = !st.shuffle; }); };
    bRep.onclick = () => spAct('repeat', (st) => { st.repeat = st.repeat === 'off' ? 'context' : st.repeat === 'context' ? 'track' : 'off'; });
    bLike.onclick = () => { spAct('like', (st) => { st.liked = !st.liked; }); if (pState && pState.liked) replay(bLike, 'ly-pop'); };
    // ---- the playlist picker: the account's playlists over the card; a tap plays one
    async function openLists() {
      haptic(); sheet.hidden = false; plNote.textContent = 'Carregando…'; plList.replaceChildren();
      try {
        const r = await fetch(`${API}/controls/spotify/playlists`, { cache: 'no-store', headers: PANEL_HEADERS });
        const j = await r.json();
        if (!j || !j.connected) { plNote.textContent = j && j.reconnect ? 'Reconecte o Spotify nas configurações do PC para ver suas playlists.' : 'O Spotify não respondeu.'; return; }
        plNote.textContent = j.items.length ? '' : 'Nenhuma playlist na sua conta.';
        plList.replaceChildren(...j.items.map((pl) => {
          const pic = h('i', 'ly-pimg');
          if (pl.image) pic.style.backgroundImage = `url("${String(pl.image).replace(/"/g, '')}")`;
          const row = h('button', 'ly-prow', pic, h('span', null, h('b', null, pl.name), h('small', null, [pl.owner, pl.tracks != null ? `${pl.tracks} músicas` : ''].filter(Boolean).join(' · '))));
          row.onclick = async () => {
            haptic();
            try {
              const r2 = await fetch(`${API}/controls/spotify/action/play-playlist?id=${encodeURIComponent(pl.id)}`, { method: 'POST', cache: 'no-store', headers: PANEL_HEADERS });
              const j2 = await r2.json();
              if (j2 && j2.ok === false) toast(j2.error || 'O Spotify não tocou essa playlist.', 'err');
              else { sheet.hidden = true; toast(`Tocando "${pl.name}"`); }
            } catch (_) { toast('Sem conexão com o PC.', 'err'); }
            setTimeout(() => { clearTimeout(timer); poll(); }, 1200);
          };
          return row;
        }));
      } catch (_) { plNote.textContent = 'Sem conexão com o PC.'; }
    }
    bLists.onclick = openLists;
    plClose.onclick = () => { haptic(); sheet.hidden = true; };
    const setPod = (on) => {
      podMode = on; box.classList.toggle('ly-podcast', on); pod.hidden = !on;
      if (on) artTrack = '';
      syncCinema();
      setSkips(on ? 15000 : 10000, on ? 30000 : 10000);
      bPrev.setAttribute('aria-label', on ? 'Episódio anterior' : 'Música anterior'); bNext.setAttribute('aria-label', on ? 'Próximo episódio' : 'Próxima música');
    };
    setPod(false);
    // tap a line: the song jumps there (like Spotify)
    // scrolling the lyrics by hand: the page stops following the song for a while, so a later line can be picked
    let handUntil = 0;
    const byHand = () => { handUntil = Date.now() + 6000; inner.style.transition = 'none'; inner.style.transform = ''; };
    // jump the scroll to the new place at once, then let the lines slide there smoothly on the GPU (FLIP)
    function glide(top) {
      const from = list.scrollTop;
      if (Math.abs(top - from) < 2) return;
      list.scrollTop = top;
      const d = list.scrollTop - from;
      inner.style.transition = 'none';
      inner.style.transform = `translate3d(0,${d.toFixed(1)}px,0)`;
      void inner.offsetHeight;
      inner.style.transition = 'transform .5s cubic-bezier(.25,.8,.3,1)';
      inner.style.transform = 'translate3d(0,0,0)';
    }
    for (const ev of ['touchstart', 'touchmove', 'wheel', 'pointerdown']) list.addEventListener(ev, byHand, { passive: true });
    list.addEventListener('click', (e) => {
      const el = e.target.closest('.ly-line'); if (!el || el.dataset.t == null) return;
      const t = +el.dataset.t;
      handUntil = 0;   // a line was picked: follow the song again from there
      media('seek', `?ms=${Math.max(0, t - 200)}`, () => jumpTo(t));
    });
    // tap the progress bar: jump to that point
    bar.addEventListener('click', (e) => {
      if (!m || !(m.durMs > 0)) return;
      const r = bar.getBoundingClientRect(), t = Math.round((e.clientX - r.left) / r.width * m.durMs);
      media('seek', `?ms=${t}`, () => jumpTo(t));
    });

    function setArt(src, isArtist) {
      src = src || '';
      box.classList.toggle('ly-artist-photo', !!isArtist);
      if (!src) artTrack = '';
      if (img.dataset.src === src) { syncCinema(); return; }
      if (img.dataset.src) { pic.classList.remove('ly-wipe'); void pic.offsetWidth; pic.classList.add('ly-wipe'); }
      const version = ++artVersion;
      cinemaReady = false;
      artLayers.forEach((layer) => layer.removeAttribute('src'));
      syncCinema();
      img.dataset.src = src;
      box.classList.toggle('ly-noart', !src);
      img.onload = () => {
        if (!alive || version !== artVersion || !src || img.currentSrc !== img.src) return;
        paintBg(img);
        artLayers.forEach((layer) => { layer.src = img.currentSrc || img.src; });
        cinemaReady = true; syncCinema();
      };
      img.onerror = () => {
        if (!alive || version !== artVersion) return;
        cinemaReady = false; artLayers.forEach((layer) => layer.removeAttribute('src'));
        box.classList.add('ly-noart'); paintBg(null); syncCinema();
      };
      if (src) img.src = src; else { img.removeAttribute('src'); paintBg(null); }
    }
    function tint() {
      // the background takes the cover's colour (same-origin /api/art, so it can be read)
      if (!m || m.artId === artId) return;
      artId = m.artId;
      const probe = new Image();
      probe.onload = () => {
        // the whole page takes the cover's colours: background, card, lines, bar, buttons, labels
        let pal;
        try { pal = coverPalette(probe); } catch (_) { return; }
        cols = pal.map((c) => c.join(','));
        if (worker) worker.postMessage({ cols });
        const [a, b2] = pal, dark = (c, k) => `rgb(${c.map((v) => Math.round(v * k)).join(',')})`;
        box.style.setProperty('--ly-bg', dark(a, .34));
        box.style.setProperty('--ly-bg2', dark(b2, .16));
        box.style.setProperty('--ly-accent', `rgb(${a.join(',')})`);
        box.style.setProperty('--ly-accent2', `rgb(${b2.join(',')})`);
        box.style.setProperty('--ly-card', dark(a, .12));
      };
      probe.src = `${API}/art?v=${m.artId}`;
    }
    function fillLines(data) {
      inner.replaceChildren(); lines = []; active = -2;
      box.classList.remove('ly-plain', 'ly-none');
      note.textContent = ''; findBtn.hidden = true;
      const tr = Array.isArray(data?.trans) ? data.trans : null;
      trBtn.hidden = !tr;
      const line = (text, i, cls) => { const el = h('div', 'ly-line' + (cls || ''), h('span', 'ly-txt', text)); if (tr && tr[i]) el.append(h('span', 'ly-tl', tr[i])); return el; };
      if (!data || !data.found || data.instrumental || (!data.lines?.length && !data.plain)) {
        box.classList.add('ly-none');
        note.textContent = data?.instrumental ? 'Instrumental' : 'Letra não encontrada para esta música.';
        findBtn.hidden = !!data?.instrumental || box.classList.contains('ly-video');
        return;
      }
      if (data.lines?.length) {
        lines = data.lines.map((l, i) => { const el = line(l.text || '♪', i, l.text ? '' : ' ly-gap'); el.dataset.t = l.t; return { t: l.t, el }; });
        inner.append(...lines.map((l) => l.el));
      } else {
        box.classList.add('ly-plain');
        inner.append(...data.plain.split('\n').map((t, i) => line(t.trim() || ' ', i)));
      }
      list.scrollTop = 0;
    }
    function draw() {
      if (!m) return;
      const p = pos(), c = clock(p);
      if (now.textContent !== c) now.textContent = c;
      fill.style.width = m.durMs > 0 ? (p / m.durMs * 100).toFixed(2) + '%' : '0';
      lineCheck();
    }
    function lineCheck() {
      if (!m || !lines.length) return;
      if (clockSource === 'youtube' && clockAd) {
        if (active !== -2) { lines.forEach((l) => l.el.classList.remove('on', 'past')); active = -2; }
        return;
      }
      const p = pos();
      let i = -1;
      for (let k = 0; k < lines.length; k++) { if (lines[k].t <= p + LEAD) i = k; else break; }
      const hand = Date.now() < handUntil;
      if (i === active && !(follow && !hand)) return;
      if (i !== active) {
        if (i > active && active >= 0) wave();
        active = i;
        lines.forEach((l, k) => { l.el.classList.toggle('on', k === i); l.el.classList.toggle('past', k < i); });
      }
      follow = hand;   // after a hand scroll ends, go back to the line being sung once
      if (hand) return;
      // the line being sung goes to the middle
      const el = lines[Math.max(0, i)].el;
      // the line's place inside the scrolling list (the sliding inner block counts as the line's offset parent)
      const y = el.offsetTop + (el.offsetParent === inner ? inner.offsetTop : 0);
      glide(Math.max(0, Math.min(list.scrollHeight - list.clientHeight, y + el.offsetHeight / 2 - list.clientHeight / 2)));
    }
    let quietSince = 0, pollVersion = 0, pollController = null;
    async function poll() {
      if (!alive) return;
      clearTimeout(timer);
      const version = ++pollVersion;
      pollController?.abort(); pollController = null;
      if (visible() || !key) {
        const controller = pollController = new AbortController();
        try {
          const listen = (() => { try { return localStorage.getItem('federano.listenVideo') === '1'; } catch (_) { return false; } })();
          // A failed video lookup must be checked again after the agent's retry cache expires.
          const have = listen && !vidWords?.found ? '' : key;
          const r = await fetch(`${API}/lyrics/now?have=${encodeURIComponent(have)}${listen ? '&any=true' : ''}`, { cache: 'no-store', headers: PANEL_HEADERS, signal: controller.signal });
          if (!r.ok) throw new Error('Lyrics unavailable');
          const j = await r.json();
          if (!alive || version !== pollVersion) return;
          // "Só ouvir" ends when Spotify takes over or nothing has played for a minute (the gap between two clips of a
          // YouTube playlist does not end it, so the next clip is not offered again)
          if (j.playing) quietSince = 0; else if (!quietSince) quietSince = Date.now();
          if (j.media?.app === 'Spotify' || (quietSince && Date.now() - quietSince > 60000)) { try { localStorage.removeItem('federano.listenVideo'); } catch (_) {} }
          box.classList.toggle('ly-video', j.kind === 'video');
          if (!j.playing) {
            setPod(false); m = null; key = ''; box.classList.add('ly-idle'); title.textContent = 'Nada tocando no Spotify'; artist.textContent = ''; setArt('', false);
            chip.textContent = ''; trBtn.hidden = true; lastQueue = []; fillQueue([]);
            inner.replaceChildren(); lines = []; note.textContent = '';
          } else {
            box.classList.remove('ly-idle');
            m = j.media; at = performance.now();
            clockSource = j.clockSource || 'system';
            clockRate = Number.isFinite(j.clockRate) && j.clockRate > 0 && j.clockRate <= 16 ? j.clockRate : 1;
            clockAdvancing = typeof j.clockAdvancing === 'boolean' ? j.clockAdvancing : !!m.playing;
            clockAd = j.clockAd === true;
            offset = Number(j.posOffsetMs) || 0;
            lastArtistPending = !!j.artistPending;
            if (title.textContent !== m.title) { const meta = title.parentElement; meta.classList.remove('ly-swap'); void meta.offsetWidth; meta.classList.add('ly-swap'); }
            title.textContent = m.title; artist.textContent = [m.artist, m.album].filter(Boolean).join(' · ');
            if (m.app === 'Spotify') { fillQueue(j.queue, m.title); if (visible()) loadModes(); } else if (j.kind === 'video') fillQueue(j.queue || []); else { lastQueue = []; fillQueue([]); }
            chip.textContent = `● ${m.app || 'PC'} · ${m.playing ? 'tocando' : 'pausado'}`;
            total.textContent = m.durMs > 0 ? clock(m.durMs) : '';
            showPlay();
            if (j.kind === 'video') {
              if (j.key !== vidKey) { vidKey = j.key; vidWords = null; }
              if (j.lyrics) {
                if (!vidWords?.found && j.lyrics.found) key = ''; // A retry can bring words for the same video.
                vidWords = j.lyrics;
              }
              const has = !!(vidWords?.found && !vidWords.instrumental && (vidWords.lines?.length || vidWords.plain));
              lyrBtn.textContent = has ? (vidView === 'lyrics' ? 'Detalhes' : 'Letra') : (j.pending ? 'Letra…' : 'Buscar a letra');
              lyrBtn.disabled = !has && !!j.pending; lyrBtn.dataset.find = !has && !j.pending ? '1' : '';
              extNote.hidden = j.extension !== false;
              if (has && vidView === 'lyrics') {
                // the song's lyrics, shown like Spotify's; the picture is the video's own (YouTube, in high quality)
                j.lyrics = vidWords; j.pending = false; j.artistImage = j.image || null; j.artistPending = false;
              } else j.episode = { name: m.title, show: m.artist || m.app || 'Vídeo', publisher: 'Só o som · vídeo no PC', description: '', date: '', image: j.image || null, durationMs: m.durMs };
            }
            if ((j.kind === 'episode' || j.kind === 'video') && j.episode) {
              const ep = j.episode;
              setPod(true);
              title.textContent = ep.name || m.title; artist.textContent = ep.show || m.artist || '';
              chip.textContent = `● ${j.kind === 'video' ? 'Vídeo' : 'Podcast'} · ${m.playing ? 'tocando' : 'pausado'}`;
              pShow.textContent = ep.show || '';
              if (pName.dataset.t !== (ep.name || m.title)) { pName.dataset.t = ep.name || m.title; pName.replaceChildren(...pName.dataset.t.split(' ').flatMap((w, j) => { const s2 = h('span', 'ly-w', w); s2.style.animationDelay = (j * 80) + 'ms'; return [s2, ' ']; })); }
              pMeta.textContent = [niceDate(ep.date), ep.durationMs > 0 ? longTime(ep.durationMs) : '', ep.publisher].filter(Boolean).join(' · ');
              pDesc.textContent = ep.description || '';
              if (j.kind === 'video') fillQueue(j.queue || []); else { lastQueue = []; fillQueue([]); }
              setArt(ep.image || (m.artId ? `${API}/art?v=${m.artId}` : ''), false);
              tint();
              // a video whose lyrics are still on their way keeps asking for them (no key yet)
              if (j.key !== key && !(j.kind === 'video' && j.pending)) { key = j.key; pendingKey = ''; inner.replaceChildren(); lines = []; active = -2; trBtn.hidden = true; note.textContent = ''; box.classList.remove('ly-plain', 'ly-none'); }
              draw();
              timer = setTimeout(poll, !visible() ? 8000 : j.kind === 'video' ? 1000 : 4000);   // a video playlist changes clips often
              return;
            }
            setPod(false);
            const nextArtTrack = j.key || `${m.app}|${m.title}|${m.artist}`;
            if (j.artistPending && nextArtTrack !== artTrack) setArt(m.artId ? `${API}/art?v=${m.artId}` : '', false);
            artTrack = nextArtTrack;
            if (!j.artistPending) setArt(j.artistImage || (m.artId ? `${API}/art?v=${m.artId}` : ''), !!j.artistImage);
            tint();
            if (j.key !== key) {
              if (j.lyrics) { key = j.key; pendingKey = ''; fillLines(j.lyrics); }
              else if (j.pending && pendingKey !== j.key) {
                // the new song shows at once; its lyrics arrive on the next calls
                pendingKey = j.key; inner.replaceChildren(); lines = []; active = -2; trBtn.hidden = true;
                box.classList.remove('ly-plain', 'ly-none'); note.textContent = 'Carregando a letra…';
              }
            }
            draw();
          }
        } catch (_) {}
      }
      if (!alive || version !== pollVersion) return;
      timer = setTimeout(poll, pendingKey || lastArtistPending ? 400 : !visible() ? 8000 : clockSource === 'youtube' ? 1000 : 4000);
    }
    // the shared media state streamed by the agent (pokes on every change): title, play/pause and position follow it at
    // once; a new song asks for its lyrics right away instead of waiting for the next poll
    function follow2() {
      const s = liveMedia;
      if (!s || !m || !s.title) return;
      const lk = `${s.app}|${s.title}`;
      if (lk !== lastLive) {
        lastLive = lk;
        // the song changed on the PC: ask for it (and its lyrics) now
        if ((s.title !== m.title || s.app !== m.app) && !pollNow.pending) { pollNow.pending = true; clearTimeout(timer); poll().finally(() => { pollNow.pending = false; }); }
      }
      if (s.title !== m.title || s.app !== m.app) return;
      // The global media feed uses Windows' clock. It must not overwrite the YouTube extension's newer position.
      if (clockSource === 'youtube') return;
      if (Date.now() < holdUntil) return;   // a control just used: its own answer is newer
      const p = s.posMs + (s.playing ? performance.now() - s.at : 0);
      if (s.playing !== m.playing || Math.abs(p + (s.playing ? offset : 0) - pos()) > 300) {
        m = { ...m, playing: s.playing, posMs: p, ageMs: 0, durMs: s.durMs || m.durMs }; at = performance.now();
        showPlay(); active = -2;
      }
    }
    const pollNow = { pending: false };
    let lastLive = '';
    // Tema 01 reserves space below the lyrics. Re-centre the same line when that reading area changes.
    const themeChanged = () => { active = -2; draw(); };
    // "Só ouvir" chosen in the video pop-up: ask the PC now instead of at the next poll
    const listenNow = () => { clearTimeout(timer); key = ''; poll(); };   // no key: asked even before the page is in view
    window.addEventListener('federano-listen', listenNow);
    window.addEventListener('federano-theme', themeChanged);
    const ticker = setInterval(() => { syncCinema(); if (visible()) { follow2(); draw(); } }, 150);
    poll();
    return {
      update() {},
      destroy() {
        alive = false; pollVersion++; pollController?.abort(); artVersion++; img.onload = null; img.onerror = null; artLayers.forEach((layer) => layer.removeAttribute('src')); syncCinema();
        clearTimeout(timer); clearInterval(ticker); cancelAnimationFrame(raf);
        window.removeEventListener('federano-theme', themeChanged); window.removeEventListener('federano-listen', listenNow); document.removeEventListener('visibilitychange', syncCinema);
        if (reducedMotion.removeEventListener) reducedMotion.removeEventListener('change', syncCinema); else reducedMotion.removeListener(syncCinema);
        if (worker) worker.terminate();
      },
    };
  },
};
