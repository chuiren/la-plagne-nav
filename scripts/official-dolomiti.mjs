// Dolomiti Superski 官方数据（South Tyrol Open Data Hub，CC0，数据方 dolomitisuperski.com），按坐标+编号/名称对应到 OSM。
import { dist } from '../public/router.js';
import { norm } from '../public/match.js';
export const AREAS = { 1: "Cortina d'Ampezzo", 2: 'Kronplatz / Plan de Corones', 3: 'Alta Badia', 4: 'Val Gardena / Alpe di Siusi', 5: 'Val di Fassa / Carezza', 6: 'Arabba / Marmolada', 7: '3 Zinnen / Tre Cime', 8: 'Val di Fiemme / Obereggen', 9: 'San Martino / Passo Rolle', 10: 'Rio Pusteria / Bressanone', 11: 'Alpe Lusia / San Pellegrino', 12: 'Civetta' };
const API = 'https://tourism.api.opendatahub.com/v1/ODHActivityPoi?pagenumber=1&pagesize=3000&source=dss&active=true&fields=Id,Number,Shortname,Difficulty,Mapping.dss,GpsInfo,DistanceLength,OperationSchedule,Detail.de.Title,Detail.it.Title,Detail.en.Title';
export async function fetchOfficial() { const r = await fetch(API); if (!r.ok) throw new Error('ODH HTTP ' + r.status); return (await r.json()).Items; }

const DIFF = { 2: 'easy', 4: 'intermediate', 6: 'advanced' };
const klassDss = (o) => { const t = o['Mapping.dss'].lifttype_rid; return ['9', '11', '19'].includes(t) ? 'surface' : ['3', '1', '24', '13', '4', '12', '10'].includes(t) ? 'cabin' : ['14', '15'].includes(t) ? 'shuttle' : t ? 'chair' : null; };
const klassOsm = (w) => (w.type === 'chair_lift' ? 'chair' : ['gondola', 'cable_car', 'mixed_lift', 'funicular'].includes(w.type) ? 'cabin' : ['skibus', 'train'].includes(w.type) ? 'shuttle' : 'surface');
const fits = (o, w) => { const k = klassDss(o); return !k || k === klassOsm(w); };
// 官方坐标或写法与地图差别过大的，逐条指定（官方名 → 地图名）
const MANUAL = { 'Plose 1': /^Plosebahn I$/, 'Plose 2': /^Plosebahn II$/, 'Cortina - Col Drusciè': /^(Cortina - Colfiere|Colfiere - Col Drusciè)$/, 'Koenig Laurin 1': /^König Laurin I - /, 'Koenig Laurin 2': /^König Laurin II - /, Pfannspitze: /^Pfannspitz - /, Raschötz: /Raschötz/, 'Colbricon Express': /^Colbricon Express$/, 'Skyline Cortina': /Skyline|Son dei Prade/ };
const pt = (o, k) => { const p = o.GpsInfo?.find((x) => x.Gpstype === k); return p?.Latitude ? [p.Latitude, p.Longitude] : null; };
const num = (s) => (s ?? '').toString().toLowerCase().replace(/\s/g, '').replace(/^0+/, '');
const words = (s) => new Set((s ?? '').split(/\s+[-–/]\s+|\/|\(|\)/).map(norm).filter((x) => x.length > 2));
const names = (o) => new Set(['Shortname', 'Detail.de.Title', 'Detail.it.Title', 'Detail.en.Title'].flatMap((k) => [norm(o[k]), ...words(o[k])]).filter((x) => x.length > 2));
const alike = (w, set) => { const a = [norm(w.name), ...words(w.name)].filter((x) => x.length > 2); return a.some((x) => set.has(x)) ? 2 : a.some((x) => x.length > 4 && [...set].some((y) => y.length > 4 && (x.includes(y) || y.includes(x)))) ? 1 : 0; };
// 运行时间按日期段保存，运行时选当天适用的
const hours = (o) => (o.OperationSchedule ?? []).flatMap((s) => (s.OperationScheduleTime ?? []).filter((t) => t.Start !== t.End).map((t) => [s.Start.slice(0, 10), s.Stop.slice(0, 10), t.Start.slice(0, 5), t.End.slice(0, 5)]));

export function matchOfficial(list, ways, edges, nodes, relabeled) {
  const lifts = list.filter((o) => o.Id.includes(':lift:')), slopes = list.filter((o) => o.Id.includes(':slope:'));
  const wn = ways.map(() => []); for (const [a, b, w] of edges) wn[w].push(a, b);
  // 缆车：上下站坐标最近者优先，一对一（同线多段除外）
  const cand = [];
  for (const o of lifts) {
    const v = pt(o, 'valleystationpoint'), m = pt(o, 'mountainstationpoint'), nm = names(o);
    if (!v) continue;
    ways.forEach((w, i) => {
      if (w.kind !== 'lift' || w.oid || !fits(o, w)) return;
      const A = nodes[w.line[0]], B = nodes[w.line.at(-1)], like = w.name ? alike(w, nm) : 0;
      const d = m ? Math.min(Math.max(dist(A, v), dist(B, m)), Math.max(dist(B, v), dist(A, m))) : Math.min(dist(A, v), dist(B, v)) + 150;
      if (d < (like === 2 ? 700 : like ? 400 : 180)) cand.push([d - like * 150, o, i]);
    });
  }
  cand.sort((a, b) => a[0] - b[0]); const usedO = new Set(ways.flatMap((w) => w.oid ?? []));
  for (const [, o, i] of cand) if (!usedO.has(o.Id) && !ways[i].oid) { usedO.add(o.Id); ways[i].oid = [o.Id]; }
  // 第二轮：坐标有误或分段的缆车，按同区 + 同类 + 同名 + 长度吻合
  const seed = ways.filter((w) => w.kind === 'lift' && w.oid).map((w) => [nodes[w.line[0]], +list.find((o) => o.Id === w.oid[0])['Mapping.dss'].regionId]);
  const zone = (p) => { let b, d = Infinity; for (const [q, a] of seed) { const x = dist(p, q); if (x < d) { d = x; b = a; } } return b; };
  for (const o of lifts) {
    if (usedO.has(o.Id)) continue;
    const nm = names(o), man = MANUAL[o.Shortname.trim()], L = o.DistanceLength, free = ways.filter((w) => w.kind === 'lift' && !w.oid && w.name && (man ? man.test(w.name) : alike(w, nm) === 2) && fits(o, w) && zone(nodes[w.line[0]]) === +o['Mapping.dss'].regionId);
    const ok = (x) => Math.abs(x - L) < 0.25 * L, one = free.filter((w) => ok(w.len));
    const pick = man ? free : one.length === 1 ? one : ok(free.reduce((s, w) => s + w.len, 0)) ? free : [];
    if (pick.length) { usedO.add(o.Id); pick.forEach((w) => { w.oid = [o.Id]; }); }
  }
  const byId = new Map(list.map((o) => [o.Id, o]));
  for (const w of ways) if (w.kind === 'lift' && w.oid) {
    const o = byId.get(w.oid[0]), d = o['Mapping.dss']; w.name ??= o.Shortname; w.ref ??= o.Number || null; w.area = +d.regionId;
    const h = hours(o); if (h.length) w.hours = h;
    if (+d.capacity >= 6 || (+d.capacity === 4 && +d.capacity_per_hour > 2400)) w.detachable = true; // 6 人以上椅缆均为脱挂式
  }
  const ref = ways.filter((w) => w.kind === 'lift' && w.area).map((w) => [nodes[w.line[0]], w.area]);
  const areaAt = (p) => { let b, d = Infinity; for (const [q, a] of ref) { const x = dist(p, q); if (x < d) { d = x; b = a; } } return b; };
  // 雪道：编号一致且在附近，或名称一致且在附近；两者都没有时只接受位置几乎重合且颜色相同的唯一候选
  const S = slopes.map((o) => ({ o, p: pt(o, 'position'), n: num(o.Number), nm: names(o), diff: DIFF[o.Difficulty], len: o.DistanceLength })).filter((s) => s.p);
  ways.forEach((w, i) => {
    if (w.kind === 'link') return;
    w.area ??= areaAt(nodes[wn[i][0] ?? w.line?.[0]]);
    if (w.kind !== 'piste') return;
    const pts = [...new Set(wn[i])].map((n) => nodes[n]), r = num(w.ref), sc = [];
    for (const s of S) {
      if (Math.abs(s.p[0] - pts[0][0]) > 0.06) continue;
      const d = Math.min(...pts.map((p) => dist(p, s.p))), like = w.name ? alike(w, s.nm) : 0, eq = r && s.n && r === s.n, col = s.diff === w.diff || (w.diff === 'novice' && s.diff === 'easy');
      const reach = Math.max(600, Math.min(2500, s.len ?? 0));
      let v = 0; const full = w.name && [s.o.Shortname, s.o['Detail.it.Title'], s.o['Detail.de.Title']].some((x) => x && norm(x) === norm(w.name));
      if (eq && like && d < reach + 800) v = full ? 6 : 5; else if (full && d < reach) v = 5.5; else if (eq && d < reach) v = 3; else if (like === 2 && d < reach) v = 3; else if (like === 1 && col && d < 500) v = 1.5; else if (!r && !w.name && col && d < 25) v = 1;
      if (v && r && s.n && !eq && !full) v -= 1.6; // 编号冲突
      if (v > 0.5) sc.push([v + (col ? 0.5 : 0) - d / 5000, s]);
    }
    if (!sc.length) return;
    sc.sort((a, b) => b[0] - a[0]);
    const best = sc.filter((x) => sc[0][0] - x[0] < 0.05).map((x) => x[1]);
    w.oid = best.map((s) => s.o.Id); w._v = sc[0][0]; best.forEach((s) => usedO.add(s.o.Id));
    if (best.length === 1) {
      const s = best[0]; w.name ??= s.o.Shortname || null; w.ref ??= s.o.Number || null;
      // 两边难度不一致时取较难的，避免低估
      const rank = { novice: 0, easy: 1, intermediate: 2, advanced: 3 };
      if (s.diff && sc[0][0] > 2 && (w.guessed ? s.diff !== w.diff : rank[s.diff] > rank[w.diff]) && !(w.diff === 'novice' && s.diff === 'easy')) { relabeled.add(`${w.name}:${w.diff}→${s.diff}`); w.diff = s.diff; }
    }
  });
  // 一条官方雪道的状态最多覆盖约 2.5 倍自身长度的路段，超出部分（匹配最弱的）视为未知
  let trimmed = 0;
  for (const s of S) {
    let sum = 0; const mine = ways.filter((w) => w.kind === 'piste' && w.oid?.includes(s.o.Id)).sort((a, b) => b._v - a._v);
    mine.forEach((w, i) => { sum += w.len; if (i && sum > 2.5 * (s.len || 1000) + 400) { w.oid = w.oid.filter((x) => x !== s.o.Id); if (!w.oid.length) delete w.oid; trimmed++; } });
  }
  for (const w of ways) delete w._v;
  for (const w of ways) if (w.kind === 'piste' && !w.name && w.ref) w.name = `Pista ${w.ref}`;
  const miss = (l) => l.filter((o) => !usedO.has(o.Id)), P = ways.filter((w) => w.kind === 'piste'), km = (l) => Math.round(l.reduce((s, w) => s + w.len, 0) / 1000);
  return { areaAt, report: { trimmed, lifts: `${lifts.length - miss(lifts).length}/${lifts.length}`, slopes: `${slopes.length - miss(slopes).length}/${slopes.length}`, kmMatched: `${km(P.filter((w) => w.oid))}/${km(P)}`, liftMiss: miss(lifts).map((o) => `${o['Mapping.dss'].regionId}:${o.Shortname}(${o['Mapping.dss'].lifttype_rid})`).join(', ') } };
}
