// La Plagne 官网“开放情况”页 (la-plagne.com → 雪道图) 所用的公开 JSON；官方页面自身也是每 60 秒刷新一次。
export const SOURCE = 'https://ouvertures.la-plagne.com/';
const DIFF = { GREEN: 'novice', BLUE: 'easy', RED: 'intermediate', BLACK: 'advanced' };
const SURFACE = new Set(['SURFACE_LIFT', 'MAGIC_CARPET', 'ROPE_TOW']);
// 只有明确 OPEN 才算开放；延迟、大风、临时关闭等一律不可乘坐
const state = (s) => (s === 'OPEN' ? 'open' : !s || /^(UNDEF|UNKNOWN)/.test(s) ? 'unknown' : 'closed');
const clean = (s) => s.replaceAll('.', '').trim();
const ranges = (o) => (o ?? []).map((x) => x.split(' - ')).filter((x) => x.length === 2 && x.every((t) => /^\d\d:\d\d$/.test(t)));

export function parse(statics, dynamics) {
  const items = [], dyn = new Map();
  for (const p of dynamics.poi) for (const k of ['lifts', 'trails']) for (const x of p[k]) dyn.set(k + x.id, x);
  for (const p of statics.poi) {
    for (const l of p.lifts) {
      const d = dyn.get('lifts' + l.id);
      items.push({ kind: 'lift', name: clean(l.name), sector: clean(p.name), surface: SURFACE.has(l.liftType), detachable: l.liftType.startsWith('DETACHABLE'), status: state(d?.openingStatus), hours: ranges(d?.openings) });
    }
    for (const t of p.trails) {
      if (t.trailType !== 'DOWNHILL_SKIING') continue;
      const d = dyn.get('trails' + t.id);
      items.push({ kind: 'piste', name: clean(t.name), sector: clean(p.name), diff: DIFF[t.trailLevel], status: state(d?.openingStatus), hours: ranges(d?.openings) });
    }
  }
  return items;
}

let statics = null, staticsAt = 0;
async function get(f) {
  const r = await fetch(`${SOURCE}${f}?when=${Date.now()}`, { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'plagne-nav' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return { json: await r.json(), at: r.headers.get('last-modified') };
}
export async function fetchStatus() {
  if (!statics || Date.now() - staticsAt > 6 * 36e5) { statics = (await get('datas_statics.json')).json; staticsAt = Date.now(); }
  const d = await get('datas_dynamics.json');
  return { items: parse(statics, d.json), updatedAt: d.at ? new Date(d.at).toISOString() : null };
}
