import { D, api, currentProcessesSort, fillIcon, fmtMem, h, haptic, online, openSheet, registerProcessesSorter } from '../main.js';
import { W } from '../registry.js';

const number = (value, digits = 1) => Number.isFinite(value)
  ? value.toLocaleString('pt-BR', { maximumFractionDigits: digits }) : '—';
const memory = (value) => Number.isFinite(value) ? fmtMem(value) : '—';
const searchable = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');

// Keep the existing widget type and its process-sheet controls, including the allowKill option and protected PIDs.
W.processes = {
  needs: ['procs', 'state'],
  create(box, { o = {} }) {
    box.classList.add('fproc');
    const canKill = o.allowKill !== false;
    let alive = true, selected = '', sort = currentProcessesSort(), detail = null;
    let detailVersion = 0, detailBusy = '', detailAt = 0, detailError = false;
    const rows = new Map();

    const status = h('span', 'fproc-status');
    const heading = h('header', 'fproc-header', h('h2', null, 'Processos'), status);
    const summary = h('div', 'fproc-summary');
    const summaryValue = (label) => {
      const value = h('strong', null, '—');
      summary.append(h('div', null, value, h('span', null, label)));
      return value;
    };
    const cpu = summaryValue('CPU'), ram = summaryValue('memória em uso'), count = summaryValue('processos no PC');
    const search = h('input');
    search.type = 'search'; search.placeholder = 'Nome do aplicativo'; search.autocomplete = 'off';
    const sorting = h('select');
    for (const [value, label] of [['cpu', 'Maior uso de CPU'], ['mem', 'Maior uso de memória'], ['name', 'Nome']]) {
      const option = h('option', null, label); option.value = value; sorting.append(option);
    }
    sorting.value = sort;
    const list = h('div', 'fproc-list');
    list.setAttribute('role', 'group'); list.setAttribute('aria-label', 'Aplicativos em execução');
    const listNote = h('p', 'fproc-list-note');
    const tools = h('div', 'fproc-tools',
      h('label', 'fproc-field fproc-search', 'Procurar processo', search),
      h('label', 'fproc-field', 'Ordenar por', sorting));
    const columns = h('div', 'fproc-columns', h('span', null, 'Aplicativo'), h('span', null, 'CPU'), h('span', null, 'Memória'), h('span'));
    columns.setAttribute('aria-hidden', 'true');
    const listArea = h('section', 'fproc-list-area', tools, columns, list, listNote);

    const detailIcon = h('div', 'fproc-detail-icon');
    const detailTitle = h('h3', null, 'Selecione um aplicativo');
    const detailName = h('p', 'fproc-detail-name', 'Veja os recursos e as instâncias em execução.');
    const stats = h('dl', 'fproc-stats');
    const stat = (label) => {
      const value = h('dd', null, '—'); stats.append(h('div', null, h('dt', null, label), value)); return value;
    };
    const detailCpu = stat('CPU'), detailMemory = stat('Memória'), instances = stat('Instâncias'), pid = stat('PID'), state = stat('Estado');
    const control = h('button', 'fproc-control', canKill ? 'Detalhes e controles' : 'Detalhes das instâncias');
    control.type = 'button'; control.disabled = true;
    const detailNote = h('p', 'fproc-detail-note', 'Selecione uma linha para ver os detalhes do aplicativo.');
    const aside = h('aside', 'fproc-detail', detailIcon,
      h('div', 'fproc-detail-heading', h('span', 'fproc-label', 'Aplicativo selecionado'), detailTitle), detailName, stats, control, detailNote);
    aside.setAttribute('aria-label', 'Detalhes do aplicativo selecionado');
    box.append(heading, summary, h('div', 'fproc-main', listArea, aside));

    const groups = () => Array.isArray(D.procs?.groups) ? D.procs.groups.filter((g) => g && typeof g.name === 'string') : [];
    const current = () => groups().find((g) => g.name === selected);
    const renderDetail = () => {
      const g = current();
      if (!g) {
        detailTitle.textContent = 'Selecione um aplicativo'; detailName.textContent = 'Nenhum aplicativo selecionado.';
        detailIcon.replaceChildren(); detailIcon.style.background = '';
        for (const value of [detailCpu, detailMemory, instances, pid, state]) value.textContent = '—';
        control.disabled = true; detailNote.textContent = 'Selecione uma linha para ver os detalhes do aplicativo.';
        return;
      }
      detailTitle.textContent = g.title || g.name; detailName.textContent = g.name;
      detailCpu.textContent = Number.isFinite(g.cpu) ? number(g.cpu) + '%' : '—';
      detailMemory.textContent = memory(g.memMb); instances.textContent = number(g.count, 0);
      const same = detail?.name === selected;
      const items = same && Array.isArray(detail.instances) ? detail.instances : null;
      pid.textContent = items ? items.length === 1 ? String(items[0].pid) : items.length > 1 ? `${items.length} PIDs` : '—'
        : detailBusy === selected ? 'Carregando…' : '—';
      const locked = !!(g.locked || (same && detail.locked));
      state.textContent = online === false ? 'Últimos dados recebidos' : items?.length === 0 ? 'Encerrado' : locked ? 'Protegido pelo sistema' : 'Em execução';
      control.disabled = online === false;
      detailNote.textContent = online === false ? 'Reconecte o PC para atualizar os dados e acessar os controles.'
        : locked ? 'O sistema protege este aplicativo contra encerramento pelo painel.'
          : !canKill ? 'O encerramento de processos está desativado nas opções deste widget.'
            : detailError ? 'Não foi possível atualizar as instâncias. Tente abrir os detalhes novamente.'
              : 'Abra os detalhes para consultar cada instância. Encerrar exige confirmação.';
    };
    const refreshDetail = async (force = false) => {
      if (!alive || !current() || online === false || detailBusy === selected || (!force && Date.now() - detailAt < 1800)) return;
      const name = selected, version = ++detailVersion;
      detailBusy = name; detailError = false; detailAt = Date.now(); renderDetail();
      try {
        const data = await api('/procs/detail?name=' + encodeURIComponent(name));
        if (!alive || version !== detailVersion || selected !== name) return;
        if (!data || data.name !== name || !Array.isArray(data.instances)) throw new Error('Invalid process detail');
        detail = data;
      } catch (_) {
        if (alive && version === detailVersion) detailError = true;
      } finally {
        if (alive && version === detailVersion) { detailBusy = ''; renderDetail(); }
      }
    };
    const select = (name) => {
      if (name !== selected) {
        selected = name; detail = null; detailBusy = ''; detailError = false; detailAt = 0; detailVersion++;
        const g = current(); if (g) fillIcon(detailIcon, g);
      }
      for (const [key, row] of rows) row.setAttribute('aria-pressed', String(key === selected));
      renderDetail(); refreshDetail(true);
    };
    control.addEventListener('click', () => {
      const g = current(); if (!g || online === false) return;
      haptic(); openSheet(g, canKill);
    });

    const rowFor = (g) => {
      let row = rows.get(g.name);
      if (row) return row;
      row = h('button', 'fproc-row'); row.type = 'button'; row.dataset.process = g.name;
      const image = h('span', 'fproc-icon'); fillIcon(image, g);
      row.append(h('span', 'fproc-app', image, h('span', 'fproc-app-text', h('b'), h('small'))),
        h('span', 'fproc-number fproc-cpu'), h('span', 'fproc-number fproc-memory'), h('span', 'fproc-arrow', '›'));
      row.querySelector('.fproc-arrow').setAttribute('aria-hidden', 'true');
      row.addEventListener('click', () => { haptic(); select(row.dataset.process); });
      rows.set(g.name, row); return row;
    };
    const render = (kind) => {
      const data = D.procs, all = groups(), pc = D.state?.pc;
      box.classList.toggle('is-offline', online === false);
      status.textContent = online === false ? 'PC desconectado · últimos dados' : online ? `${D.state?.host || 'PC'} conectado` : 'Conectando ao PC…';
      cpu.textContent = Number.isFinite(pc?.cpu) ? number(pc.cpu, 0) + '%' : '—';
      ram.textContent = Number.isFinite(pc?.ramUsedGb) ? number(pc.ramUsedGb) + ' GB' : '—';
      count.textContent = number(data?.total, 0);
      const query = searchable(search.value.trim());
      const visible = all.filter((g) => searchable((g.title || '') + ' ' + g.name).includes(query)).sort((a, b) =>
        sort === 'name' ? (a.title || a.name).localeCompare(b.title || b.name, 'pt-BR')
          : sort === 'mem' ? (b.memMb || 0) - (a.memMb || 0) || (a.title || a.name).localeCompare(b.title || b.name, 'pt-BR')
            : (b.cpu || 0) - (a.cpu || 0) || (b.memMb || 0) - (a.memMb || 0));
      const keep = new Set(visible.map((g) => g.name));
      for (const [name, row] of rows) if (!keep.has(name)) { row.remove(); rows.delete(name); }
      list.querySelector('.fproc-empty')?.remove();
      // Federano: a text is written only when it changed, so the second-by-second refresh does not lay out 100+ rows
      const put = (el, v) => { if (el.textContent !== v) el.textContent = v; };
      for (const [index, g] of visible.entries()) {
        const row = rowFor(g);
        put(row.querySelector('b'), g.title || g.name);
        put(row.querySelector('small'), `${number(g.count, 0)} ${g.count === 1 ? 'instância' : 'instâncias'}${g.locked ? ' · protegido' : ''}`);
        put(row.querySelector('.fproc-cpu'), Number.isFinite(g.cpu) ? number(g.cpu) + '%' : '—');
        put(row.querySelector('.fproc-memory'), memory(g.memMb));
        const pressed = String(g.name === selected);
        if (row.getAttribute('aria-pressed') !== pressed) row.setAttribute('aria-pressed', pressed);
        if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
      }
      if (!visible.length) list.append(h('div', 'fproc-empty', !data
        ? online === false ? 'Conecte o PC para ver os processos.' : 'Aguardando os processos do PC…'
        : query ? 'Nenhum processo encontrado.' : 'Nenhum processo disponível no momento.'));
      const totalGroups = Number.isFinite(data?.groupCount) ? data.groupCount : all.length;
      listNote.textContent = data ? `${visible.length} ${visible.length === 1 ? 'aplicativo listado' : 'aplicativos listados'}${totalGroups > visible.length ? ` de ${number(totalGroups, 0)}` : ''}` : '';
      if (!current()) select((visible[0] || all[0])?.name || '');
      else { renderDetail(); if (kind === 'procs') refreshDetail(); }
    };
    search.addEventListener('input', () => render());
    const setSort = (value) => { sort = ['cpu', 'mem', 'name'].includes(value) ? value : 'cpu'; sorting.value = sort; render(); };
    sorting.addEventListener('change', () => { haptic(); setSort(sorting.value); });
    registerProcessesSorter(setSort);
    return {
      update: render,
      destroy() { alive = false; detailVersion++; rows.clear(); },
    };
  },
};
