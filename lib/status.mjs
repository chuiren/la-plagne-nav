// La Plagne 官网“开放情况”页 (la-plagne.com → 雪道图) 所用的公开 JSON；官方页面自身也是每 60 秒刷新一次。
export const SOURCE = 'https://ouvertures.la-plagne.com/';
const DIFF = { GREEN: 'novice', BLUE: 'easy', RED: 'intermediate', BLACK: 'advanced' };
const SURFACE = new Set(['SURFACE_LIFT', 'MAGIC_CARPET', 'ROPE_TOW']);
// 只有明确 OPEN 才算开放；延迟、大风、临时关闭等一律不可乘坐
const state = (s) => (s === 'OPEN' ? 'open' : !s || /^(UNDEF|UNKNOWN)/.test(s) ? 'unknown' : 'closed');
const clean = (s) => s.replaceAll('.', '').trim();
// 竞技/趣味区不计入雪道统计，但需要其状态（如“比赛专用，禁止进入”）
const EXTRA = new Set(['UNDEF', 'FUN_ZONE', 'BOARDERCROSS']);
const note = (d) => { const m = d?.message, t = (m?.fr_FR || m?.en_US || '').trim(); return t ? { note: t } : {}; };
// 提示里的午间停运（“FERMÉ ENTRE 11H55 ET 14H00”）没有写进 openings，这里补上
function midday(d) {
  const t = `${d?.message?.fr_FR ?? ''} ${d?.message?.en_US ?? ''}`, p = (h, m, x) => `${String(+h % 12 + (x === 'PM' || (!x && +h >= 12) ? 12 : 0)).padStart(2, '0')}:${m || '00'}`;
  const f = t.match(/ENTRE\s+(\d{1,2})\s*H\s*(\d\d)?\s+ET\s+(\d{1,2})\s*H\s*(\d\d)?/i), e = t.match(/BETWEEN\s+(\d{1,2})[.:](\d\d)\s*([AP]M)\s+AND\s+(\d{1,2})[.:](\d\d)\s*([AP]M)/i);
  return f ? [p(f[1], f[2]), p(f[3], f[4])] : e ? [p(e[1], e[2], e[3].toUpperCase()), p(e[4], e[5], e[6].toUpperCase())] : null;
}
const openings = (d) => { const r = ranges(d?.openings), g = midday(d); return g && g[0] < g[1] ? r.flatMap(([a, b]) => (a < g[0] && g[1] < b ? [[a, g[0]], [g[1], b]] : [[a, b]])) : r; };
const ranges = (o) => (o ?? []).map((x) => x.split(' - ')).filter((x) => x.length === 2 && x.every((t) => /^\d\d:\d\d$/.test(t)));

export function parse(statics, dynamics) {
  const items = [], dyn = new Map();
  for (const p of dynamics.poi) for (const k of ['lifts', 'trails']) for (const x of p[k]) dyn.set(k + x.id, x);
  for (const p of statics.poi) {
    for (const l of p.lifts) {
      const d = dyn.get('lifts' + l.id);
      items.push({ kind: 'lift', name: clean(l.name), sector: clean(p.name), surface: SURFACE.has(l.liftType), detachable: l.liftType.startsWith('DETACHABLE'), status: state(d?.openingStatus), hours: openings(d), ...(/^GLACIERS 1 /.test(l.name) ? { dir: /retour/i.test(l.name) ? 'up' : 'down' } : {}), ...note(d) });
    }
    for (const t of p.trails) {
      if (t.trailType !== 'DOWNHILL_SKIING' && !EXTRA.has(t.trailType)) continue;
      const d = dyn.get('trails' + t.id);
      items.push({ kind: 'piste', name: clean(t.name), sector: clean(p.name), diff: DIFF[t.trailLevel], status: state(d?.openingStatus), hours: openings(d), ...(EXTRA.has(t.trailType) ? { extra: true } : {}), ...note(d) });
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
