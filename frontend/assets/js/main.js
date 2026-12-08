import { loadInventory, STATUS_PT } from './model.js';
import { LAYERS, STATUS_COLOR, tenantColor, ramp, THERMAL, LOAD, FREE } from './layers.js';
import { DatacenterScene } from './scene.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (v, d = 0) => v.toLocaleString('pt-BR', { maximumFractionDigits: d, minimumFractionDigits: d });
const kw = (w) => nf(w / 1000, 1);

const state = { inv: null, room: null, layer: LAYERS[0], rack: null, device: null, view: 'front', tenantFilter: null };
let scene;

boot().catch((e) => {
  console.error(e);
  const b = $('#boot');
  b.classList.add('err');
  b.querySelector('p').textContent = /WebGL/i.test(e.message)
    ? 'Este navegador não liberou WebGL, que o mapa 3D precisa. Ative a aceleração de hardware ou use outro navegador.'
    : `Não foi possível carregar o inventário: ${e.message}`;
});

async function boot() {
  const bytes = $('#boot-bytes');
  state.inv = await loadInventory('data/netbox-sample.json', (n) => { bytes.textContent = `${nf(n / 1024)} KB`; });
  await document.fonts?.ready;
  scene = new DatacenterScene($('#stage'));
  window.openbox = { scene, state }; // útil para depurar no console
  $('#site-name').textContent = `${state.inv.site.name} · ${state.inv.site.facility || ''}`;

  renderRooms();
  renderLayers();
  bindUi();
  updateInsets();
  window.addEventListener('resize', updateInsets);

  const fromHash = parseHash();
  setRoom(fromHash?.rack ? state.inv.locations.find((l) => l.id === fromHash.rack.locationId) : state.inv.locations[0], !fromHash);
  setLayer(LAYERS.find((l) => l.id === fromHash?.layer) || LAYERS[0]);
  if (fromHash?.rack) selectRack(fromHash.rack, { device: fromHash.device });

  scene.on('hover', onHover);
  scene.on('hovermove', moveTip);
  scene.on('pick', (h) => {
    if (!h) return;
    if (h.rack !== state.rack) selectRack(h.rack, { device: h.device });
    else selectDevice(h.device);
  });

  requestAnimationFrame(() => $('#boot').classList.add('done'));
}

// ---------- salas ----------
function renderRooms() {
  $('#rooms').innerHTML = state.inv.locations.map((l) => {
    const units = l.racks.reduce((s, r) => s + r.uHeight, 0);
    return `<button role="tab" data-room="${l.id}"><span>${esc(l.name)}</span><small>${l.racks.length} racks</small></button>`;
  }).join('');
}

function setRoom(loc, fly = true) {
  state.room = loc;
  state.rack = null; state.device = null;
  for (const b of document.querySelectorAll('#rooms button')) b.setAttribute('aria-selected', String(+b.dataset.room === loc.id));
  scene.setRoom(loc, ctx());
  if (state.layer) scene.applyLayer(state.layer);
  closeSheet(false);
  renderTotals();
  renderLegend();
  if (fly) scene.overview();
}

// Em telas largas os painéis ficam por cima da cena: centraliza a sala no vão livre.
function updateInsets() {
  if (window.innerWidth <= 760) return scene.setInsets(0, 0);
  const left = $('#console').getBoundingClientRect().right;
  const right = $('#sheet').hidden ? 0 : window.innerWidth - $('#sheet').getBoundingClientRect().left;
  scene.setInsets(left, right);
}

function ctx() { return { tenants: state.inv.tenants, tenantFilter: state.tenantFilter }; }

// ---------- camadas ----------
function renderLayers() {
  $('#layers').innerHTML = LAYERS.map((l) => `<li><button role="radio" data-layer="${l.id}">
    <span class="k">${l.key}</span><span class="n">${esc(l.name)}</span><span class="h">${esc(l.hint)}</span></button></li>`).join('');
}

function setLayer(layer) {
  state.layer = layer;
  if (layer.id !== 'tenant') state.tenantFilter = null;
  for (const b of document.querySelectorAll('#layers button')) b.setAttribute('aria-checked', String(b.dataset.layer === layer.id));
  scene.ctx = ctx();
  scene.applyLayer(layer);
  renderLegend();
  if (state.rack) renderSheet();
  writeHash();
}

function renderLegend() {
  const lg = state.layer.legend(ctx());
  $('#legend-title').textContent = `Legenda · ${state.layer.name}`;
  let html = '';
  if (lg.kind === 'swatches') {
    html = `<div class="sw">${lg.items.map(([c, t]) => `<span><i style="background:${c}"></i>${esc(t)}</span>`).join('')}</div>`;
  } else if (lg.kind === 'ramp') {
    const min = lg.stops[0][0], max = lg.stops[lg.stops.length - 1][0];
    const grad = lg.stops.map(([v, c]) => `${c} ${((v - min) / (max - min)) * 100}%`).join(',');
    html = `<div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
      <div class="ramp-scale"><span>${nf(min)}</span><span>${nf((min + max) / 2)}</span><span>${nf(max)} ${esc(lg.unit)}</span></div>
      ${lg.note ? `<p class="legend-note">${esc(lg.note)}</p>` : ''}`;
  } else if (lg.kind === 'tenants') {
    const inRoom = new Set(state.room.racks.flatMap((r) => r.devices.map((d) => d.tenant?.id)));
    html = `<div class="tn">${lg.items.filter(([, , id]) => inRoom.has(id)).map(([c, t, id]) =>
      `<button data-tenant="${id}" aria-pressed="${state.tenantFilter === id}"><i style="background:${c}"></i>${esc(t)}</button>`).join('')}
      ${state.tenantFilter ? '<button class="all" data-tenant="">Mostrar todos os clientes</button>' : ''}</div>
      <p class="legend-note">Clique num cliente para isolar os equipamentos dele.</p>`;
  }
  $('#legend').innerHTML = html;
}

function renderTotals() {
  const racks = state.room.racks;
  const units = racks.reduce((s, r) => s + r.uHeight, 0);
  const used = racks.reduce((s, r) => s + r.usedU, 0);
  const draw = racks.reduce((s, r) => s + r.drawW, 0);
  const alerts = racks.flatMap((r) => r.devices).filter((d) => d.status === 'failed' || d.status === 'offline').length;
  $('#totals').innerHTML = `
    <div><b>${racks.length}</b><span>racks</span></div>
    <div><b>${nf((used / units) * 100)}<small>%</small></b><span>U ocupados</span></div>
    <div><b>${kw(draw)}<small>kW</small></b><span>carga alocada</span></div>
    <div class="${alerts ? 'alert' : ''}"><b>${alerts}</b><span>em falha ou offline</span></div>`;
}

// ---------- ficha do rack ----------
function selectRack(rack, { device = null, fly = true } = {}) {
  if (rack.locationId !== state.room.id) setRoom(state.inv.locations.find((l) => l.id === rack.locationId), false);
  state.rack = rack;
  state.device = null;
  state.view = device && device.face === 'rear' && !device.fullDepth ? 'rear' : 'front';
  scene.select(rack, { fly, rear: state.view === 'rear' });
  if (device) selectDevice(device, false);
  renderSheet();
  $('#sheet').hidden = false;
  updateInsets();
  writeHash();
}

function selectDevice(dev, render = true) {
  state.device = dev || null;
  scene.selectDevice(state.device);
  if (render) renderSheet();
  writeHash();
}

function closeSheet(fly = true) {
  $('#sheet').hidden = true;
  updateInsets();
  if (state.rack) { state.rack = null; state.device = null; scene.select(null); if (fly) scene.overview(); }
  writeHash();
}

function meter(label, frac, color, value) {
  const pct = Math.max(0, Math.min(1, frac)) * 100;
  return `<div class="meter"><span>${label}</span><span class="bar"><i style="width:${pct}%;background:${color}"></i></span><b>${value}</b></div>`;
}

function renderSheet() {
  const r = state.rack;
  if (!r) return;
  const L = state.layer;
  const loc = state.inv.locations.find((l) => l.id === r.locationId);
  const alerts = r.devices.filter((d) => d.status === 'failed' || d.status === 'offline');
  const loadFrac = r.budgetW ? r.drawW / r.budgetW : 0;
  const tenants = r.tenant ? [r.tenant, ...r.tenants.filter((t) => t.id !== r.tenant.id)] : r.tenants;
  const feed = r.feeds.find((f) => f.type?.value === 'primary');
  const d = state.device;

  $('#sheet-body').innerHTML = `
    <div class="tag"><h3>${esc(r.name)}</h3><p>${esc(loc.name)} · fileira ${esc(r.row)} · posição ${r.pos} · ${r.uHeight}U</p></div>
    <div class="chips">
      <span class="chip"><i style="background:${STATUS_COLOR[r.status] || STATUS_COLOR.active}"></i>Rack ${esc(STATUS_PT[r.status] || r.status)}</span>
      ${alerts.length ? `<span class="chip"><i style="background:${STATUS_COLOR.failed}"></i>${alerts.length} em alerta</span>` : ''}
      ${L.id === 'status' ? '' : `<span class="chip"><i style="background:${L.rack(r, ctx())}"></i>${esc(L.name)}: ${esc(L.readout(r, ctx()))}</span>`}
    </div>
    <div class="sec">
      <h4>Capacidade</h4>
      ${meter('Espaço', r.usedU / r.uHeight, ramp(FREE, r.freeU / r.uHeight), `${r.usedU}/${r.uHeight} U`)}
      ${meter('Energia', loadFrac, r.budgetW ? ramp(LOAD, loadFrac) : '#888', r.budgetW ? `${kw(r.drawW)}/${kw(r.budgetW)} kW` : 'sem feed')}
      ${meter('Entrada', r.inletC == null ? 0 : (r.inletC - 16) / 16, r.inletC == null ? '#888' : ramp(THERMAL, r.inletC), r.inletC == null ? '—' : `${nf(r.inletC, 1)} °C`)}
    </div>
    ${d ? deviceCard(d) : ''}
    <div class="sec">
      <h4><span>Elevação</span>
        <span class="seg" role="group" aria-label="Face">
          <button data-face="front" aria-pressed="${state.view === 'front'}">Frente</button>
          <button data-face="rear" aria-pressed="${state.view === 'rear'}">Traseira</button>
        </span></h4>
      ${elevation(r, state.view)}
    </div>
    <div class="sec">
      <h4>Rack</h4>
      <dl class="kv">
        <dt>Cliente</dt><dd>${tenants.length ? tenants.map((t) => esc(t.name)).join(', ') : '—'}</dd>
        <dt>Facility ID</dt><dd class="m">${esc(r.facilityId || '—')}</dd>
        <dt>Dimensões</dt><dd>${r.widthMm} × ${r.depthMm} mm</dd>
        <dt>Alimentação</dt><dd>${feed ? `${esc(feed.power_panel?.name || '')} · ${feed.voltage} V · ${feed.amperage} A · ${feed.phase?.value === 'three-phase' ? 'trifásico' : 'monofásico'} · A+B` : '—'}</dd>
        <dt>Equipamentos</dt><dd>${r.devices.length}</dd>
      </dl>
    </div>`;
}

function deviceCard(d) {
  return `<div class="sec"><h4>Equipamento selecionado</h4><div class="devcard">
    <h5>${esc(d.name)}</h5>
    <div class="model">${esc(d.manufacturer)} ${esc(d.model)} · ${esc(d.role)}</div>
    <dl class="kv">
      <dt>Status</dt><dd><span class="chip"><i style="background:${STATUS_COLOR[d.status]}"></i>${esc(STATUS_PT[d.status] || d.status)}</span></dd>
      <dt>Posição</dt><dd>U${d.position}${d.uHeight > 1 ? `–${d.position + d.uHeight - 1}` : ''} · ${d.fullDepth ? 'profundidade total' : d.face === 'front' ? 'frente, meia profundidade' : 'traseira, meia profundidade'}</dd>
      <dt>Cliente</dt><dd>${esc(d.tenant?.name || '—')}</dd>
      <dt>IP</dt><dd class="m">${esc(d.ip || '—')}</dd>
      <dt>Série</dt><dd class="m">${esc(d.serial || '—')}</dd>
      <dt>Patrimônio</dt><dd class="m">${esc(d.assetTag || '—')}</dd>
      <dt>Consumo</dt><dd>${d.drawW ? `${nf(d.drawW)} W alocados` : '—'}</dd>
    </dl></div></div>`;
}

// Elevação desenhada em SVG a partir da mesma ocupação usada no 3D.
function elevation(r, face) {
  const UH = 12, W = 320, rail = 30, x0 = rail, w = W - rail * 2;
  const H = r.uHeight * UH;
  const y = (u) => (r.uHeight - u) * UH; // topo da unidade u
  const parts = [];
  parts.push(`<rect x="${x0 - 4}" y="0" width="${w + 8}" height="${H}" fill="#1b1c1e"/>`);
  for (let u = 1; u <= r.uHeight; u++) {
    parts.push(`<text x="${rail - 8}" y="${y(u) + UH - 3}" text-anchor="end" font-size="9" fill="#6e7069" font-family="IBM Plex Mono, monospace">${u}</text>`);
    parts.push(`<line x1="${x0}" x2="${x0 + w}" y1="${y(u)}" y2="${y(u)}" stroke="#26282b"/>`);
  }
  for (const [a, b] of r.freeBlocks) {
    const n = b - a + 1;
    parts.push(`<g class="gap" data-gap="${a}-${b}"><title>U${a}–${b}: ${n}U livres</title><rect x="${x0 + 2}" y="${y(b) + 1}" width="${w - 4}" height="${n * UH - 2}" fill="#2a3a2f" stroke="#3f6b4b" stroke-dasharray="3 3"/>
      ${n * UH >= 14 ? `<text x="${x0 + w / 2}" y="${y(b) + (n * UH) / 2 + 4}" text-anchor="middle" font-size="11" fill="#8fc9a0" font-family="IBM Plex Sans Condensed, sans-serif">${n}U livres</text>` : ''}</g>`);
  }
  const ctxv = ctx();
  for (const d of r.devices) {
    const mine = d.fullDepth || d.face === face;
    if (!mine) continue;
    const top = y(d.position + d.uHeight - 1), h = d.uHeight * UH;
    const fill = state.layer.device(d, ctxv);
    const led = state.layer.led(d, ctxv) || STATUS_COLOR[d.status];
    const sel = state.device?.id === d.id ? ' sel' : '';
    const label = h >= 10 ? `<text x="${x0 + 8}" y="${top + h / 2 + 4}" font-size="${h >= 22 ? 12 : 10.5}" fill="#eceee6" font-family="IBM Plex Sans Condensed, sans-serif">${esc(d.name)}${h >= 22 ? ` · ${esc(d.model)}` : ''}</text>` : '';
    parts.push(`<g class="dev${sel}" data-dev="${d.id}"><title>${esc(d.name)} · ${esc(d.model)}</title>
      <rect class="f" x="${x0 + 1}" y="${top + 1}" width="${w - 2}" height="${h - 2}" fill="${fill}" stroke="#000" stroke-opacity=".5"/>
      <rect x="${x0 + w - 14}" y="${top + Math.min(4, h / 2 - 2)}" width="6" height="4" fill="${led}"/>${label}</g>`);
  }
  // Equipamentos de meia profundidade montados do outro lado aparecem esmaecidos.
  for (const d of r.devices) {
    if (d.fullDepth || d.face === face) continue;
    const top = y(d.position + d.uHeight - 1), h = d.uHeight * UH;
    parts.push(`<g class="dev" data-dev="${d.id}"><title>${esc(d.name)} (montado na ${d.face === 'front' ? 'frente' : 'traseira'})</title><rect class="f" x="${x0 + 1}" y="${top + 1}" width="${w - 2}" height="${h - 2}" fill="url(#hatch)" stroke="#555"/></g>`);
  }
  parts.push(`<rect x="${x0 - 4}" y="0" width="5" height="${H}" fill="#5a5e62"/><rect x="${x0 + w - 1}" y="0" width="5" height="${H}" fill="#5a5e62"/>`);
  return `<svg class="elev" viewBox="0 0 ${W} ${H}" role="img" aria-label="Elevação ${face === 'front' ? 'frontal' : 'traseira'} de ${esc(r.name)}">
    <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#2b2d30"/><line x1="0" y1="0" x2="0" y2="6" stroke="#55585c" stroke-width="2"/></pattern></defs>
    ${parts.join('')}</svg>`;
}

// ---------- hover ----------
function onHover(h, px) {
  const tip = $('#tip');
  if (!h) { tip.hidden = true; return; }
  const r = h.rack, d = h.device;
  tip.innerHTML = d
    ? `<b>${esc(d.name)}</b><span>${esc(d.model)} · U${d.position} · ${esc(STATUS_PT[d.status] || d.status)}</span><span>${esc(r.name)} · ${esc(state.layer.readout(r, ctx()))}</span>`
    : `<b>${esc(r.name)}</b><span>${esc(state.layer.name)}: ${esc(state.layer.readout(r, ctx()))}</span>`;
  tip.hidden = false;
  moveTip(px);
}
function moveTip(px) {
  if (!px) return;
  const tip = $('#tip');
  const x = Math.min(px[0] + 16, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.min(px[1] + 18, window.innerHeight - tip.offsetHeight - 8);
  tip.style.transform = `translate(${x}px, ${y}px)`;
  tip.style.left = '0'; tip.style.top = '0';
}

// ---------- busca ----------
function search(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const r of state.inv.racks) {
    if (r.name.toLowerCase().includes(q) || (r.facilityId || '').toLowerCase().includes(q)) out.push({ rack: r, label: r.name, sub: `rack · ${r.uHeight}U`, extra: state.inv.locations.find((l) => l.id === r.locationId).name });
  }
  for (const d of state.inv.devices) {
    const hay = [d.name, d.ip, d.serial, d.assetTag, d.model, d.tenant?.name].filter(Boolean).join(' ').toLowerCase();
    if (hay.includes(q)) out.push({ rack: d.rack, device: d, label: d.name, sub: d.ip ? d.ip.split('/')[0] : `U${d.position}`, extra: `${d.model} · ${d.rack.name}${d.tenant ? ' · ' + d.tenant.name : ''}` });
    if (out.length > 60) break;
  }
  return out.slice(0, 40);
}

let results = [], active = 0;
function renderResults() {
  const ul = $('#results');
  const q = $('#q').value.trim();
  if (!q) { ul.hidden = true; return; }
  ul.hidden = false;
  ul.innerHTML = results.length
    ? results.map((r, i) => `<li role="option" data-i="${i}" aria-selected="${i === active}"><b>${esc(r.label)}</b><span>${esc(r.sub)}</span><em>${esc(r.extra)}</em></li>`).join('')
    : '<li class="empty">Nada encontrado.</li>';
}
function choose(i) {
  const r = results[i];
  if (!r) return;
  $('#q').value = ''; results = []; renderResults();
  selectRack(r.rack, { device: r.device || null });
}

// ---------- link compartilhável (#rack-A04, #rack-A04-5123) ----------
function writeHash() {
  if (!state.inv) return;
  const h = state.rack ? `rack-${state.rack.name}${state.device ? '-' + state.device.id : ''}` : state.layer && state.layer.id !== 'status' ? `layer-${state.layer.id}` : '';
  try { history.replaceState(null, '', h ? `#${h}` : location.pathname + location.search); } catch { /* moldura sandbox */ }
}
function parseHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  let m = h.match(/^rack-([A-Za-z0-9]+)(?:-(\d+))?$/);
  if (m) {
    const rack = state.inv.racks.find((r) => r.name === m[1]);
    if (!rack) return null;
    return { rack, device: m[2] ? rack.devices.find((d) => d.id === +m[2]) : null };
  }
  m = h.match(/^layer-([a-z]+)$/);
  return m ? { layer: m[1] } : null;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---------- eventos ----------
function bindUi() {
  $('#rooms').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-room]');
    if (b && +b.dataset.room !== state.room.id) setRoom(state.inv.locations.find((l) => l.id === +b.dataset.room));
  });
  $('#layers').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-layer]');
    if (b) setLayer(LAYERS.find((l) => l.id === b.dataset.layer));
  });
  $('#legend').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tenant]');
    if (!b) return;
    const id = +b.dataset.tenant || null;
    state.tenantFilter = state.tenantFilter === id ? null : id;
    scene.ctx = ctx();
    scene.applyLayer(state.layer);
    renderLegend();
    if (state.rack) renderSheet();
  });
  document.querySelector('.views').addEventListener('click', (e) => {
    const v = e.target.closest('button[data-view]')?.dataset.view;
    if (!v) return;
    if (state.rack) closeSheet(false);
    ({ overview: () => scene.overview(), aisle: () => scene.aisleView(), top: () => scene.topView() })[v]();
  });
  $('#sheet-close').addEventListener('click', () => closeSheet());
  $('#sheet').addEventListener('click', (e) => {
    const f = e.target.closest('button[data-face]');
    if (f) { state.view = f.dataset.face; scene.flyToRack(state.rack, state.view === 'rear'); renderSheet(); return; }
    const g = e.target.closest('[data-dev]');
    if (g) {
      const d = state.rack.devices.find((x) => x.id === +g.dataset.dev);
      selectDevice(state.device?.id === d.id ? null : d);
      return;
    }
    const gap = e.target.closest('[data-gap]');
    if (gap) {
      const [a, b] = gap.dataset.gap.split('-').map(Number);
      toast(`U${a}–${b} livres em ${state.rack.name}. Instalar equipamento direto daqui entra na próxima etapa.`);
    }
  });
  const q = $('#q');
  q.addEventListener('input', () => { results = search(q.value); active = 0; renderResults(); });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(results.length - 1, active + 1); renderResults(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); renderResults(); e.preventDefault(); }
    else if (e.key === 'Enter') { choose(active); q.blur(); }
    else if (e.key === 'Escape') { q.value = ''; renderResults(); q.blur(); }
  });
  $('#results').addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) { e.preventDefault(); choose(+li.dataset.i); }
  });
  q.addEventListener('blur', () => setTimeout(() => { $('#results').hidden = true; }, 120));
  q.addEventListener('focus', renderResults);

  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea')) return;
    const layer = LAYERS.find((l) => l.key === e.key);
    if (layer) { setLayer(layer); return; }
    if (e.key === '/') { e.preventDefault(); q.focus(); }
    else if (e.key === 'Escape') { if (state.device) selectDevice(null); else if (state.rack) closeSheet(); else scene.overview(); }
    else if ((e.key === 'f' || e.key === 't') && state.rack) {
      state.view = state.view === 'front' ? 'rear' : 'front';
      scene.flyToRack(state.rack, state.view === 'rear'); renderSheet();
    }
  });
  window.addEventListener('hashchange', () => {
    const h = parseHash();
    if (h?.rack && h.rack !== state.rack) selectRack(h.rack, { device: h.device });
  });
}
