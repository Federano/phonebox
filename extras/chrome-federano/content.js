// Federano extension, in each page.
// - Every second, tells the Federano agent on this PC whether this tab plays a video (on YouTube also its id and time,
//   for "abrir no YouTube do tablet"). On other sites nothing is sent but "playing": no address, no title.
// - When the agent answers mirror=true (the tablet asked to mirror and this is the tab that was playing), this page
//   draws its own video into a canvas and sends the frames: only the video, whatever tab or window is in front on the
//   PC. Sound stays on the PC. It follows the next video in the same tab.
(() => {
  const FPS = 30, MAX_W = 960, QUALITY = 0.72;
  // Federano economy mode (switched on the tablet): fewer and smaller frames, less work for the PC
  let eco = false, lastSentAt = 0;   // the page encodes on its own (busy) thread: a smaller picture keeps up
  const onYouTube = /(^|\.)youtube\.com$/.test(location.hostname);
  // Federano: on a Meet call the tablet shows everyone, as the grid is on the PC (all the call's videos), not one video
  const onMeet = location.hostname === 'meet.google.com';
  function meetTiles() {
    const tiles = [];
    for (const v of document.querySelectorAll('video')) {
      if (v.readyState < 2 || !v.videoWidth) continue;
      const r = v.getBoundingClientRect();
      const x = Math.max(0, r.left), y = Math.max(0, r.top), w = Math.min(innerWidth, r.right) - x, h = Math.min(innerHeight, r.bottom) - y;
      if (w * h >= 2000) tiles.push({ v, r, x, y, w, h });
    }
    if (!tiles.length) return null;
    const x0 = Math.min(...tiles.map((t) => t.x)), y0 = Math.min(...tiles.map((t) => t.y));
    const x1 = Math.max(...tiles.map((t) => t.x + t.w)), y1 = Math.max(...tiles.map((t) => t.y + t.h));
    return { tiles, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  let grid = null, gridCtx = null;
  // Federano Tema 01: everyone in the call as tiles (black, red accent), the camera where it is on, the initial and the
  // name where it is off. Meet's participant tiles carry data-participant-id (the outermost one of each person).
  const ICON_WORD = /^[a-z_]+$/;   // Material icon names inside the tile (mic_off, more_vert...)
  function meetPeople() {
    const seen = new Set(), out = [];
    for (const el of document.querySelectorAll('[data-participant-id]')) {
      const id = el.getAttribute('data-participant-id');
      if (!id || seen.has(id) || el.parentElement?.closest('[data-participant-id]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width * r.height < 4000 || r.bottom < 0 || r.top > innerHeight) continue;
      seen.add(id);
      const v = [...el.querySelectorAll('video')].find((x) => x.readyState >= 2 && x.videoWidth && x.getBoundingClientRect().width > 40 && getComputedStyle(x).display !== 'none' && getComputedStyle(x).visibility !== 'hidden');
      const text = (el.innerText || '').replace(/\b[a-z]+(?:_[a-z]+)+/g, '\n');   // drop Material icon names (mic_off...)
      const name = text.split('\n').map((s) => s.trim()).filter((s) => s && !ICON_WORD.test(s) && s.length < 60).pop() || '';
      out.push({ v, name, muted: /mic_off/.test(el.innerText || '') });
    }
    return out;
  }
  function themedFrame(people) {
    const W = 1280, H = 800, gap = 14, pad = 18, n = people.length;
    // the column count that gives the biggest 16:9 tiles, then the tiles fill their cells
    let cols = 1, best = 0;
    for (let c = 1; c <= n; c++) {
      const r = Math.ceil(n / c), cw = (W - pad * 2 - gap * (c - 1)) / c, ch = (H - pad * 2 - gap * (r - 1)) / r;
      const a = Math.min(cw, ch * 16 / 9) * Math.min(ch, cw * 9 / 16);
      if (a > best) { best = a; cols = c; }
    }
    const rows = Math.ceil(n / cols);
    const tw = (W - pad * 2 - gap * (cols - 1)) / cols, th = (H - pad * 2 - gap * (rows - 1)) / rows;
    if (!grid || grid.width !== W || grid.height !== H) { grid = new OffscreenCanvas(W, H); gridCtx = grid.getContext('2d', { alpha: false }); }
    const g = gridCtx;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    people.forEach((p, i) => {
      const row = Math.floor(i / cols), inRow = row === rows - 1 ? n - row * cols : cols;
      const x = pad + (W - pad * 2 - (inRow * tw + gap * (inRow - 1))) / 2 + (i % cols) * (tw + gap), y = pad + row * (th + gap);
      g.save(); g.beginPath(); g.roundRect(x, y, tw, th, 16); g.clip();
      g.fillStyle = '#0b0b0e'; g.fillRect(x, y, tw, th);
      if (p.v) {
        const vw = p.v.videoWidth, vh = p.v.videoHeight, ar = tw / th;
        let sw = vw, sh = vh; if (vw / vh > ar) sw = vh * ar; else sh = vw / ar;
        g.drawImage(p.v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, x, y, tw, th);
      } else {
        const rad = Math.min(tw, th) * 0.2;
        g.fillStyle = 'rgba(255, 42, 79, .16)'; g.beginPath(); g.arc(x + tw / 2, y + th / 2 - 10, rad * 1.35, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#ff2a4f'; g.beginPath(); g.arc(x + tw / 2, y + th / 2 - 10, rad, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff'; g.font = `300 ${Math.round(rad)}px "Segoe UI", Roboto, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText((p.name.trim()[0] || '?').toUpperCase(), x + tw / 2, y + th / 2 - 8);
      }
      g.restore();
      g.strokeStyle = 'rgba(255, 255, 255, .08)'; g.lineWidth = 1; g.beginPath(); g.roundRect(x + .5, y + .5, tw - 1, th - 1, 16); g.stroke();
      // the name, bottom left, on a dark band so it reads over a camera too
      const fs = Math.max(14, Math.min(22, th / 14));
      g.font = `400 ${fs}px "Segoe UI", Roboto, sans-serif`; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      const label = (p.muted ? '🔇 ' : '') + p.name, lw = Math.min(tw - 24, g.measureText(label).width + 20);
      g.fillStyle = 'rgba(0, 0, 0, .55)'; g.beginPath(); g.roundRect(x + 12, y + th - fs - 26, lw, fs + 14, 8); g.fill();
      g.fillStyle = '#f4f4f6'; g.save(); g.beginPath(); g.rect(x + 12, y + th - fs - 26, lw - 10, fs + 14); g.clip();
      g.fillText(label, x + 22, y + th - 19); g.restore();
    });
    return grid;
  }
  // the call's videos drawn where they are on the page (each filling its tile, like Meet does): the fallback when
  // Meet's tiles cannot be found
  function meetFrame() {
    const people = meetPeople();
    if (people.length) return themedFrame(people);
    const m = meetTiles();
    if (!m) return null;
    const W = Math.round(m.w), H = Math.round(m.h);
    if (!grid || grid.width !== W || grid.height !== H) { grid = new OffscreenCanvas(W, H); gridCtx = grid.getContext('2d', { alpha: false }); }
    gridCtx.fillStyle = '#000'; gridCtx.fillRect(0, 0, W, H);
    for (const t of m.tiles) {
      const vw = t.v.videoWidth, vh = t.v.videoHeight, ar = t.r.width / t.r.height;
      let sw = vw, sh = vh;
      if (vw / vh > ar) sw = vh * ar; else sh = vw / ar;   // cover: crop the picture to the tile's shape
      const sx = (vw - sw) / 2 + (t.x - t.r.left) / t.r.width * sw, sy = (vh - sh) / 2 + (t.y - t.r.top) / t.r.height * sh;
      gridCtx.drawImage(t.v, sx, sy, sw * t.w / t.r.width, sh * t.h / t.r.height, t.x - m.x, t.y - m.y, t.w, t.h);
    }
    return grid;
  }
  const youTubeId = () => {
    const u = new URL(location.href);
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  };

  // Federano "Só ouvir": the videos after the playing one in YouTube's playlist panel (a mix or a playlist), for the tablet
  function playlistNext() {
    const rows = [...document.querySelectorAll('ytd-playlist-panel-video-renderer')];
    const at = rows.findIndex((r) => r.hasAttribute('selected'));
    if (at < 0) return null;
    return rows.slice(at + 1, at + 11).map((r) => {
      const href = r.querySelector('a#wc-endpoint')?.getAttribute('href') || '';
      const v = (href.match(/[?&]v=([A-Za-z0-9_-]{11})/) || [])[1] || '';
      return { v, t: (r.querySelector('#video-title')?.textContent || '').trim().slice(0, 150), c: (r.querySelector('#byline')?.textContent || '').trim().slice(0, 80) };
    }).filter((q) => q.v && q.t);
  }
  // the tablet picked one of them: the same link YouTube's own list uses
  function playFromList(v) {
    const a = [...document.querySelectorAll('ytd-playlist-panel-video-renderer a#wc-endpoint')].find((x) => (x.getAttribute('href') || '').includes('v=' + v));
    if (a) a.click();
  }

  // the biggest video on the page, playing ones first
  function mainVideo(minReady = 2) {
    let best = null, bestScore = 0;
    for (const v of document.querySelectorAll('video')) {
      const w = v.videoWidth || v.clientWidth, h = v.videoHeight || v.clientHeight;
      if (w * h < 20000 || v.readyState < minReady) continue;
      const score = w * h * (v.paused ? 1 : 10);
      if (score > bestScore) { best = v; bestScore = score; }
    }
    return best;
  }

  let mirroring = false;
  let port = null;
  const waiting = new WeakSet();

  function report() {
    // A buffering player may temporarily have no decoded frame, but must still stop the lyric clock.
    if (onMeet && !mainVideo(0)) { meetReport(); return; }
    const v = mainVideo(0);
    if (!v) { if (mirroring) stopMirror(); return; }
    const id = onYouTube ? youTubeId() : null;
    // During YouTube's in-page navigation the URL changes before the old player is replaced.
    const pageId = onYouTube && location.pathname === '/watch'
      ? document.querySelector('ytd-watch-flexy[video-id]')?.getAttribute('video-id') : null;
    if (pageId && pageId !== id) return;
    if (v.paused && !id && !mirroring) return;
    const msg = { type: 'federano-video', playing: !v.paused && !v.ended, rect: videoRect(v) };
    if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) {
      msg.v = id; msg.t = Number.isFinite(v.currentTime) ? Math.max(0, v.currentTime) : 0;
      msg.rate = Number.isFinite(v.playbackRate) && v.playbackRate > 0 ? v.playbackRate : 1;
      msg.ad = !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting, .html5-video-player.ad-showing, .html5-video-player.ad-interrupting');
      msg.advancing = msg.playing && v.playbackRate > 0 && !v.seeking && !waiting.has(v) && v.readyState >= 3 && !msg.ad;
      msg.title = (document.title || '').replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');
      const next = playlistNext();
      if (next) msg.queue = next;
    }
    try {
      chrome.runtime.sendMessage(msg, (answer) => {
        if (chrome.runtime.lastError || !answer || (id && id !== youTubeId()) || v !== mainVideo(0)) return;
        if (answer.pause && !v.paused) v.pause();
        if (answer.play) playFromList(answer.play);
        if (answer.mirror && !mirroring) begin();
        else if (!answer.mirror && mirroring) stopMirror();
        else if (answer.tabCapture && pagePipeRunning()) stopPagePipe();   // the tab capture took over
      });
    } catch (_) { stopMirror(); /* extension reloaded: this page's script is orphaned until the tab reloads */ }
  }

  // Meet with no camera on: still a "video" for the PC (the tiles), so the tablet can show the call
  function meetReport() {
    if (!meetPeople().length) { if (mirroring) stopMirror(); return; }
    try {
      chrome.runtime.sendMessage({ type: 'federano-video', playing: true, rect: null }, (answer) => {
        if (chrome.runtime.lastError || !answer) return;
        if (answer.mirror && !mirroring) begin();
        else if (!answer.mirror && mirroring) stopMirror();
      });
    } catch (_) { stopMirror(); }
  }

  // where the video is in the page, as fractions (the tab capture crops its frames to it)
  function videoRect(v) {
    if (onMeet) { const m = meetTiles(); return m && innerWidth && innerHeight ? { fx: m.x / innerWidth, fy: m.y / innerHeight, fw: m.w / innerWidth, fh: m.h / innerHeight, ar: m.w / m.h } : null; }
    if (document.fullscreenElement) return { fx: 0, fy: 0, fw: 1, fh: 1, ar: innerWidth / innerHeight };
    const r = v.getBoundingClientRect();
    if (!innerWidth || !innerHeight) return null;
    const x = Math.max(0, r.left), y = Math.max(0, r.top);
    const w = Math.min(innerWidth, r.right) - x, h = Math.min(innerHeight, r.bottom) - y;
    if (w <= 0 || h <= 0) return null;
    // the picture inside the element (letterboxing), so the tablet shows the picture, not black bars
    let px = x, py = y, pw = w, ph = h;
    if (v.videoWidth && v.videoHeight && w === r.width && h === r.height) {
      const ar = v.videoWidth / v.videoHeight;
      if (w / h > ar) { pw = h * ar; px = x + (w - pw) / 2; } else { ph = w / ar; py = y + (h - ph) / 2; }
    }
    return { fx: px / innerWidth, fy: py / innerHeight, fw: pw / innerWidth, fh: ph / innerHeight, ar: innerWidth / innerHeight };
  }

  // the tablet accepted: the tab capture if Chrome allows it (Federano icon clicked on this tab), else the page draws
  function begin() {
    mirroring = true;
    if (onMeet) { startMirror(); return; }   // the Meet is drawn by this page in the tablet's theme, not tab-captured
    try {
      chrome.runtime.sendMessage({ type: 'federano-mirror-start' }, (answer) => {
        if (chrome.runtime.lastError) { startMirror(); return; }
        if (!(answer && answer.tabCapture) && mirroring) startMirror();
      });
    } catch (_) { startMirror(); }
  }

  // ---------------------------------------------------------------- frames of this tab's video
  let timer = 0, busy = false, canvas = null, ctx = null, tainted = false;
  let reader = null, readerVideo = null, lastSent = 0;

  function startMirror() {
    if (tainted) return;
    mirroring = true;
    try {
      port = chrome.runtime.connect({ name: 'federano-frames' });
      port.onMessage.addListener((m) => { if (m && typeof m.eco === 'boolean') { eco = m.eco; return; } if (m && m.tabCapture) stopPagePipe(); else if (m && m.mirror === false) stopMirror(); else if (m && m.ready) busy = false; });
      port.onDisconnect.addListener(() => { port = null; stopMirror(); });
    } catch (_) { mirroring = false; return; }
    if (!startFramePipe()) timer = setInterval(sendFrame, Math.round(1000 / FPS));
  }

  // The video's own decoded frames (captureStream + MediaStreamTrackProcessor) drive the capture. Unlike timers, they
  // are not slowed to once a second when the tab is in the background or the window is covered.
  function startFramePipe() {
    if (onMeet) return false;   // the Meet grid is drawn from all its videos, a frame at a time
    const v = mainVideo();
    if (!v || typeof MediaStreamTrackProcessor !== 'function' || typeof v.captureStream !== 'function') return false;
    let track;
    try { track = v.captureStream().getVideoTracks()[0]; } catch (_) { return false; }
    if (!track) return false;
    const r = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
    reader = r; readerVideo = v;
    (async () => {
      while (mirroring && reader === r) {
        let res;
        try { res = await r.read(); } catch (_) { break; }
        if (res.done) break;
        const frame = res.value;
        const now = performance.now();
        if (busy || !port || now - lastSent < 1000 / FPS) { frame.close(); continue; }
        lastSent = now;
        busy = true;
        try { await encodeAndSend(frame, frame.displayWidth, frame.displayHeight, Date.now()); }
        catch (e) { busy = false; if (e && e.name === 'SecurityError') { tainted = true; stopMirror(); } }
        finally { frame.close(); }
      }
      // the track ended (next video in the same tab): start again on the current video
      if (mirroring && reader === r) { reader = null; readerVideo = null; if (!startFramePipe()) timer = setInterval(sendFrame, Math.round(1000 / FPS)); }
    })();
    return true;
  }

  function stopMirror() {
    mirroring = false;
    stopPagePipe();
  }

  const pagePipeRunning = () => !!(port || timer || reader);

  function stopPagePipe() {
    clearInterval(timer); timer = 0; busy = false;
    if (reader) { try { reader.cancel(); } catch (_) {} reader = null; readerVideo = null; }
    if (port) { try { port.disconnect(); } catch (_) {} port = null; }
  }

  async function encodeAndSend(source, srcW, srcH, ts) {
    const now = performance.now();
    if (eco && now - lastSentAt < 1000 / 12) { busy = false; return; }
    lastSentAt = now;
    const scale = Math.min(1, (eco ? 640 : MAX_W) / srcW);
    const w = Math.round(srcW * scale), h = Math.round(srcH * scale);
    if (!canvas || canvas.width !== w || canvas.height !== h) { canvas = new OffscreenCanvas(w, h); ctx = canvas.getContext('2d', { alpha: false }); }
    ctx.drawImage(source, 0, 0, w, h);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY });
    const b64 = await toBase64(blob);
    if (port) port.postMessage({ frame: b64, ts }); else busy = false;   // "ready" from the worker frees the next frame
  }

  function toBase64(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => { const s = String(r.result); res(s.slice(s.indexOf(',') + 1)); };
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  }

  async function sendFrame() {
    if (busy || !port) return;
    if (onMeet) {
      const g = meetFrame();
      if (!g) return;
      busy = true;
      try { await encodeAndSend(g, g.width, g.height, Date.now()); } catch (_) { busy = false; }
      return;
    }
    const v = mainVideo();
    if (!v || !v.videoWidth) return;
    busy = true;
    try {
      await encodeAndSend(v, v.videoWidth, v.videoHeight, Date.now());
    } catch (e) {
      busy = false;
      // a video from another site without permission (or protected, like Netflix) cannot be read: give up on it
      if (e && e.name === 'SecurityError') { tainted = true; stopMirror(); }
    }
  }

  setInterval(report, 1000);
  // the next video in the same tab may be a new <video> element: follow it
  setInterval(() => { if (mirroring && reader && readerVideo && mainVideo() !== readerVideo) { const r = reader; reader = null; try { r.cancel(); } catch (_) {} if (!startFramePipe()) timer = timer || setInterval(sendFrame, Math.round(1000 / FPS)); } }, 1000);
  for (const e of ['play', 'playing', 'pause', 'waiting', 'seeking', 'seeked', 'ratechange', 'ended', 'emptied', 'loadedmetadata', 'loadeddata']) {
    document.addEventListener(e, (event) => {
      const v = event.target;
      if (v?.tagName === 'VIDEO') {
        if (e === 'waiting') waiting.add(v);
        else if (e === 'playing' || e === 'loadeddata' || e === 'emptied') waiting.delete(v);
      }
      report();
    }, true);
  }
  document.addEventListener('yt-navigate-finish', report, true);
})();
