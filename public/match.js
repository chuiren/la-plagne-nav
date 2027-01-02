// 把官方状态列表里的名称对应到地图（OSM）上的雪道/缆车。
// ALIAS：官方写法 → OSM 写法（均为 norm 之后的形式）
const ALIAS = { borselieriii: 'borselier3', plagne1800: '1800', glacier1retourrochemio: 'glacier1', glacier1verlive3000: 'glacier1', stadejeanluccretier: 'stadeslalomjeanluccretier', stadechampagny: 'stadeslalomchampagny', boicroizelin: 'boicrozelin' };
const SURFACE = new Set(['drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow', 'magic_carpet']);
export const norm = (s) => (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/œ/g, 'oe').replace(/\bsaint\b/g, 'st')
  .replace(/\b(telesieges?|teleskis?|telecabines?|telepheriques?|telecorde|tapis|funiculaire|piste|tsd?\d*|tke?\d*|tc\d*|tph|debrayable)\b/g, ' ')
  .replace(/\b(le|la|les|l|du|de|des|d)\b/g, ' ').replace(/([a-z]{2})s\b/g, '$1').replace(/[^a-z0-9]+/g, '');

// 官方把跨零点的运行时间拆成 00:00–01:00 和 08:00–23:59，还原为 08:00–25:00（即次日 01:00）
export const acrossMidnight = (h) => (h.length > 1 && h[0][0] === '00:00' && h.at(-1)[1] >= '23:59' ? [...h.slice(1, -1), [h.at(-1)[0], `${24 + +h[0][1].slice(0, 2)}${h[0][1].slice(2)}`]] : h);
// 一段路对应多个官方条目时取共同开放的时段
const common = (a, b) => a.flatMap(([o, c]) => b.map(([p, d]) => [o > p ? o : p, c < d ? c : d]).filter(([x, y]) => x < y));
function hoursOf(pick) { const L = pick.map((i) => i.hours ?? []).filter((h) => h.length).map(acrossMidnight); return L.length ? L.reduce(common) : []; }

/** items: [{kind:'lift'|'piste', name, diff?, surface?, status, hours?}] */
export function matchStatus(ways, items) {
  const idx = new Map();
  for (const it of items) {
    const n = norm(it.name), k = it.kind + ':' + (ALIAS[n] ?? n);
    idx.set(k, [...(idx.get(k) ?? []), it]);
  }
  const onMap = new Set(ways.filter((w) => w.name).map((w) => w.kind + ':' + norm(w.name)));
  const status = {}, hours = {}, down = {}, notes = {}, official = {}, used = new Set();
  for (const w of ways) {
    if (w.kind === 'link' || !w.name) continue;
    const k = w.kind + ':' + norm(w.name);
    let c = [...(idx.get(k) ?? [])];
    if (w.kind === 'piste') {
      // 官方把一条道分成 Haut/Bas 而地图没分：需要两段都符合；反之地图分段而官方没分：沿用整条的状态
      for (const x of ['haut', 'ba']) if (!onMap.has(k + x)) c.push(...(idx.get(k + x) ?? []));
      if (!c.length) c = [...(idx.get(k.replace(/(haut|ba)$/, '')) ?? [])];
    } else c = c.filter((i) => i.surface === undefined || i.surface === SURFACE.has(w.type)); // 同名厢缆与拖牵（如 Montalbert）
    const exact = c.filter((i) => !i.diff || i.diff === w.diff), pick = exact.length ? exact : c;
    if (!pick.length) continue;
    pick.forEach((i) => used.add(i));
    const s = new Set(pick.map((i) => i.status));
    if (s.size === 1) { const v = [...s][0]; if (v !== 'unknown') status[w.id] = v; } // 状态矛盾 → 保持未知
    // 双向缆车两个方向末班可能不同：hours 为上行，down 为下行
    const up = pick.filter((i) => i.dir !== 'down'), dn = pick.filter((i) => i.dir !== 'up'), h = hoursOf(up.length ? up : pick);
    if (h.length) hours[w.id] = h;
    if (up.length < pick.length && dn.length) down[w.id] = hoursOf(dn);
    const n = [...new Set(pick.map((i) => i.note).filter(Boolean))]; if (n.length) notes[w.id] = n.join('；');
    official[w.id] = pick;
  }
  return { status, hours, down, notes, official, matched: used.size, unmatched: items.filter((i) => !used.has(i)) };
}
