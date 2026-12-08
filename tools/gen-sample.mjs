#!/usr/bin/env node
// Gera frontend/data/netbox-sample.json: um data center fictício descrito com
// a mesma forma de objeto que a API REST do NetBox devolve (/api/dcim/...).
// Determinístico (semente fixa) para que o diff do JSON só mude quando o
// gerador mudar.  Uso: node tools/gen-sample.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

let seed = 20261208;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const chance = (p) => rnd() < p;
const ref = (o, extra = {}) => ({ id: o.id, name: o.name, slug: o.slug, ...extra });
const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const st = (value, label) => ({ value, label });

const site = { id: 1, name: 'DC Central', slug: 'dc-central', status: st('active', 'Active'),
  facility: 'Campus 1 · Prédio B', time_zone: 'America/Sao_Paulo' };

const locations = [
  { id: 11, name: 'Data Hall A', slug: 'data-hall-a', site: ref(site), status: st('active', 'Active'),
    custom_fields: { rows: ['A', 'B', 'C', 'D'], racks_per_row: 12 } },
  { id: 12, name: 'Sala B · Colocation', slug: 'sala-b-colocation', site: ref(site), status: st('active', 'Active'),
    custom_fields: { rows: ['E', 'F'], racks_per_row: 8 } },
];

const tenants = [
  ['Infra interna', 'infra'], ['Banco Aurora', 'fin'], ['Rede Pampa ISP', 'isp'],
  ['Logística Trilho', 'log'], ['Clínica Ventura', 'saude'], ['Estúdio Faro', 'midia'],
  ['Laboratório Quanta', 'pesquisa'],
].map(([name, group], i) => ({ id: 100 + i, name, slug: slug(name), group: { name: group } }));
const T = Object.fromEntries(tenants.map((t) => [t.slug, t]));

const roles = [
  ['Servidor', '7f8c8d'], ['Switch ToR', '2f6fd6'], ['Core / Spine', '1f4fa8'], ['Storage', '8e44ad'],
  ['Firewall', 'c0392b'], ['Patch panel', '95a5a6'], ['Organizador', '7f7f7f'], ['GPU', 'd35400'],
  ['Blade chassis', '16a085'], ['Backup / Fita', '6d6d6d'], ['Console / KVM', '555555'], ['Roteador', '2c3e50'],
].map(([name, color], i) => ({ id: 200 + i, name, slug: slug(name), color }));
const R = Object.fromEntries(roles.map((r) => [r.slug, r]));

const mfr = Object.fromEntries(['Dell', 'HPE', 'Cisco', 'Juniper', 'NetApp', 'Fortinet', 'Supermicro', 'Arista', 'Furukawa', 'Opengear', 'Lenovo']
  .map((n, i) => [n, { id: 300 + i, name: n, slug: slug(n) }]));

// [fabricante, modelo, U, profundidade total?, W alocados, papel]
const typeDefs = [
  ['Dell', 'PowerEdge R660', 1, true, 310, 'servidor'],
  ['Dell', 'PowerEdge R760', 2, true, 430, 'servidor'],
  ['HPE', 'ProLiant DL360 Gen11', 1, true, 290, 'servidor'],
  ['HPE', 'ProLiant DL380 Gen11', 2, true, 410, 'servidor'],
  ['Lenovo', 'ThinkSystem SR650 V3', 2, true, 420, 'servidor'],
  ['Cisco', 'Nexus 93180YC-FX3', 1, true, 350, 'switch-tor'],
  ['Arista', '7050SX3-48YC8', 1, true, 300, 'switch-tor'],
  ['Juniper', 'QFX5120-32C', 1, true, 420, 'core-spine'],
  ['Juniper', 'MX204', 1, true, 400, 'roteador'],
  ['NetApp', 'AFF A400', 4, true, 950, 'storage'],
  ['Dell', 'PowerStore 1200T', 2, true, 1100, 'storage'],
  ['Fortinet', 'FortiGate 1800F', 2, true, 460, 'firewall'],
  ['Furukawa', 'Patch panel 24p Cat6A', 1, false, 0, 'patch-panel'],
  ['Furukawa', 'Patch panel fibra 48 LC', 1, false, 0, 'patch-panel'],
  ['Furukawa', 'Organizador horizontal', 1, false, 0, 'organizador'],
  ['Supermicro', 'SYS-421GE-TNRT (GPU)', 4, true, 4800, 'gpu'],
  ['HPE', 'Synergy 12000 Frame', 10, true, 4200, 'blade-chassis'],
  ['Dell', 'PowerVault ML3', 3, true, 220, 'backup-fita'],
  ['Opengear', 'CM8100 Console', 1, false, 25, 'console-kvm'],
];
const deviceTypes = typeDefs.map(([m, model, u, full, w, role], i) => ({
  id: 400 + i, manufacturer: ref(mfr[m]), model, slug: slug(`${m} ${model}`), u_height: u, is_full_depth: full,
  // No NetBox o consumo fica nos power-port templates do tipo de equipamento.
  power_port_templates: w ? [{ name: 'PSU1', maximum_draw: Math.round(w * 1.6), allocated_draw: w }] : [],
  _role: role,
}));
const DT = (model) => deviceTypes.find((d) => d.model === model);

const racks = [];
const devices = [];
const powerFeeds = [];
let rackId = 1000, devId = 5000, feedId = 9000, ipN = 10;

function addDevice(rack, type, position, face, opts = {}) {
  const t = DT(type);
  const role = R[t._role];
  const status = opts.status || (chance(0.006) ? st('failed', 'Failed') : chance(0.008) ? st('offline', 'Offline') : st('active', 'Active'));
  const tenant = opts.tenant === undefined ? rack.tenant : opts.tenant;
  const prefix = { servidor: 'srv', 'switch-tor': 'sw', 'core-spine': 'spine', roteador: 'rt', storage: 'stg', firewall: 'fw',
    'patch-panel': 'pp', organizador: 'org', gpu: 'gpu', 'blade-chassis': 'blade', 'backup-fita': 'tape', 'console-kvm': 'con' }[t._role];
  const n = devices.filter((d) => d.rack.id === rack.id && d.role.slug === role.slug).length + 1;
  const hasIp = !['patch-panel', 'organizador'].includes(t._role);
  const d = {
    id: devId++,
    name: `${rack.name.toLowerCase()}-${prefix}${String(n).padStart(2, '0')}`,
    device_type: { id: t.id, manufacturer: t.manufacturer, model: t.model, slug: t.slug },
    role: ref(role), tenant: tenant ? ref(tenant) : null,
    site: ref(site), location: rack.location, rack: { id: rack.id, name: rack.name },
    position, face: face === 'front' ? st('front', 'Front') : st('rear', 'Rear'),
    status,
    serial: hasIp ? `${t.manufacturer.slug.slice(0, 2).toUpperCase()}${Math.floor(rnd() * 1e8).toString(36).toUpperCase()}` : '',
    asset_tag: hasIp ? `PAT-${String(devId).padStart(6, '0')}` : null,
    primary_ip4: hasIp ? { address: `10.${rack.location.id}.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 2}/24` } : null,
    custom_fields: {},
  };
  devices.push(d);
  return d;
}

// Ocupa posições de baixo para cima, deixando buracos de vez em quando.
function fillFrom(rack, used, startU, endU, list, face = 'front', opts = {}) {
  let u = startU;
  for (const type of list) {
    const h = DT(type).u_height;
    if (chance(opts.gap ?? 0.12)) u += 1 + Math.floor(rnd() * 2);
    if (u + h - 1 > endU) break;
    let clash = false;
    for (let k = u; k < u + h; k++) if (used.has(k)) clash = true;
    if (clash) { u += h; continue; }
    for (let k = u; k < u + h; k++) used.add(k);
    addDevice(rack, type, u, face, opts);
    u += h;
  }
  return u;
}

const servers = ['PowerEdge R660', 'PowerEdge R760', 'ProLiant DL360 Gen11', 'ProLiant DL380 Gen11', 'ThinkSystem SR650 V3'];

function buildRack(loc, row, pos, kind, tenant, uHeight) {
  const name = `${row}${String(pos).padStart(2, '0')}`;
  const rack = {
    id: rackId++, name, facility_id: `${loc.slug.toUpperCase().slice(0, 2)}-${name}`,
    site: ref(site), location: ref(loc), tenant: tenant ? ref(tenant) : null,
    status: kind === 'planned' ? st('planned', 'Planned') : kind === 'reserved' ? st('reserved', 'Reserved') : st('active', 'Active'),
    role: { name: kind === 'network' ? 'Rede' : kind === 'colo' ? 'Colocation' : 'Computação' },
    form_factor: st('4-post-cabinet', '4-post cabinet'), width: st(19, '19 inches'),
    u_height: uHeight, starting_unit: 1, desc_units: false,
    outer_width: 600, outer_depth: kind === 'network' ? 1070 : 1200, outer_unit: st('mm', 'Millimeters'),
    // Campos personalizados: o NetBox não modela fileira/posição no piso.
    custom_fields: { fileira: row, posicao_fileira: pos, temp_entrada_c: null },
  };
  racks.push(rack);

  const used = new Set();
  const top = uHeight;
  if (kind === 'planned' || kind === 'reserved') {
    if (kind === 'reserved') addDevice(rack, 'Patch panel 24p Cat6A', top, 'front', { status: st('planned', 'Planned') });
    return rack;
  }
  // Topo do rack: patch panel, organizador, ToR(s).
  const topList = kind === 'network'
    ? ['Patch panel fibra 48 LC', 'Patch panel fibra 48 LC', 'Organizador horizontal', 'Patch panel 24p Cat6A', 'Patch panel 24p Cat6A', 'Organizador horizontal']
    : ['Patch panel 24p Cat6A', 'Organizador horizontal'];
  let u = top;
  for (const t of topList) { used.add(u); addDevice(rack, t, u, 'front', { status: st('active', 'Active') }); u--; }
  if (kind !== 'network') {
    const tor = chance(0.5) ? 'Nexus 93180YC-FX3' : '7050SX3-48YC8';
    for (let i = 0; i < 2; i++) { used.add(u); addDevice(rack, tor, u, 'front'); u--; }
  }
  // Traseira: console server em alguns racks (meia profundidade, encaixa atrás).
  if (chance(0.35)) { used.add(top - 2); addDevice(rack, 'CM8100 Console', top - 2, 'rear'); }

  const ceiling = u;
  if (kind === 'network') {
    const list = ['MX204', 'MX204', 'QFX5120-32C', 'QFX5120-32C', 'QFX5120-32C', 'QFX5120-32C', 'FortiGate 1800F', 'FortiGate 1800F'];
    fillFrom(rack, used, 18, ceiling, list, 'front', { gap: 0.3 });
  } else if (kind === 'storage') {
    fillFrom(rack, used, 2, ceiling, ['AFF A400', 'AFF A400', 'PowerStore 1200T', 'PowerStore 1200T', 'PowerVault ML3', ...Array(4).fill(0).map(() => pick(servers))]);
  } else if (kind === 'gpu') {
    fillFrom(rack, used, 2, ceiling, ['SYS-421GE-TNRT (GPU)', 'SYS-421GE-TNRT (GPU)', 'SYS-421GE-TNRT (GPU)', 'SYS-421GE-TNRT (GPU)', 'PowerEdge R760'], 'front', { gap: 0.4 });
  } else if (kind === 'blade') {
    fillFrom(rack, used, 2, ceiling, ['Synergy 12000 Frame', 'Synergy 12000 Frame', 'Synergy 12000 Frame'], 'front', { gap: 0.2 });
  } else {
    const density = kind === 'colo' ? 0.25 + rnd() * 0.45 : 0.45 + rnd() * 0.45;
    const target = Math.floor((ceiling - 2) * density);
    const list = [];
    let sum = 0;
    while (sum < target) { const s = pick(servers); list.push(s); sum += DT(s).u_height; }
    fillFrom(rack, used, 2, ceiling, list);
    // Alguns equipamentos "em instalação" e outros "planejados".
    for (const d of devices.filter((x) => x.rack.id === rack.id && x.role.slug === 'servidor')) {
      if (chance(0.05)) d.status = st('staged', 'Staged');
      else if (chance(0.04)) d.status = st('planned', 'Planned');
    }
  }
  return rack;
}

// Plano de cada sala.  kind por posição.
const hallA = {
  A: ['network', 'compute', 'compute', 'compute', 'storage', 'compute', 'compute', 'blade', 'compute', 'compute', 'compute', 'planned'],
  B: ['network', 'compute', 'compute', 'gpu', 'gpu', 'gpu', 'compute', 'compute', 'storage', 'compute', 'reserved', 'planned'],
  C: ['network', 'compute', 'compute', 'compute', 'compute', 'blade', 'storage', 'compute', 'compute', 'compute', 'compute', 'compute'],
  D: ['network', 'storage', 'compute', 'compute', 'compute', 'compute', 'compute', 'planned', 'planned', 'reserved', 'compute', 'compute'],
};
const hallATenants = {
  A: ['infra', 'infra', 'infra', 'banco-aurora', 'banco-aurora', 'banco-aurora', 'banco-aurora', 'banco-aurora', 'logistica-trilho', 'logistica-trilho', 'logistica-trilho', null],
  B: ['infra', 'clinica-ventura', 'clinica-ventura', 'laboratorio-quanta', 'laboratorio-quanta', 'laboratorio-quanta', 'estudio-faro', 'estudio-faro', 'estudio-faro', 'infra', 'banco-aurora', null],
  C: ['infra', 'infra', 'infra', 'infra', 'rede-pampa-isp', 'rede-pampa-isp', 'rede-pampa-isp', 'banco-aurora', 'banco-aurora', 'clinica-ventura', 'clinica-ventura', 'infra'],
  D: ['infra', 'infra', 'logistica-trilho', 'logistica-trilho', 'estudio-faro', 'estudio-faro', 'infra', null, null, 'rede-pampa-isp', 'infra', 'infra'],
};
const heights = [42, 42, 45, 48];
for (const row of Object.keys(hallA)) {
  hallA[row].forEach((kind, i) => {
    const t = hallATenants[row][i];
    const h = kind === 'network' ? 45 : kind === 'gpu' ? 48 : pick(heights);
    buildRack(locations[0], row, i + 1, kind, t ? T[t] : null, h);
  });
}
const salaB = {
  E: ['network', 'colo', 'colo', 'colo', 'colo', 'colo', 'colo', 'planned'],
  F: ['colo', 'colo', 'colo', 'colo', 'colo', 'reserved', 'planned', 'planned'],
};
const salaBTenants = {
  E: ['rede-pampa-isp', 'rede-pampa-isp', 'rede-pampa-isp', 'estudio-faro', 'estudio-faro', 'clinica-ventura', 'logistica-trilho', null],
  F: ['banco-aurora', 'banco-aurora', 'laboratorio-quanta', 'rede-pampa-isp', 'estudio-faro', 'clinica-ventura', null, null],
};
for (const row of Object.keys(salaB)) {
  salaB[row].forEach((kind, i) => {
    const t = salaBTenants[row][i];
    buildRack(locations[1], row, i + 1, kind, t ? T[t] : null, 42);
  });
}

// Alimentação A+B por rack (power feeds do NetBox).  Orçamento: feed primário.
for (const r of racks) {
  if (r.status.value === 'planned') continue;
  const gpu = devices.some((d) => d.rack.id === r.id && d.role.slug === 'gpu');
  const blade = devices.some((d) => d.rack.id === r.id && d.role.slug === 'blade-chassis');
  const colo = r.role.name === 'Colocation';
  const amps = gpu ? 63 : colo ? pick([16, 32]) : 32;
  const phase = colo ? st('single-phase', 'Single phase') : st('three-phase', 'Three-phase');
  for (const [side, type] of [['A', 'primary'], ['B', 'redundant']]) {
    powerFeeds.push({
      id: feedId++, name: `${r.name}-${side}`, power_panel: { name: `QDF-${r.custom_fields.fileira}${side}` },
      rack: { id: r.id, name: r.name }, status: st('active', 'Active'), type: st(type, type === 'primary' ? 'Primary' : 'Redundant'),
      supply: st('ac', 'AC'), phase, voltage: phase.value === 'three-phase' ? 380 : 220, amperage: amps, max_utilization: 80,
    });
  }
}

// Temperatura de entrada (amostra estática, não é telemetria): cresce com a carga
// e no fim das fileiras, onde a contenção costuma vazar.
const draw = (rid) => devices.filter((d) => d.rack.id === rid && d.status.value === 'active')
  .reduce((s, d) => s + (deviceTypes.find((t) => t.id === d.device_type.id).power_port_templates[0]?.allocated_draw || 0), 0);
for (const r of racks) {
  const kw = draw(r.id) / 1000;
  const loc = locations.find((l) => l.id === r.location.id);
  const pos = r.custom_fields.posicao_fileira, n = loc.custom_fields.racks_per_row;
  const edge = pos === 1 || pos === n ? 1.6 : pos === 2 || pos === n - 1 ? 0.7 : 0;
  r.custom_fields.temp_entrada_c = r.status.value === 'planned' ? null : +(19.5 + kw * 0.55 + edge + rnd() * 1.8).toFixed(1);
}

const out = {
  _meta: {
    descricao: 'Dados de exemplo do OpenBox. Mesma forma dos objetos da API REST do NetBox (dcim/*, tenancy/*). Tudo fictício.',
    gerado_por: 'tools/gen-sample.mjs', netbox_api: '4.x',
    campos_personalizados: {
      'dcim.rack.fileira': 'Letra da fileira no piso',
      'dcim.rack.posicao_fileira': 'Posição do rack na fileira, a partir de 1',
      'dcim.rack.temp_entrada_c': 'Temperatura de entrada (amostra estática)',
      'dcim.location.rows / racks_per_row': 'Planta da sala',
    },
  },
  sites: [site], locations, tenants, device_roles: roles, manufacturers: Object.values(mfr),
  device_types: deviceTypes.map(({ _role, ...t }) => t), racks, devices, power_feeds: powerFeeds,
};
const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'frontend', 'data', 'netbox-sample.json');
writeFileSync(file, JSON.stringify(out, null, 1));
console.log(`racks=${racks.length} devices=${devices.length} feeds=${powerFeeds.length} -> ${file}`);
