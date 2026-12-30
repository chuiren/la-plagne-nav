// 生成 data/{resort.json,hillshade.png}
// 用法: node scripts/build-data.mjs [--resort plagne|dolomiti] [--osm overpass.json] [--dem 含 .hgt 的目录] [--statics 官方数据.json]
// 数据: OpenStreetMap (ODbL) + SRTM 1" (AWS Terrain Tiles)
import fs from 'node:fs';
import zlib from 'node:zlib';
import { dist, prepare, nearest } from '../public/router.js';
import { matchStatus } from '../public/match.js';
import { parse } from '../lib/status.mjs';
import { fetchOfficial, matchOfficial, AREAS } from './official-dolomiti.mjs';

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const RESORT = arg('--resort') ?? 'plagne', DOLO = RESORT === 'dolomiti';
const CFG = {
  plagne: { bbox: [45.44, 6.60, 45.585, 6.80], out: '../public/data/', scale: 3, minComp: Infinity },
  // 范围内有 12 个滑雪区，部分互不相连，全部保留
  dolomiti: { bbox: [46.18, 11.45, 46.90, 12.60], out: '../public/dolomiti/data/', scale: 0.6, minComp: 1 },
}[RESORT];
const BBOX = CFG.bbox; // S W N E
const OUT = new URL(CFG.out, import.meta.url);
const bb = BBOX.join(',');
export const QUERY = `[out:json][timeout:120];(
way["piste:type"~"^(downhill|connection)$"](${bb});relation["piste:type"="downhill"](${bb});
way["aerialway"](${bb});node["aerialway"="station"](${bb});way["railway"="funicular"](${bb});
node["place"~"^(village|hamlet|locality|town)$"]["name"](${bb});
nwr["tourism"="alpine_hut"]["name"](${bb});nwr["amenity"="restaurant"]["name"](${bb});
);out body center;>;out skel qt;`;

async function loadOsm() {
  if (arg('--osm')) return JSON.parse(fs.readFileSync(arg('--osm')));
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: QUERY }), headers: { 'user-agent': 'plagne-nav-data-build' } });
  if (!r.ok) throw new Error('Overpass HTTP ' + r.status);
  return r.json();
}
async function loadDem(tile) {
  if (arg('--dem')) return fs.readFileSync(`${arg('--dem')}/${tile}.hgt`);
  const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/skadi/${tile.slice(0, 3)}/${tile}.hgt.gz`);
  if (!r.ok) throw new Error('DEM HTTP ' + r.status);
  return zlib.gunzipSync(Buffer.from(await r.arrayBuffer()));
}

const LAT0 = Math.floor(BBOX[0]), LON0 = Math.floor(BBOX[1]), LON1 = Math.floor(BBOX[3]);
if (Math.floor(BBOX[2]) !== LAT0) throw new Error('范围跨越整数纬度，需扩展高程读取');
const dem = await Promise.all(Array.from({ length: LON1 - LON0 + 1 }, (_, i) => loadDem(`N${LAT0}E${String(LON0 + i).padStart(3, '0')}`)));
const N = Math.round(Math.sqrt(dem[0].length / 2));
// 相邻瓦片共用一列边缘，按全局列号取值
const raw = (r, c) => { const t = Math.min(dem.length - 1, Math.floor(c / (N - 1))); return dem[t].readInt16BE(2 * (r * N + (c - t * (N - 1)))); };
const K = [1, 2, 1];
const smooth = (r, c) => { let s = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) s += K[i + 1] * K[j + 1] * raw(r + i, c + j); return s / 16; };
const ele = (lat, lon) => {
  const y = (LAT0 + 1 - lat) * (N - 1), x = (lon - LON0) * (N - 1), r = Math.floor(y), c = Math.floor(x), fy = y - r, fx = x - c;
  return (1 - fy) * ((1 - fx) * smooth(r, c) + fx * smooth(r, c + 1)) + fy * ((1 - fx) * smooth(r + 1, c) + fx * smooth(r + 1, c + 1));
};

const osm = await loadOsm();
const on = new Map(), ow = new Map(), rels = [];
for (const e of osm.elements) {
  if (e.type === 'node') on.set(e.id, { ...on.get(e.id), ...e });
  else if (e.type === 'way') ow.set(e.id, { ...ow.get(e.id), ...e });
  else rels.push(e);
}
const inherit = new Map();
for (const r of rels) for (const m of r.members ?? []) if (m.type === 'way') inherit.set(m.ref, { ...r.tags, ...inherit.get(m.ref) });

const nodes = [], id = new Map(), edges = [], ways = [];
const addNode = (key, lat, lon) => {
  if (!id.has(key)) { id.set(key, nodes.length); nodes.push([+lat.toFixed(6), +lon.toFixed(6), Math.round(ele(lat, lon) * 10) / 10]); }
  return id.get(key);
};
const osmNode = (k) => { const n = on.get(k); return addNode(k, n.lat, n.lon); };
const pathLen = (ix) => ix.slice(1).reduce((s, n, i) => s + dist(nodes[ix[i]], nodes[n]), 0);
const r1 = (x) => Math.round(x * 10) / 10;
const LIFTS = new Set(['gondola', 'cable_car', 'mixed_lift', 'chair_lift', 'drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow', 'magic_carpet']);
const DIFFS = { novice: 'novice', easy: 'easy', intermediate: 'intermediate', advanced: 'advanced', expert: 'advanced', freeride: null, extreme: null };
// OSM 的 duration 有人填分钟、有人填秒：用隐含速度判断，都不合理则弃用
const duration = (v, len) => { const m = minutes(v); if (!m) return null; for (const d of [m, m / 60]) { const ms = len / (d * 60); if (ms >= 0.5 && ms <= 13) return Math.round(d * 100) / 100; } return null; };
const minutes = (v) => { if (!v) return null; const p = v.split(':').map(Number); if (p.some(Number.isNaN)) return null; return p.length === 1 ? p[0] : p.length === 2 ? p[0] * 60 + p[1] : p[0] * 60 + p[1] + p[2] / 60; };
const relabeled = new Set();
let _official; const officialList = async () => (_official ??= arg('--statics') ? JSON.parse(fs.readFileSync(arg('--statics'))).Items : await fetchOfficial());
// 官方列出的滑雪巴士和火车不在 OSM 缆车数据里，按上下站坐标补上
async function addShuttles() {
  for (const o of await officialList()) {
    const type = { 14: 'skibus', 15: 'train' }[o['Mapping.dss']?.lifttype_rid]; if (!type) continue;
    const p = ['valleystationpoint', 'mountainstationpoint'].map((k) => o.GpsInfo?.find((x) => x.Gpstype === k)).filter(Boolean);
    // 官方把火车两端标在同一点，改用 Perca（Ried 缆车）和 Versciaco（Helm 缆车）下站
    if (type === 'train' && p.length === 2) { [p[0].Latitude, p[0].Longitude] = [46.790244, 11.97811]; [p[1].Latitude, p[1].Longitude] = [46.731637, 12.329775]; }
    if (p.length < 2 || dist([p[0].Latitude, p[0].Longitude], [p[1].Latitude, p[1].Longitude]) < 300) { skip('shuttle无坐标'); continue; }
    const at = p.map((x) => { const q = [x.Latitude, x.Longitude]; let b = -1, d = 600; nodes.forEach((n, i) => { if (!nodeWays[i].size) return; const e = dist(n, q); if (e < d) { d = e; b = i; } }); return b; });
    if (at.includes(-1) || at[0] === at[1]) { skip('shuttle离雪道过远'); continue; }
    const wi = ways.push({ id: o.Id.split(':').pop(), kind: 'lift', name: o.Shortname, ref: o.Number || null, type, len: Math.round(o.DistanceLength), both: true, line: at, oid: [o.Id] }) - 1;
    edges.push([...at, wi, o.DistanceLength]);
  }
}
const skipped = {}; const skip = (r) => { skipped[r] = (skipped[r] ?? 0) + 1; };
const transfers = [], ends = [], stations = [], flips = [];

// 缆索铁路在 OSM 里常被切成许多小段：按名称合并为一条，首尾为最低点和最高点
for (const name of new Set([...ow.values()].filter((w) => w.tags?.railway === 'funicular' && w.tags.name).map((w) => w.tags.name))) {
  const parts = [...ow.values()].filter((w) => w.tags?.railway === 'funicular' && w.tags.name === name); if (parts.length < 2) continue;
  const all = [...new Set(parts.flatMap((w) => w.nodes))].sort((a, b) => ele(on.get(a).lat, on.get(a).lon) - ele(on.get(b).lat, on.get(b).lon));
  parts.slice(1).forEach((w) => ow.delete(w.id)); parts[0].nodes = [all[0], all.at(-1)];
}

for (const w of ow.values()) {
  let t = w.tags ?? {}; if (!w.nodes) continue;
  if (/^(no|abandoned|disused)$/.test(t.operational_status ?? '') || t.disused === 'yes' || t.abandoned === 'yes') { skip('disused'); continue; }
  const kind = LIFTS.has(t.aerialway) || t.railway === 'funicular' ? 'lift' : t['piste:type'] ? 'piste' : null;
  if (!kind) continue;
  // 仅 La Plagne：排除 Ponturin 河谷以东的 Peisey-Vallandry / Les Arcs 与 Vanoise Express
  const mid = w.nodes.reduce((s, k) => [s[0] + on.get(k).lat / w.nodes.length, s[1] + on.get(k).lon / w.nodes.length], [0, 0]);
  if (!DOLO && mid[0] > 45.535 && mid[1] > 6.748) { skip('outside'); continue; }
  const ix = w.nodes.map(osmNode);
  if (kind === 'lift' && pathLen(ix) < 60 && ['gondola', 'cable_car'].includes(t.aerialway)) { transfers.push([ix[0], ix.at(-1)]); continue; } // 站内换乘
  if (kind === 'lift') {
    const type = t.aerialway ?? 'funicular';
    if (nodes[ix[0]][2] > nodes[ix.at(-1)][2] + 15 && !['gondola', 'cable_car', 'funicular'].includes(type)) { ix.reverse(); flips.push(t.name ?? w.id); }
    const wi = ways.push({ id: 'w' + w.id, kind, name: t.name ?? null, ref: t.ref ?? null, type, dur: duration(t['aerialway:duration'], pathLen(ix)), len: Math.round(pathLen(ix)),
      detachable: t['aerialway:detachable'] === 'yes' || t['aerialway:bubble'] === 'yes' || +t['aerialway:occupancy'] >= 6, both: ['gondola', 'cable_car', 'funicular'].includes(type) || t.oneway === 'no', line: ix }) - 1;
    const stops = ix.map((n, i) => [n, i]).filter(([, i]) => i === 0 || i === ix.length - 1 || on.get(w.nodes[ix[0] === id.get(w.nodes[0]) ? i : ix.length - 1 - i])?.tags?.aerialway === 'station');
    for (let i = 0; i < stops.length; i++) for (let j = i + 1; j < stops.length; j++)
      edges.push([stops[i][0], stops[j][0], wi, r1(pathLen(ix.slice(stops[i][1], stops[j][1] + 1)))]);
    stops.forEach(([n]) => stations.push(n));
    continue;
  }
  const inh = inherit.get(w.id) ?? {};
  t = { ...inh, ...t };
  const diff = t['piste:type'] === 'connection' ? 'novice' : DIFFS[t['piste:difficulty']];
  if (diff === null) { skip('freeride'); continue; }
  if (t.area === 'yes' || (ix[0] === ix.at(-1) && t.oneway !== 'yes')) { skip('area'); continue; }
  const drop = nodes[ix[0]][2] - nodes[ix.at(-1)][2];
  if (drop < -15 && t.oneway !== 'yes') { ix.reverse(); flips.push(t.name ?? w.id); }
  const len = pathLen(ix);
  const wi = ways.push({ id: 'w' + w.id, kind, name: t['piste:name'] ?? t.name ?? null, ref: t['piste:ref'] ?? t.ref ?? null, diff: diff ?? (DOLO ? 'intermediate' : 'easy'), guessed: diff ? undefined : true,
    len: Math.round(len), both: t.oneway === 'no' || t['piste:oneway'] === 'no' || t['piste:type'] === 'connection' || (Math.abs(drop) < 5 && Math.abs(drop) / len < 0.015) || undefined }) - 1;
  // 过长的直段加密，保证定位与就近连接的精度
  for (let i = 1; i < ix.length; i++) {
    const a = nodes[ix[i - 1]], b = nodes[ix[i]], L = dist(a, b), n = Math.max(1, Math.ceil(L / 60)); let p = ix[i - 1];
    for (let k = 1; k <= n; k++) {
      const q = k === n ? ix[i] : addNode(`${w.id}/${i}/${k}`, a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n);
      edges.push([p, q, wi, r1(L / n)]); p = q;
    }
  }
  ends.push([ix[0], wi], [ix.at(-1), wi]);
}

// 短距离步行/滑行连接：雪道端点 ↔ 其他雪道，缆车站 ↔ 附近雪道和缆车站
const nodeWays = nodes.map(() => new Set());
for (const [a, b, w] of edges) { nodeWays[a].add(w); nodeWays[b].add(w); }
const link = ways.push({ id: 'link', kind: 'link', name: null }) - 1, seen = new Set();
const connect = (a, b) => { const k = a < b ? a + '_' + b : b + '_' + a; if (a !== b && !seen.has(k)) { seen.add(k); edges.push([a, b, link, Math.max(1, r1(dist(nodes[a], nodes[b])))], [b, a, link, Math.max(1, r1(dist(nodes[a], nodes[b])))]); } };
const cell = (n, dy = 0, dx = 0) => (Math.floor(nodes[n][0] / 0.003) + dy) * 1e6 + Math.floor(nodes[n][1] / 0.003) + dx, grid = new Map();
nodes.forEach((_, i) => { if (nodeWays[i].size) { const k = cell(i); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); } });
const near = (n, radius, maxClimb) => {
  const best = new Map(), around = [];
  for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) around.push(...(grid.get(cell(n, dy, dx)) ?? []));
  for (const m of around) {
    if (m === n) continue;
    const d = dist(nodes[n], nodes[m]);
    if (d > radius || Math.abs(nodes[m][2] - nodes[n][2]) > maxClimb) continue;
    for (const w of nodeWays[m]) if (!nodeWays[n].has(w) && !(ways[w].kind === 'lift' && !stationSet.has(m)) && d < (best.get(w)?.[1] ?? Infinity)) best.set(w, [m, d]);
  }
  return [...best.values()].map((x) => x[0]);
};
for (const [a, b] of transfers) connect(a, b);
const stationSet = new Set(stations);
for (const s of stationSet) for (const m of near(s, 150, 25)) connect(s, m);
for (const [e] of ends) for (const m of near(e, 45, 12)) connect(e, m);

if (DOLO) await addShuttles();
// 只保留主网络；多雪区时保留所有含官方缆车的连通部分
const comp = nodes.map((_, i) => i), find = (x) => { while (comp[x] !== x) x = comp[x] = comp[comp[x]]; return x; };
for (const [a, b] of edges) comp[find(a)] = find(b);
const size = {}; for (const [a] of edges) size[find(a)] = (size[find(a)] ?? 0) + 1;
const main = +Object.entries(size).sort((a, b) => b[1] - a[1])[0][0];
let dss = null, hasOfficial = null;
if (DOLO) { dss = matchOfficial(await officialList(), ways, edges, nodes, relabeled); hasOfficial = new Set(edges.filter(([, , w]) => ways[w].kind === 'lift' && ways[w].oid).map(([a]) => find(a))); }
const kept = (a) => (DOLO ? hasOfficial.has(find(a)) : find(a) === main);
const keptW = new Set(), remap = new Map(), nn = [], ne = [], wm = new Map(), nw = [];
const mapN = (n) => { if (!remap.has(n)) remap.set(n, nn.push(nodes[n]) - 1); return remap.get(n); };
const mapW = (w) => { if (!wm.has(w)) wm.set(w, nw.push(ways[w]) - 1); return wm.get(w); };
for (const [a, b, w, l] of edges) if (kept(a)) { ne.push([mapN(a), mapN(b), mapW(w), l]); keptW.add(w); }
const dropped = ways.filter((w, i) => w.kind !== 'link' && !keptW.has(i)).map((w) => w.name ?? w.id);
for (const w of nw) if (w.line) w.line = w.line.map((n) => nodes[n].slice(0, 2));

// 目的地：村镇、缆车站之外的山间餐厅等，挂到最近的网络节点
const net = prepare({ nodes: nn, edges: ne, ways: nw });
const pois = [];
for (const e of [...on.values(), ...ow.values(), ...rels]) {
  const t = e.tags ?? {}, kind = t.place ? 'place' : t.tourism === 'alpine_hut' ? 'hut' : t.amenity === 'restaurant' ? 'food' : null;
  const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
  if (!kind || !t.name || lat == null) continue;
  const { node: best, dist: d } = nearest(net, [lat, lon]);
  const reach = DOLO && kind === 'place' ? (/village|town/.test(t.place) ? 1200 : 250) : { place: 450, hut: 150, food: 100 }[kind];
  const it = DOLO && t['name:it'], alt = it ? [t.name, t['name:de'], t['name:lld']].filter((x) => x && x !== it).join(' / ') : '';
  if (d <= reach) pois.push({ name: it || t.name, alt: alt || undefined, big: (DOLO && /village|town/.test(t.place ?? '')) || undefined, kind, lat, lon, node: best, ele: Math.round(ele(lat, lon)), walk: Math.round(d), area: DOLO ? dss.areaAt([lat, lon]) : undefined });
}

if (!DOLO) {
// 官方缆车类型：标出高速（脱挂式）椅式缆车
const statics = arg('--statics') ? JSON.parse(fs.readFileSync(arg('--statics'))) : await (await fetch('https://ouvertures.la-plagne.com/datas_statics.json')).json();
const official = parse(statics, { poi: [] });
{ const m = matchStatus(nw, official.filter((i) => i.kind === 'lift').map((i) => ({ ...i, status: i.detachable ? 'fast' : 'slow' }))); for (const w of nw) if (m.status[w.id]) w.detachable = m.status[w.id] === 'fast'; }
// 难度与官方不一致时以官方为准
{ const m = matchStatus(nw, official); for (const w of nw) { const o = m.official[w.id]; if (w.kind === 'piste' && o?.length === 1 && o[0].diff && o[0].diff !== w.diff) { relabeled.add(`${w.name}: ${w.diff}→${o[0].diff}`); w.diff = o[0].diff; } } }
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(new URL('resort.json', OUT), JSON.stringify({ generated: osm.osm3s?.timestamp_osm_base ?? new Date().toISOString(), areas: DOLO ? AREAS : undefined, bbox: BBOX, nodes: nn, edges: ne, ways: nw, pois }));

// 山体阴影底图 + 50 m 等高线（离线可用）
{
  const S = CFG.scale, [s, w, n, e] = BBOX, W = Math.round((e - w) * 3600 * S * 0.7), H = Math.round((n - s) * 3600 * S), px = Buffer.alloc((W * 3 + 1) * H);
  const z = new Float32Array((W + 2) * (H + 2));
  for (let y = 0; y < H + 2; y++) for (let x = 0; x < W + 2; x++) z[y * (W + 2) + x] = ele(n - (y - 0.5) / H * (n - s), w + (x - 0.5) / W * (e - w));
  const px_m = 111320 * (n - s) / H;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y + 1) * (W + 2) + x + 1, dx = (z[i + 1] - z[i - 1]) / (2 * px_m), dy = (z[i + W + 2] - z[i - W - 2]) / (2 * px_m);
    const l = (dx * 0.5 + dy * 0.5 + 0.707) / Math.hypot(dx, dy, 1);
    let v = Math.min(1, Math.max(0, 0.42 + 0.72 * l));
    const c = (k) => Math.floor(z[k] / k50), k50 = DOLO ? 100 : 50;
    if (c(i) !== c(i + 1) || c(i) !== c(i + W + 2)) v *= Math.floor(Math.max(z[i], z[i + 1], z[i + W + 2]) / k50) % 5 === 0 ? 0.84 : 0.94;
    const o = y * (W * 3 + 1) + 1 + x * 3; const q = Math.round(v * 24) / 24;
    px[o] = 150 + 103 * q; px[o + 1] = 170 + 84 * q; px[o + 2] = 192 + 63 * q;
  }
  const crcT = Array.from({ length: 256 }, (_, k) => { for (let i = 0; i < 8; i++) k = k & 1 ? 0xedb88320 ^ (k >>> 1) : k >>> 1; return k >>> 0; });
  const crc = (b) => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(crc(b)); return Buffer.concat([l, b, c]); };
  const h = Buffer.alloc(13); h.writeUInt32BE(W, 0); h.writeUInt32BE(H, 4); h[8] = 8; h[9] = 2;
  fs.writeFileSync(new URL('hillshade.png', OUT), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(px, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}
const cnt = (k) => nw.filter((w) => w.kind === k).length;
console.log({ nodes: nn.length, edges: ne.length, pistes: cnt('piste'), lifts: cnt('lift'), pois: pois.length, skipped, flipped: flips, relabeled: [...relabeled], dropped: DOLO ? dropped.length : dropped, official: dss?.report });
