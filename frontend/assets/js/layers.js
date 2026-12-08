// Camadas de leitura do mesmo cenário.  Cada camada sabe pintar um rack
// (faixa no topo + piso) e um equipamento, e descreve a própria legenda.
import { STATUS_PT } from './model.js';

export const C = {
  ok: '#3fae6a', warn: '#e7b416', crit: '#e5432f', info: '#3d7fe0', muted: '#8d9089', off: '#4a4d50',
  body: '#7d8389', bodyLight: '#3a3e42', ghost: '#5f6f7d',
};

export const STATUS_COLOR = {
  active: C.ok, planned: C.ghost, staged: C.info, failed: C.crit, offline: C.off,
  decommissioning: '#d9822b', reserved: '#a58bd6', inventory: C.muted,
};

// Paleta categórica para clientes: tons distintos que não brigam com o
// vermelho/verde de status.
const TENANT_PALETTE = ['#9aa3ab', '#e0a23a', '#3aa6b9', '#c4669a', '#7bbf4a', '#d97a4a', '#8a7ce0', '#5fb3a1', '#c9c26a'];
export function tenantColor(t, tenants) {
  if (!t) return '#55585b';
  const i = tenants.findIndex((x) => x.id === t.id);
  return TENANT_PALETTE[i % TENANT_PALETTE.length];
}

function ramp(stops, v) {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i];
      return mix(ca, cb, (v - a) / (b - a));
    }
  }
  return stops[stops.length - 1][1];
}
function mix(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return '#' + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0');
}

export const THERMAL = [[18, '#2f7fd0'], [22, '#3fae9a'], [25, '#9cc23a'], [27, '#e7b416'], [29.5, '#ec7a22'], [32, '#e5432f']];
export const LOAD = [[0, '#2f3a44'], [0.3, '#3d7fe0'], [0.6, '#3fae6a'], [0.8, '#e7b416'], [0.95, '#e5432f']];
export const FREE = [[0, '#e5432f'], [0.15, '#e7b416'], [0.35, '#9cc23a'], [0.7, '#3fae6a']];

const fmtKw = (w) => (w / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const LAYERS = [
  {
    id: 'status', key: '1', name: 'Status', hint: 'O pior estado dentro de cada rack',
    rack: (r) => (r.status === 'planned' ? C.ghost : r.status === 'reserved' ? STATUS_COLOR.reserved : STATUS_COLOR[r.worst]),
    device: (d) => ({ planned: C.ghost, staged: '#2f4f80', failed: '#7a2a22', offline: '#222426', decommissioning: '#6b4a2a' }[d.status] || C.body),
    led: (d) => (d.status === 'offline' || d.status === 'planned' ? null : STATUS_COLOR[d.status]),
    readout: (r) => (r.status === 'planned' ? 'Planejado' : r.status === 'reserved' ? 'Reservado' : STATUS_PT[r.worst]),
    legend: () => ({ kind: 'swatches', items: ['active', 'staged', 'planned', 'offline', 'failed'].map((s) => [STATUS_COLOR[s], STATUS_PT[s]]).concat([[STATUS_COLOR.reserved, 'Rack reservado']]) }),
  },
  {
    id: 'thermal', key: '2', name: 'Térmico', hint: 'Temperatura de entrada do ar frio',
    rack: (r) => (r.inletC == null ? C.off : ramp(THERMAL, r.inletC)),
    device: (d) => (d.rack.inletC == null ? C.body : mix(C.body, ramp(THERMAL, d.rack.inletC), 0.55)),
    led: () => null,
    readout: (r) => (r.inletC == null ? 'sem leitura' : `${r.inletC.toLocaleString('pt-BR')} °C`),
    floor: true,
    legend: () => ({ kind: 'ramp', stops: THERMAL, unit: '°C', note: 'Leitura de exemplo (estática). Telemetria fica para depois.' }),
  },
  {
    id: 'power', key: '3', name: 'Energia', hint: 'Carga alocada sobre o orçamento',
    rack: (r) => (r.budgetW ? ramp(LOAD, r.drawW / r.budgetW) : C.off),
    device: (d) => (d.drawW ? mix(C.body, ramp(LOAD, Math.min(1, d.drawW / d.uHeight / 900)), 0.75) : '#202224'),
    led: () => null,
    readout: (r) => (r.budgetW ? `${fmtKw(r.drawW)} / ${fmtKw(r.budgetW)} kW` : 'sem feed'),
    columns: true,
    legend: () => ({ kind: 'ramp', stops: LOAD.map(([v, c]) => [v * 100, c]), unit: '%', note: 'Coluna sobre o rack = kW alocados.' }),
  },
  {
    id: 'space', key: '4', name: 'U livres', hint: 'Espaço contínuo disponível',
    rack: (r) => ramp(FREE, r.freeU / r.uHeight),
    device: () => '#3a3d40',
    led: () => null,
    readout: (r) => `${r.freeU} de ${r.uHeight} U`,
    freeSlabs: true,
    legend: () => ({ kind: 'ramp', stops: FREE.map(([v, c]) => [v * 100, c]), unit: '% livre', note: 'Blocos verdes dentro do rack = U vagos.' }),
  },
  {
    id: 'tenant', key: '5', name: 'Cliente', hint: 'De quem é cada equipamento',
    rack: (r, ctx) => (r.tenant ? tenantColor(r.tenant, ctx.tenants) : r.tenants[0] ? tenantColor(r.tenants[0], ctx.tenants) : C.off),
    device: (d, ctx) => {
      const c = tenantColor(d.tenant, ctx.tenants);
      return ctx.tenantFilter && d.tenant?.id !== ctx.tenantFilter ? '#1d1f21' : c;
    },
    led: () => null,
    readout: (r) => (r.tenant ? r.tenant.name : r.tenants.length ? r.tenants.map((t) => t.name).join(', ') : 'livre'),
    legend: (ctx) => ({ kind: 'tenants', items: ctx.tenants.map((t) => [tenantColor(t, ctx.tenants), t.name, t.id]) }),
  },
];

export { mix, ramp };
