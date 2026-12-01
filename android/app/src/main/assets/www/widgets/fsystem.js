import { D, METRICS, chart, gpuMem, gpuOf, h, haptic, hist, metricText, rateStr } from '../main.js';
import { W } from '../registry.js';

// ---------------------------------------------------------------- Federano "Sistema"
// The approved preview (tools/previews/outras-telas): four metric buttons (CPU, Memória, GPU, Rede) on top; the one
// tapped fills the big chart (its last minute, on one scale); on the right, an overview of memory, GPU memory and network.
const ITEMS = [
  { k: 'cpu', label: 'CPU', title: 'Processador' },
  { k: 'ram', label: 'Memória', title: 'Memória RAM' },
  { k: 'gpu', label: 'GPU', title: 'Placa de vídeo' },
  { k: 'net', label: 'Rede', title: 'Rede' },
];
const r1 = (v) => (Math.round(v * 10) / 10).toLocaleString('pt-BR');

W.fsystem = {
  bare: true, needs: ['state'],
  create(box) {
    box.classList.add('w-fsys');
    let sel = 'cpu';
    try { sel = localStorage.getItem('federano.sysMetric') || 'cpu'; } catch (_) {}
    if (!ITEMS.some((i) => i.k === sel)) sel = 'cpu';
    const btns = ITEMS.map((it) => {
      const v = h('div', 'fs-val'), sub = h('p', 'fs-sub');
      const b = h('button', 'fs-metric', h('span', 'fs-lbl', it.label), v, sub);
      b.onclick = () => { haptic(); sel = it.k; try { localStorage.setItem('federano.sysMetric', sel); } catch (_) {} draw(); };
      return { it, b, v, sub };
    });
    const name = h('h3', 'fs-name'), big = h('b', 'fs-big'), extra = h('span', 'fs-extra'), cv = h('canvas', 'fs-cv');
    const over = h('div', 'fs-over');
    box.append(h('div', 'fs-metrics', ...btns.map((x) => x.b)),
      h('div', 'fs-layout',
        h('article', 'fs-card fs-main', h('span', 'fs-lbl', 'Histórico do último minuto'), name, h('div', 'fs-title', big, extra), h('div', 'fs-plot', cv), h('div', 'fs-axis', h('span', null, 'Há 60 s'), h('span', null, 'Agora'))),
        h('aside', 'fs-card fs-side', h('span', 'fs-lbl', 'Visão geral'), over, h('p', 'fs-hint', 'Toque em CPU, memória, GPU ou rede para trocar o gráfico.'))));
    const bar = (label, val, pct) => h('div', 'fs-bar', h('div', 'fs-bl', h('span', null, label), h('b', null, val)), h('div', 'fs-track', Object.assign(h('i'), { style: `width:${Math.max(0, Math.min(100, pct || 0)).toFixed(0)}%` })));
    function draw() {
      const s = D.state;
      if (!s) return;
      for (const x of btns) {
        const m = METRICS[x.it.k], [v, u] = metricText(m, s);
        x.v.replaceChildren(v, h('small', null, u));
        x.sub.textContent = x.it.k === 'ram' ? (m.sub(s) || '') : x.it.k === 'net' ? '↑ ' + rateStr(s.pc?.netUpBps) : (m.sub(s) || '');
        x.b.classList.toggle('on', x.it.k === sel);
        x.b.setAttribute('aria-pressed', String(x.it.k === sel));
      }
      const it = ITEMS.find((i) => i.k === sel), m = METRICS[sel], [v, u] = metricText(m, s);
      name.textContent = it.title;
      big.textContent = v + (u === '%' ? '%' : ' ' + u);
      extra.textContent = [m.title?.(s), m.sub(s)].filter(Boolean).join(' · ');
      chart(cv, [{ data: hist[m.hist || sel] || [], color: '#ff2a4f', max: m.max(s) }], { grid: true });
      const pc = s.pc || {}, g = gpuMem(gpuOf(s));
      over.replaceChildren(
        bar('Memória em uso', pc.ramTotalGb ? `${r1(pc.ramUsedGb)} / ${Math.round(pc.ramTotalGb)} GB` : '—', pc.ramTotalGb ? pc.ramUsedGb / pc.ramTotalGb * 100 : 0),
        bar('Memória da GPU', g ? `${r1(g.used)} / ${Math.round(g.total)} GB` : '—', g ? g.used / g.total * 100 : 0),
        ...(pc.disks || []).slice(0, 2).map((d) => bar(`Disco ${d.name}`, `${Math.round(d.usedGb)} / ${Math.round(d.totalGb)} GB`, d.totalGb ? d.usedGb / d.totalGb * 100 : 0)),
        bar('Uso da rede', `↓ ${rateStr(pc.netDownBps)} · ↑ ${rateStr(pc.netUpBps)}`, pc.netDownBps != null ? pc.netDownBps / METRICS.net.max(s) * 100 : 0));
    }
    return { update: draw };
  },
};
