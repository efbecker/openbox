// Adaptador: transforma o payload no formato da API do NetBox no modelo
// interno do OpenBox (sala -> fileiras -> racks -> equipamentos).
// Quando o backend FastAPI existir, ele devolve este mesmo formato e só a
// função loadInventory() muda de origem.

export const U_MM = 44.45;

export async function loadInventory(url = 'data/netbox-sample.json', onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Falha ao carregar ${url}: ${res.status}`);
  let raw;
  if (res.body && onProgress) {
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      onProgress(got);
    }
    const buf = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) { buf.set(c, o); o += c.length; }
    raw = JSON.parse(new TextDecoder().decode(buf));
  } else {
    raw = await res.json();
  }
  return fromNetbox(raw);
}

export function fromNetbox(raw) {
  const typesById = new Map(raw.device_types.map((t) => [t.id, t]));
  const tenantsById = new Map(raw.tenants.map((t) => [t.id, t]));
  const feedsByRack = new Map();
  for (const f of raw.power_feeds || []) {
    if (!f.rack) continue;
    if (!feedsByRack.has(f.rack.id)) feedsByRack.set(f.rack.id, []);
    feedsByRack.get(f.rack.id).push(f);
  }

  const racks = raw.racks.map((r) => {
    const feeds = feedsByRack.get(r.id) || [];
    // Orçamento = feeds primários (o redundante é o espelho em B).
    const budgetW = feeds.filter((f) => f.type?.value !== 'redundant').reduce((s, f) => {
      const k = f.phase?.value === 'three-phase' ? Math.sqrt(3) : 1;
      return s + f.voltage * f.amperage * k * (f.max_utilization ?? 80) / 100;
    }, 0);
    return {
      id: r.id, name: r.name, facilityId: r.facility_id, raw: r,
      locationId: r.location?.id, tenant: r.tenant ? tenantsById.get(r.tenant.id) : null,
      status: r.status?.value || 'active', statusLabel: r.status?.label,
      uHeight: r.u_height, depthMm: r.outer_unit?.value === 'mm' ? r.outer_depth || 1200 : 1200, widthMm: r.outer_width || 600,
      row: r.custom_fields?.fileira, pos: r.custom_fields?.posicao_fileira,
      inletC: r.custom_fields?.temp_entrada_c ?? null,
      feeds, budgetW, devices: [],
    };
  });
  const rackById = new Map(racks.map((r) => [r.id, r]));

  const devices = [];
  for (const d of raw.devices) {
    if (!d.rack || d.position == null) continue; // 0U e não montados ficam fora do mapa
    const t = typesById.get(d.device_type.id);
    const rack = rackById.get(d.rack.id);
    if (!t || !rack) continue;
    const dev = {
      id: d.id, name: d.name, raw: d, rack,
      model: t.model, manufacturer: t.manufacturer.name,
      role: d.role?.name, roleSlug: d.role?.slug,
      tenant: d.tenant ? tenantsById.get(d.tenant.id) : null,
      status: d.status?.value || 'active', statusLabel: d.status?.label,
      position: d.position, uHeight: t.u_height, fullDepth: t.is_full_depth,
      face: d.face?.value || 'front',
      drawW: t.power_port_templates?.reduce((s, p) => s + (p.allocated_draw || 0), 0) || 0,
      ip: d.primary_ip4?.address || null, serial: d.serial, assetTag: d.asset_tag,
    };
    rack.devices.push(dev);
    devices.push(dev);
  }

  for (const r of racks) {
    const occ = new Array(r.uHeight + 1).fill(null).map(() => ({ front: null, rear: null }));
    let drawW = 0;
    for (const d of r.devices) {
      if (d.status === 'active' || d.status === 'failed') drawW += d.drawW;
      for (let u = d.position; u < d.position + d.uHeight && u <= r.uHeight; u++) {
        if (d.fullDepth || d.face === 'front') occ[u].front = d;
        if (d.fullDepth || d.face === 'rear') occ[u].rear = d;
      }
    }
    r.occ = occ;
    r.usedU = occ.slice(1).filter((o) => o.front || o.rear).length;
    r.freeU = r.uHeight - r.usedU;
    r.drawW = drawW;
    r.freeBlocks = [];
    let start = null;
    for (let u = 1; u <= r.uHeight + 1; u++) {
      const free = u <= r.uHeight && !occ[u].front && !occ[u].rear;
      if (free && start == null) start = u;
      if (!free && start != null) { r.freeBlocks.push([start, u - 1]); start = null; }
    }
    r.worst = worstStatus(r.devices.map((d) => d.status));
    const counts = new Map();
    for (const d of r.devices) if (d.tenant) counts.set(d.tenant.id, (counts.get(d.tenant.id) || 0) + d.uHeight);
    r.tenants = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => tenantsById.get(id));
  }

  const locations = raw.locations.map((l) => {
    const lr = racks.filter((r) => r.locationId === l.id);
    const rows = (l.custom_fields?.rows || [...new Set(lr.map((r) => r.row))].sort()).map((name) => ({
      name, racks: lr.filter((r) => r.row === name).sort((a, b) => a.pos - b.pos),
    }));
    return { id: l.id, name: l.name, slug: l.slug, raw: l, rows, racks: lr };
  });

  return { site: raw.sites[0], locations, racks, devices, tenants: raw.tenants, rackById, meta: raw._meta };
}

const severity = { failed: 5, offline: 4, decommissioning: 3, staged: 2, planned: 1, active: 0, inventory: 0 };
export function worstStatus(list) {
  let w = 'active';
  for (const s of list) if ((severity[s] ?? 0) > (severity[w] ?? 0)) w = s;
  return w;
}

export const STATUS_PT = {
  active: 'Ativo', planned: 'Planejado', staged: 'Em instalação', failed: 'Falha', offline: 'Offline',
  decommissioning: 'Desativando', reserved: 'Reservado', inventory: 'Estoque',
};
