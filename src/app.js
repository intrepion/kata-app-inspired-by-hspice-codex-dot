import { parseNetlist } from './engine.js';
import { examples } from './examples.js';
const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const colors = ['#70dcb0', '#efb56a', '#77bfea', '#c29ce7', '#ee8497', '#9cc56c'];
const titles = { op: 'DC operating point', dc: 'DC sweep response', ac: 'Frequency response', tran: 'Transient response' };
const storageKey = 'kata-voltbench-v1';
let activeWorker = null, cancelWorker = null, runToken = 0;
let analysis = 'tran', exampleId = 'lowpass', result = null, parsed, hidden = new Set(), dirty = false, toastTimer, saveTimer;
const el = (tag, attrs = {}, text) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs))
    n.setAttribute(k, String(v)); if (text !== undefined)
    n.textContent = text; return n; };
function svg(tag, attrs = {}, text) { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs))
    n.setAttribute(k, String(v)); if (text !== undefined)
    n.textContent = text; return n; }
function eng(n, unit = '') { if (!Number.isFinite(n))
    return '—'; if (n === 0)
    return `0${unit ? ' ' + unit : ''}`; const scales = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']]; const s = scales.find(([v]) => Math.abs(n) >= v) || scales.at(-1); return `${Number((n / s[0]).toPrecision(4))} ${s[1]}${unit}`.trim(); }
function toast(text) { $('toast').textContent = text; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 2600); }
function saveLocal() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try {
    localStorage.setItem(storageKey, JSON.stringify(project()));
    $('storageStatus').textContent = 'Saved in this browser · export to keep a copy.';
}
catch {
    $('storageStatus').textContent = 'Browser save unavailable. Export your project to keep it.';
} }, 200); }
function project() { return { format: 'kata-voltbench', version: 1, netlist: $('netlist').value, analysis, exampleId }; }
function setDirty() { runToken++; if (cancelWorker)
    cancelWorker(); $('runBtn').disabled = false; $('runBtn').querySelector('span').textContent = 'Run simulation'; document.querySelectorAll('#components input').forEach(input => input.disabled = true); dirty = true; result = null; $('runStatus').textContent = 'Edited · run required'; $('runStatus').classList.add('dirty'); $('csvBtn').disabled = true; $('plotSummary').textContent = 'Circuit changed. Run to refresh results.'; $('pointCount').textContent = ''; $('traceLegend').replaceChildren(); $('operatingPoint').replaceChildren(el('small', {}, 'Run to calculate DC bias.')); $('logText').textContent = 'Circuit changed. Previous results cleared.'; drawChart(); saveLocal(); }
function setView(netlist) { $('netlistView').hidden = !netlist; $('mapView').hidden = netlist; $('netlistTab').classList.toggle('active', netlist); $('mapTab').classList.toggle('active', !netlist); $('netlistTab').setAttribute('aria-pressed', String(netlist)); $('mapTab').setAttribute('aria-pressed', String(!netlist)); if (netlist)
    $('netlist').focus(); }
function chooseAnalysis(value) { analysis = value; document.querySelectorAll('[data-analysis]').forEach(b => { b.classList.toggle('active', b.dataset.analysis === value); b.setAttribute('aria-pressed', String(b.dataset.analysis === value)); }); $('plotTitle').textContent = titles[value]; $('acView').hidden = value !== 'ac'; hidden.clear(); setDirty(); }
function setExample(id) { const e = examples.find(x => x.id === id); exampleId = id; $('netlist').value = e.netlist; $('exampleFamily').textContent = e.family; $('insight').textContent = e.insight; document.querySelectorAll('.example').forEach(b => { b.classList.toggle('active', b.dataset.example === id); b.setAttribute('aria-current', b.dataset.example === id ? 'true' : 'false'); }); chooseAnalysis(e.analysis); setView(false); run(); }
function refreshCircuit() { parsed = parseNetlist($('netlist').value); $('circuitTitle').textContent = parsed.title; $('nodeCount').textContent = `${parsed.nodes.length + 1} nodes · incl. ground`; $('componentCount').textContent = `${parsed.components.length} parts`; renderMap(); renderComponents(); }
async function run() { if (cancelWorker)
    cancelWorker(); const token = ++runToken; const start = performance.now(); $('error').hidden = true; $('runBtn').disabled = true; $('runBtn').querySelector('span').textContent = 'Simulating…'; try {
    refreshCircuit();
    const computed = await compute($('netlist').value, analysis);
    if (token !== runToken)
        return;
    result = computed;
    dirty = false;
    $('runStatus').textContent = `✓ Solved · ${Math.max(1, Math.round(performance.now() - start))} ms`;
    $('runStatus').classList.remove('dirty');
    $('csvBtn').disabled = false;
    $('plotSummary').textContent = result.analysis === 'tran' ? 'Fixed-step · backward Euler' : result.analysis === 'ac' ? 'Log frequency · linear magnitude' : result.analysis === 'op' ? 'Ideal DC bias solution' : 'Independent source sweep';
    $('pointCount').textContent = `${result.x.length.toLocaleString()} ${result.x.length === 1 ? 'point' : 'points'}`;
    renderResult();
    saveLocal();
}
catch (error) {
    if (token !== runToken)
        return;
    result = null;
    dirty = true;
    $('error').textContent = error.message;
    $('error').hidden = false;
    $('runStatus').textContent = 'Check the circuit';
    $('runStatus').classList.add('dirty');
    $('csvBtn').disabled = true;
    $('operatingPoint').replaceChildren(el('small', {}, 'No valid solution. See the diagnostic above.'));
    $('plotSummary').textContent = 'Simulation stopped. No results exported.';
    $('pointCount').textContent = '';
    $('traceLegend').replaceChildren();
    $('logText').textContent = error.message;
    drawChart();
}
finally {
    if (token === runToken) {
        $('runBtn').disabled = false;
        $('runBtn').querySelector('span').textContent = 'Run simulation';
    }
} }
function compute(netlist, analysis) { return new Promise((resolve, reject) => { const worker = new Worker(new URL('./simulation-worker.js', import.meta.url), { type: 'module' }); activeWorker = worker; const finish = (error, result) => { clearTimeout(timer); worker.terminate(); if (activeWorker === worker) {
    activeWorker = null;
    cancelWorker = null;
} error ? reject(error) : resolve(result); }; const timer = setTimeout(() => finish(new Error('Simulation exceeded 12 seconds. Reduce circuit size or output points.')), 12000); cancelWorker = () => finish(new Error('Simulation cancelled.')); worker.onmessage = (e) => finish(e.data.error ? new Error(e.data.error) : null, e.data.result); worker.onerror = () => finish(new Error('Simulation worker failed to load. Use the local HTTP server and reload.')); worker.postMessage({ netlist, analysis }); }); }
function renderComponents() { const body = $('components'); body.replaceChildren(); const lines = $('netlist').value.split(/\r?\n/); for (const c of parsed.components) {
    const tr = el('tr');
    tr.append(el('td', {}, c.name), el('td', {}, `${c.n1} → ${c.n2}`));
    const td = el('td');
    if ('RCL'.includes(c.type)) {
        const value = lines[c.line - 1].trim().split(/\s+/)[3];
        const input = el('input', { 'aria-label': `${c.name} value`, value, spellcheck: 'false' });
        input.addEventListener('change', () => { const current = $('netlist').value.split(/\r?\n/); current[c.line - 1] = `${c.name} ${c.n1} ${c.n2} ${input.value.trim()}`; $('netlist').value = current.join('\n'); setDirty(); try {
            refreshCircuit();
            $('error').hidden = true;
        }
        catch (e) {
            $('error').textContent = e.message;
            $('error').hidden = false;
        } });
        td.append(input);
    }
    else {
        td.append(el('span', { class: 'source-value' }, `${eng(c.dc, c.type === 'V' ? 'V' : 'A')} DC${c.ac ? ' · ' + eng(c.ac, c.type === 'V' ? 'V' : 'A') + ' AC' : ''}`), el('span', { class: 'source-label' }, c.waveform ? `${c.waveform.type} · edit in netlist` : 'Edit in netlist'));
    }
    tr.append(td);
    body.append(tr);
} }
function renderMap() {
    const root = $('schematic');
    root.replaceChildren();
    const nodes = [...parsed.nodes, '0'];
    if (nodes.length > 8 || parsed.components.length > 12) {
        root.append(svg('text', { x: 270, y: 130, 'text-anchor': 'middle', fill: '#9db5c2', 'font-size': 13 }, 'Larger circuit: inspect connectivity in the netlist.'), svg('text', { x: 270, y: 155, 'text-anchor': 'middle', fill: '#668392', 'font-size': 11 }, `${nodes.length} nodes · ${parsed.components.length} components`));
        return;
    }
    const positions = {};
    if (nodes.length === 2) {
        positions[nodes[0]] = [70, 150];
        positions['0'] = [470, 150];
    }
    else if (nodes.length === 3) {
        positions[nodes[0]] = [100, 65];
        positions[nodes[1]] = [440, 65];
        positions['0'] = [270, 240];
    }
    else if (nodes.length === 4) {
        positions[nodes[0]] = [90, 70];
        positions[nodes[1]] = [270, 50];
        positions[nodes[2]] = [450, 70];
        positions['0'] = [270, 245];
    }
    else
        nodes.forEach((n, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / nodes.length; positions[n] = [270 + 210 * Math.cos(a), 150 + 104 * Math.sin(a)]; });
    const groups = new Map();
    for (const c of parsed.components) {
        const k = [c.n1, c.n2].sort().join('|');
        if (!groups.has(k))
            groups.set(k, []);
        groups.get(k).push(c);
    }
    for (const c of parsed.components) {
        const a = positions[c.n1], b = positions[c.n2], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len;
        const group = groups.get([c.n1, c.n2].sort().join('|')), offset = (group.indexOf(c) - (group.length - 1) / 2) * (nodes.length === 2 ? 80 : 45) * (c.n1 === [c.n1, c.n2].sort()[0] ? 1 : -1);
        const mx = (a[0] + b[0]) / 2 + nx * offset, my = (a[1] + b[1]) / 2 + ny * offset;
        let angle = Math.atan2(dy, dx) * 180 / Math.PI;
        const ux = dx / len, uy = dy / len;
        root.append(svg('path', { d: `M${a} L${mx - ux * 25},${my - uy * 25} M${mx + ux * 25},${my + uy * 25} L${b}`, stroke: '#577582', 'stroke-width': 1.8, fill: 'none' }));
        const g = svg('g', { transform: `translate(${mx} ${my}) rotate(${angle})`, fill: 'none', stroke: colors[parsed.nodes.indexOf(c.n1) % colors.length] || '#7ea8b7', 'stroke-width': 2 });
        if (c.type === 'R')
            g.append(svg('path', { d: 'M-25 0 L-18 0 -14 -8 -7 8 0 -8 7 8 14 -8 18 0 25 0' }));
        if (c.type === 'C')
            g.append(svg('path', { d: 'M-25 0H-5 M-5 -15V15 M5 -15V15 M5 0H25' }));
        if (c.type === 'L')
            g.append(svg('path', { d: 'M-25 0H-20 C-20 -16 -10 -16 -10 0 C-10 -16 0 -16 0 0 C0 -16 10 -16 10 0 C10 -16 20 -16 20 0H25' }));
        if ('VI'.includes(c.type)) {
            g.append(svg('circle', { r: 21, fill: '#101d27' }), svg('path', { d: c.type === 'V' ? 'M-12 0h8 M-8 -4v8 M7 0h8' : 'M-11 0H11 M4 -6L11 0 4 6' }));
        }
        root.append(g);
        const labelX = mx + nx * 32, labelY = my + ny * 32;
        const value = 'RCL'.includes(c.type) ? eng(c.value, { R: 'Ω', C: 'F', L: 'H' }[c.type]) : c.waveform?.type || eng(c.dc, c.type === 'V' ? 'V' : 'A');
        root.append(svg('text', { x: labelX, y: labelY, 'text-anchor': 'middle', fill: '#c9dce3', 'font-size': 11, stroke: '#101d27', 'stroke-width': 4, 'paint-order': 'stroke' }, `${c.name} · ${value}`));
    }
    for (const [n, [x, y]] of Object.entries(positions)) {
        root.append(svg('circle', { cx: x, cy: y, r: 4, fill: n === '0' ? '#8aa2ac' : colors[parsed.nodes.indexOf(n) % colors.length] }), svg('text', { x, y: y + (n === '0' ? 25 : -15), 'text-anchor': 'middle', fill: '#9eb6c2', 'font-size': 11 }, n === '0' ? '0 · GND' : n));
    }
}
function renderResult() { const op = $('operatingPoint'); op.replaceChildren(); for (const [node, value] of Object.entries(result.operatingPoint)) {
    const box = el('div', { class: 'op-value' });
    const formatted = eng(value, 'V').split(' ');
    const strong = el('strong', {}, formatted[0]);
    strong.append(el('span', {}, formatted[1] || 'V'));
    box.append(el('small', {}, `V(${node})`), strong);
    op.append(box);
} $('logText').textContent = result.log.join('\n'); $('logCount').textContent = `${result.log.length} entries`; renderLegend(); drawChart(); }
function visibleType() { return result ? result.series.filter(s => analysis !== 'ac' || ($('acView').value === 'phase' ? s.unit === '°' : s.unit === 'V')) : []; }
function renderLegend() { const legend = $('traceLegend'); legend.replaceChildren(); visibleType().forEach((s, i) => { const button = el('button', { 'aria-pressed': !hidden.has(s.name), class: hidden.has(s.name) ? 'off' : '' }); const dot = el('i', { class: 'trace-dot' }); dot.style.background = colors[i % colors.length]; button.append(dot, document.createTextNode(s.name)); button.addEventListener('click', () => { hidden.has(s.name) ? hidden.delete(s.name) : hidden.add(s.name); renderLegend(); drawChart(); }); legend.append(button); }); }
function drawChart() {
    const chart = $('chart');
    chart.replaceChildren();
    $('plotTooltip').hidden = true;
    const W = 760, H = 300, left = 60, right = 20, top = 20, bottom = 43, pw = W - left - right, ph = H - top - bottom;
    for (let i = 0; i <= 4; i++) {
        const y = top + i * ph / 4;
        chart.append(svg('line', { x1: left, x2: W - right, y1: y, y2: y, stroke: '#243b48', 'stroke-width': 1 }));
    }
    if (!result) {
        chart.append(svg('text', { x: W / 2, y: 145, 'text-anchor': 'middle', fill: '#7192a2', 'font-size': 14, 'font-family': 'system-ui' }, dirty ? 'Ready when you are. Run the circuit.' : 'Your signals will appear here.'));
        return;
    }
    const ss = visibleType(), active = ss.filter(s => !hidden.has(s.name));
    let ymin = Infinity, ymax = -Infinity;
    for (const s of active)
        for (const v of s.values) {
            ymin = Math.min(ymin, v);
            ymax = Math.max(ymax, v);
        }
    if (!active.length) {
        ymin = 0;
        ymax = 1;
    }
    if (analysis === 'op') {
        ymin = Math.min(0, ymin);
        ymax = Math.max(0, ymax);
    }
    if (ymin === ymax) {
        const pad = Math.max(1, Math.abs(ymin) * .1);
        ymin -= pad;
        ymax += pad;
    }
    else {
        const pad = (ymax - ymin) * .08;
        ymin -= pad;
        ymax += pad;
    }
    const xs = result.x, log = analysis === 'ac', xmin = log ? Math.log10(xs[0]) : xs[0], xmax0 = log ? Math.log10(xs.at(-1)) : xs.at(-1), xmax = xmin === xmax0 ? xmin + 1 : xmax0;
    const X = (x) => left + ((log ? Math.log10(x) : x) - xmin) / (xmax - xmin) * pw;
    const Y = (y) => top + (ymax - y) / (ymax - ymin) * ph;
    const unit = ss[0]?.unit || 'V';
    for (let i = 0; i <= 4; i++) {
        const y = top + i * ph / 4;
        chart.append(svg('text', { x: left - 10, y: y + 4, 'text-anchor': 'end', fill: '#6d8c9c', 'font-size': 10, 'font-family': 'monospace' }, eng(ymax - i * (ymax - ymin) / 4)));
    }
    if (analysis !== 'op')
        for (let i = 0; i <= 5; i++) {
            const x = left + i * pw / 5, value = xmin + i * (xmax - xmin) / 5;
            chart.append(svg('line', { x1: x, x2: x, y1: top, y2: H - bottom, stroke: '#20333f', 'stroke-width': 1, 'stroke-dasharray': '3 5' }), svg('text', { x, y: H - bottom + 21, 'text-anchor': 'middle', fill: '#6d8c9c', 'font-size': 10, 'font-family': 'monospace' }, eng(log ? 10 ** value : value, result.xUnit)));
        }
    chart.append(svg('text', { x: 11, y: 13, fill: '#8da9b9', 'font-size': 10, 'font-family': 'monospace' }, unit), svg('text', { x: W / 2, y: H - 2, 'text-anchor': 'middle', fill: '#718f9e', 'font-size': 10, 'font-family': 'monospace' }, result.xLabel));
    ss.forEach((s, i) => { if (hidden.has(s.name))
        return; const color = colors[i % colors.length]; if (xs.length === 1) {
        const barX = left + pw * (i + 1) / (ss.length + 1);
        chart.append(svg('text', { x: barX, y: H - bottom + 22, 'text-anchor': 'middle', fill: color, 'font-size': 10, 'font-family': 'monospace' }, s.name));
        chart.append(svg('line', { x1: barX, x2: barX, y1: Y(0), y2: Y(s.values[0]), stroke: color, 'stroke-width': 22 }), svg('circle', { cx: barX, cy: Y(s.values[0]), r: 4, fill: color }));
    }
    else {
        const d = s.values.map((v, j) => `${j ? 'L' : 'M'}${X(xs[j]).toFixed(2)} ${Y(v).toFixed(2)}`).join('');
        chart.append(svg('path', { d, fill: 'none', stroke: color, 'stroke-width': 2.4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    } });
    chart.setAttribute('aria-label', `${titles[analysis]}. ${active.map(s => s.name).join(', ')}. ${xs.length} samples.`);
    chart.onpointermove = e => { if (!result)
        return; const bounds = chart.getBoundingClientRect(), svgX = (e.clientX - bounds.left) / bounds.width * W; const fraction = Math.max(0, Math.min(1, (svgX - left) / pw)); const target = log ? 10 ** (xmin + fraction * (xmax - xmin)) : xmin + fraction * (xmax - xmin); let index = 0; for (let i = 1; i < xs.length; i++)
        if (Math.abs(xs[i] - target) < Math.abs(xs[index] - target))
            index = i; const tip = $('plotTooltip'); tip.replaceChildren(el('div', {}, `${result.xLabel}: ${eng(xs[index], result.xUnit)}`)); active.forEach(s => tip.append(el('div', {}, `${s.name}: ${eng(s.values[index], s.unit)}`))); tip.hidden = false; };
    chart.onpointerleave = () => $('plotTooltip').hidden = true;
}
function download(filename, text, type) { const blob = new Blob([text], { type }), url = URL.createObjectURL(blob), a = el('a', { href: url, download: filename }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); toast(`Exported ${filename}`); }
function fileStem() { return ($('circuitTitle').textContent || 'circuit').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 70); }
function csvCell(v) { return typeof v === 'number' ? String(v) : '"' + String(v).replaceAll('"', '""') + '"'; }
$('saveBtn').onclick = () => download(fileStem() + '.voltbench.json', JSON.stringify(project(), null, 2) + '\n', 'application/json');
$('exportNetlist').onclick = () => download(fileStem() + '.sp', $('netlist').value, 'text/plain');
$('csvBtn').onclick = () => { if (!result || dirty)
    return; const r = result; const rows = [[`${r.xLabel} (${r.xUnit})`, ...r.series.map(s => `${s.name} (${s.unit})`)], ...r.x.map((x, i) => [x, ...r.series.map(s => s.values[i])])]; download(`${fileStem()}-${analysis}.csv`, rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n', 'text/csv'); };
$('openBtn').onclick = () => $('fileInput').click();
$('fileInput').onchange = async (e) => { const file = e.target.files[0]; if (!file)
    return; try {
    if (file.size > 110000)
        throw new Error('Project files must be smaller than 110 KB.');
    const content = await file.text();
    let p;
    if (file.name.toLowerCase().endsWith('.json')) {
        p = JSON.parse(content);
        if (p.format !== 'kata-voltbench' || p.version !== 1 || typeof p.netlist !== 'string' || !Object.hasOwn(titles, p.analysis))
            throw new Error('This is not a supported Voltbench v1 project.');
    }
    else {
        p = { netlist: content, analysis: 'op', exampleId: null };
        const c = parseNetlist(content);
        p.analysis = ['tran', 'ac', 'dc', 'op'].find(k => c.analyses[k]) || 'op';
    }
    parseNetlist(p.netlist);
    $('netlist').value = p.netlist;
    exampleId = null;
    document.querySelectorAll('.example').forEach(b => b.classList.remove('active'));
    $('exampleFamily').textContent = 'IMPORTED';
    $('insight').textContent = 'Your circuit is loaded locally. Review the netlist, choose an analysis, and explore.';
    chooseAnalysis(p.analysis);
    setView(true);
    run();
    toast('Project opened.');
}
catch (error) {
    $('error').textContent = `Could not open: ${error.message}`;
    $('error').hidden = false;
}
finally {
    e.target.value = '';
} };
$('runBtn').onclick = run;
$('mapTab').onclick = () => { try {
    refreshCircuit();
    $('error').hidden = true;
    setView(false);
}
catch (e) {
    $('error').textContent = e.message;
    $('error').hidden = false;
} };
$('netlistTab').onclick = () => setView(true);
$('netlist').oninput = () => { setDirty(); $('error').hidden = true; };
document.querySelectorAll('[data-analysis]').forEach(b => b.onclick = () => { chooseAnalysis(b.dataset.analysis); run(); });
$('acView').onchange = () => { $('plotSummary').textContent = $('acView').value === 'phase' ? 'Log frequency · phase in degrees' : 'Log frequency · linear magnitude'; renderLegend(); drawChart(); };
$('helpBtn').onclick = $('limitsBtn').onclick = () => $('guide').showModal();
$('closeGuide').onclick = () => $('guide').close();
$('guide').addEventListener('click', e => { if (e.target === $('guide')) {
    const r = $('guide').getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        $('guide').close();
} });
document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    run();
} });
for (const ex of examples) {
    const b = el('button', { class: 'example', 'data-example': ex.id });
    b.append(el('strong', {}, ex.title), el('small', {}, ex.subtitle));
    b.onclick = () => { if ($('netlist').value !== (examples.find(x => x.id === exampleId)?.netlist || '') && !confirm('Replace your edited circuit with this example? Export your project first if you want to keep a copy.'))
        return; setExample(ex.id); };
    $('examples').append(b);
}
let restored = false;
try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
        const p = JSON.parse(raw);
        if (p.format === 'kata-voltbench' && p.version === 1 && typeof p.netlist === 'string' && Object.hasOwn(titles, p.analysis)) {
            if (p.netlist.length > 100000)
                throw new Error('Saved draft exceeds the supported size.');
            $('netlist').value = p.netlist;
            exampleId = p.exampleId;
            const ex = examples.find(e => e.id === exampleId);
            $('exampleFamily').textContent = ex?.family || 'SAVED';
            $('insight').textContent = ex?.insight || 'Restored your last circuit from this browser.';
            document.querySelectorAll('.example').forEach(b => b.classList.toggle('active', b.dataset.example === exampleId));
            chooseAnalysis(p.analysis);
            run();
            try {
                parseNetlist(p.netlist);
            }
            catch {
                setView(true);
            }
            restored = true;
        }
    }
}
catch {
    $('storageStatus').textContent = 'Saved workspace unavailable. Starting with a fresh example.';
}
if (!restored)
    setExample('lowpass');
