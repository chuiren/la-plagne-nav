import { prepare, plan, connect, nearest, dist, DIFF_LABEL } from './router.js';
import { matchStatus, norm } from './match.js';
// 每个雪场的页面用 window.RESORT 覆盖默认值（La Plagne）
const R = { id: 'plagne', major: /^(Plagne |Belle Plagne|Aime 2000|Champagny|Montchavin|Les Coches)/, feed: 'plagne', every: 60, sync: '', reach: 500, ...window.RESORT };
const $ = (s) => document.getElementById(s), L = window.L;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const COL = { novice: '#16834a', easy: '#1b66cc', intermediate: '#d22f38', advanced: '#17191d' };
const TYPE = { gondola: '厢式缆车', cable_car: '大型缆车', mixed_lift: '混合缆车', chair_lift: '椅式缆车', funicular: '缆索铁路', magic_carpet: '魔毯', rope_tow: '拖绳', skibus: '滑雪巴士', train: '滑雪火车' };
const POI = { place: '村镇', hut: '山间小屋', food: '餐厅' };
const km = (m) => (m < 950 ? `${Math.round(m / 10) * 10} 米` : `${(m / 1000).toFixed(1)} 公里`);
const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch { return null; } };

const g = prepare(await (await fetch('data/resort.json')).json());
const title = (w) => (w.name && w.ref && !w.name.includes(w.ref) ? `${w.name}（${w.ref}）` : w.name) || (w.ref ? `${w.kind === 'lift' ? '缆车' : '雪道'} ${w.ref}` : w.kind === 'lift' ? '未命名缆车' : w.kind === 'piste' ? `未命名${DIFF_LABEL[w.diff]}` : '步行连接');
const S = { from: null, to: null, live: {}, hours: {}, down: {}, notes: {}, usual: null, manual: {}, dep: 0, asOf: null, routes: [], sel: 0, leg: null, pick: null, feed: null };
// 手动标记只在当天有效
const MK = R.id === 'plagne' ? 'manual' : 'manual-' + R.id, areaName = (a) => g.areas?.[a] ?? '';
const today = new Date().toLocaleDateString('sv'), saved = store(MK); if (saved?.day === today) S.manual = saved.v;
const statusOf = (id) => S.manual[id] ?? S.live[id];

// ---------- 地图 ----------
const [s0, w0, n0, e0] = g.bbox, bounds = L.latLngBounds([s0, w0], [n0, e0]);
const map = L.map('map', { minZoom: g.areas ? 9 : 11, maxZoom: 18, maxBounds: L.latLngBounds([g.bbox[0], g.bbox[1]], [g.bbox[2], g.bbox[3]]).pad(0.4), zoomControl: false, preferCanvas: true });
L.control.zoom({ position: 'topright' }).addTo(map); L.control.scale({ imperial: false }).addTo(map);
map.fitBounds(L.latLngBounds(g.nodes.map((n) => [n[0], n[1]])));
const relief = L.imageOverlay('data/hillshade.png', bounds, { attribution: '雪道 © OpenStreetMap 贡献者，高程 SRTM' }).addTo(map);
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, className: 'tiles-soft', attribution: '© OpenStreetMap 贡献者' });
L.control.layers({ '地形（可离线）': relief, 街道地图: osm }).addTo(map);
const lines = {}, geo = {};
for (const w of g.ways) if (w.kind === 'lift') geo[w.id] = [w.line];
for (const [a, b, wi] of g.edges) {
  const w = g.ways[wi]; if (w.kind !== 'piste') continue;
  const parts = (geo[w.id] ??= []), last = parts.at(-1), A = g.nodes[a].slice(0, 2), B = g.nodes[b].slice(0, 2);
  if (last && last.at(-1)[0] === A[0] && last.at(-1)[1] === A[1]) last.push(B); else parts.push([A, B]);
}
const base = L.layerGroup().addTo(map);
for (const w of g.ways) {
  if (!geo[w.id]) continue;
  lines[w.id] = L.polyline(geo[w.id], {}).addTo(base).bindPopup(() => {
    const st = { open: '开放', closed: '关闭' }[statusOf(w.id)] ?? '开放状态未知', h = S.hours[w.id];
    return `<b>${esc(title(w))}</b><br>${w.kind === 'lift' ? TYPE[w.type] ?? '拖牵' : DIFF_LABEL[w.diff]}，${km(w.len)}<br>${st}${w.kind === 'lift' ? hrs(h) : ''}`;
  });
}
function paint() {
  const thin = map.getZoom() < 12 ? 0.5 : 1;
  for (const w of g.ways) {
    const l = lines[w.id]; if (!l) continue;
    const shut = statusOf(w.id) === 'closed', dim = S.routes.length ? 0.45 : 0.95;
    l.setStyle(w.kind === 'lift' ? { color: shut ? '#8c98a3' : '#2c3c4c', weight: 2 * thin, dashArray: shut ? '2 7' : '9 4', opacity: dim }
      : { color: shut ? '#8c98a3' : COL[w.diff], weight: 3 * thin, dashArray: shut ? '3 6' : null, opacity: shut ? 0.6 : dim });
  }
}
const places = L.layerGroup().addTo(map);
const major = (p) => !!p.big || (!g.areas && R.major.test(p.name));
function labels() {
  places.clearLayers(); const z = map.getZoom(), boxes = []; if (z < (g.areas ? 10 : 12)) return;
  // 主要村镇优先，重叠的地名不显示
  for (const p of [...g.pois].sort((a, b) => major(b) - major(a))) {
    if (!major(p) && z < (p.kind === 'place' ? 14 : 16)) continue;
    const q = map.project([p.lat, p.lon], z), w = p.name.length * 7 + 8;
    if (boxes.some((b) => q.x < b.x + b.w && b.x < q.x + w && Math.abs(q.y - b.y) < 17)) continue;
    boxes.push({ x: q.x, y: q.y, w });
    L.marker([p.lat, p.lon], { interactive: false, icon: L.divIcon({ className: 'place', html: esc(p.name), iconSize: null }) }).addTo(places);
  }
}
let wasThin = null; map.on('zoomend', () => { labels(); const t = map.getZoom() < 12; if (t !== wasThin) { wasThin = t; paint(); } }); labels();
const routeLayer = L.layerGroup().addTo(map), pins = L.layerGroup().addTo(map);

// ---------- 搜索 ----------
const byName = new Map();
g.ways.forEach((w, i) => { if (!w.name || w.kind === 'link') return; const k = w.kind + (w.oid ? w.oid.join() : w.name + (w.diff ?? '') + (w.area ?? '')); if (!byName.has(k)) byName.set(k, { w, ids: [] }); byName.get(k).ids.push(i); });
const wayNodes = new Map(); for (const [a, b, w] of g.edges) { if (!wayNodes.has(w)) wayNodes.set(w, [new Set(), new Set()]); const x = wayNodes.get(w); x[0].add(a); x[1].add(b); }
const top = (ns) => ns.reduce((m, n) => (g.nodes[n][2] > g.nodes[m][2] ? n : m)), low = (ns) => ns.reduce((m, n) => (g.nodes[n][2] < g.nodes[m][2] ? n : m));
const items = [];
for (const p of g.pois) items.push({ label: p.name, sub: g.areas ? `${POI[p.kind]}，${areaName(p.area)}${p.walk > 300 ? `，距雪道 ${km(p.walk)}` : ''}` : `${POI[p.kind]}，${p.ele} 米`, node: p.node, at: [p.lat, p.lon], place: p.kind === 'place', rank: p.kind === 'place' ? 0 : 3, alt: p.alt, big: p.big });
for (const { w, ids } of byName.values()) {
  const all = [...new Set(ids.flatMap((i) => [...wayNodes.get(i)[0], ...wayNodes.get(i)[1]]))];
  const where = g.areas ? `，${areaName(w.area)}` : '';
  if (w.type === 'skibus' || w.type === 'train') continue;
  if (w.kind === 'lift') {
    items.push({ label: `${title(w)} 下站`, sub: (TYPE[w.type] ?? '拖牵') + where, node: low(all), rank: 1 }, { label: `${title(w)} 上站`, sub: (TYPE[w.type] ?? '拖牵') + where, node: top(all), rank: 1 });
  } else items.push({ label: `${title(w)} 起点`, sub: DIFF_LABEL[w.diff] + where, node: top(all), diff: w.diff, rank: 2 });
}
items.forEach((i) => { i.key = norm(i.label); i.key2 = i.key + '|' + norm(i.alt); });
function search(q) { const k = norm(q); return items.filter((i) => !k || i.key2.includes(k)).sort((a, b) => !!b.big - !!a.big || (b.key.startsWith(k) - a.key.startsWith(k)) || a.rank - b.rank || a.label.localeCompare(b.label, 'fr')).slice(0, 30); }
for (const f of ['from', 'to']) {
  const inp = $(f), ul = $(f + '-list'); let hits = [], act = -1;
  const close = () => { ul.hidden = true; inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant'); };
  const show = () => {
    hits = search(inp.value); act = -1;
    ul.innerHTML = hits.length ? hits.map((h, i) => `<li role="option" id="${f}-o${i}" data-i="${i}" aria-selected="false">${h.diff ? `<span class="dot ${h.diff}"></span>` : ''}<span>${esc(h.label)}</span><small>${esc(h.sub)}</small></li>`).join('') : '<li>没有匹配的地点</li>';
    ul.hidden = false; inp.setAttribute('aria-expanded', 'true');
  };
  const choose = (i) => { if (!hits[i]) return; const h = hits[i]; setPoint(f, { label: h.label, node: h.node, at: h.at, place: h.place }); close(); };
  inp.addEventListener('focus', () => { inp.select(); show(); }); inp.addEventListener('input', () => { S[f] = null; clearRoutes(); show(); });
  inp.addEventListener('blur', () => setTimeout(() => { close(); if (!S[f] && inp.value && hits.length === 1) choose(0); }, 150));
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return close();
    if (e.key === 'Enter') { e.preventDefault(); return choose(Math.max(0, act)); }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault();
    act = Math.max(0, Math.min(hits.length - 1, act + (e.key === 'ArrowDown' ? 1 : -1)));
    ul.querySelectorAll('li').forEach((li, i) => { li.setAttribute('aria-selected', i === act); if (i === act) { li.scrollIntoView({ block: 'nearest' }); inp.setAttribute('aria-activedescendant', li.id); } });
  });
  ul.addEventListener('pointerdown', (e) => { e.preventDefault(); const li = e.target.closest('li[data-i]'); if (li) { choose(+li.dataset.i); inp.blur(); } });
}
function setPoint(f, p, go = true) { S[f] = p; $(f).value = p?.label ?? ''; drawPins(); if (go) route(); }
function drawPins() { pins.clearLayers(); for (const [f, t] of [['from', '起'], ['to', '终']]) if (S[f]) { const p = S[f].at ?? g.nodes[S[f].node]; L.marker([p[0], p[1]], { icon: L.divIcon({ className: 'pin ' + f, html: t, iconAnchor: [4, 28] }), title: S[f].label }).addTo(pins); } }
function describe(node) { const i = g.edges.find((e) => (e[0] === node || e[1] === node) && g.ways[e[2]].name); return i ? g.ways[i[2]].name : '所选位置'; }
function fromCoord(f, at, prefix, limit) {
  const { node, dist: d } = nearest(g, at);
  if (d > limit) { say(`这个位置离最近的雪道有 ${km(d)}，不在雪场范围内。请搜索地点或在地图上选点。`, true); return false; }
  setPoint(f, { label: `${prefix}（${describe(node)} 附近）`, node, at }); return true;
}
$('gps').onclick = () => {
  if (!navigator.geolocation || !window.isSecureContext) return say('浏览器只在 HTTPS 或 localhost 页面上允许定位。请搜索地点或在地图上选点。', true);
  say('正在定位…');
  navigator.geolocation.getCurrentPosition(({ coords: c }) => { if (fromCoord('from', [c.latitude, c.longitude], '我的位置', R.reach)) { map.setView([c.latitude, c.longitude], Math.max(map.getZoom(), 14), { animate: false }); if (c.accuracy > 100) say(`定位误差约 ${Math.round(c.accuracy)} 米，请核对起点。`, true); if (S.to) route(c.accuracy > 100); } },
    (e) => say(e.code === 1 ? '定位权限被拒绝。请在浏览器设置中允许定位，或手动选择起点。' : '暂时无法定位。请到开阔处重试，或手动选择起点。', true), { enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 });
};
$('swap').onclick = () => { const a = S.from, b = S.to; setPoint('from', b, false); setPoint('to', a, false); route(); };
function setPick(f) { S.pick = f; document.body.classList.toggle('picking', !!f); document.querySelectorAll('.pick').forEach((b) => b.classList.toggle('on', b.dataset.for === f)); }
document.querySelectorAll('.pick').forEach((b) => { b.onclick = () => { setPick(S.pick === b.dataset.for ? null : b.dataset.for); if (S.pick) say(`在地图上点击${S.pick === 'from' ? '起点' : '目的地'}。`); }; });
const onPick = (e) => { if (!S.pick) return; L.DomEvent.stop(e); map.closePopup(); const f = S.pick; setPick(null); fromCoord(f, [e.latlng.lat, e.latlng.lng], '地图选点', R.reach); };
map.on('click', onPick); Object.values(lines).forEach((l) => l.on('click', (e) => { if (S.pick) { l.closePopup(); onPick(e); } }));

// ---------- 路线 ----------
const min = (s) => (s < 60 ? '<1 分钟' : s < 3570 ? `${Math.round(s / 60)} 分钟` : `${Math.floor(Math.round(s / 60) / 60)} 小时 ${Math.round(s / 60) % 60} 分`), pct = (x) => `${Math.round(x * 100)}%`;
const say = (t, warn) => { $('msg').textContent = t; $('msg').classList.toggle('warn', !!warn); };
function clearRoutes() { S.routes = []; S.leg = null; document.body.classList.remove('leg-on'); $('routes').innerHTML = ''; routeLayer.clearLayers(); paint(); }
function route(keepMsg) {
  clearRoutes(); if (!S.from || !S.to) { if (!keepMsg) say(S.from ? '再选择目的地。' : '选择起点和目的地后会自动规划路线。'); return; }
  const st = {}, ahead = $('ahead').checked, now = secNow(); if (!ahead) for (const w of g.ways) { const v = statusOf(w.id); if (v && !(v === 'closed' && !S.manual[w.id] && offHours(w, now))) st[w.id] = v; }
  const [hh, mm] = $('dep').value.split(':').map(Number); S.dep = $('dep').value ? hh * 3600 + mm * 60 : now;
  const useHours = !ahead || !!$('dep').value;
  const same = S.from.node === S.to.node, [cg, a, b] = connect(g, S.from, S.to);
  const r = same ? { routes: [], reason: 'same' } : plan(cg, a, b, { level: $('level').value, wait: +$('wait').value, maxDiff: +$('maxDiff').value, depart: S.dep, hours: useHours ? ranges : null }, st);
  if (!r.routes.length) {
    say(r.reason === 'same' ? '起点和目的地在同一位置。' : r.reason === 'closed' ? `目前没有可走的路线，因为这些已关闭：${[...new Set(r.blockers.map(title))].join('、')}。` : r.reason === 'late' ? lateText(r) : r.reason === 'difficulty' ? `只用${$('maxDiff').selectedOptions[0].text}及以下的雪道到不了。可以调高“最难可滑”。` : g.areas ? '这两处的雪道和缆车不相连，需要乘巴士或开车前往。' : '雪道和缆车网络中没有连接这两点的路线。', true); return;
  }
  const night = !ahead && S.feed?.items?.length && R.feed !== 'dss' && allOff(now);
  if (!keepMsg) say(night ? '现在不在运行时间内，无法得知届时哪些会停运，路线按都会开放计算。出发前请再看一次实时状态。' : ahead ? (useHours ? '提前规划：假定都会开放，并按今天的运行时间检查末班。' : '提前规划：假定所有雪道和缆车都开放。填写出发时间可检查末班。') : S.feed?.items?.length ? '' : '没有实时开放状态，路线按全部开放计算。出发前请核对现场信息。', true);
  S.routes = r.routes; S.sel = 0; renderRoutes(true);
}
function profile(r) {
  const pts = r.legs.flatMap((l) => l.pts), hi = Math.max(...pts.map((p) => p[2])), lo = Math.min(...pts.map((p) => p[2])), tot = r.legs.reduce((s, l) => s + l.len, 0) || 1; let x = 0;
  const X = (d) => (d / tot * 340 + 34).toFixed(1), Y = (z) => (66 - (z - lo) / (hi - lo || 1) * 56).toFixed(1);
  return `<svg class="prof" viewBox="0 0 376 76" preserveAspectRatio="none" role="img" aria-label="海拔剖面，${Math.round(lo)} 至 ${Math.round(hi)} 米"><text x="0" y="14" font-size="11" fill="#53677a">${Math.round(hi)}</text><text x="0" y="70" font-size="11" fill="#53677a">${Math.round(lo)}</text>` +
    r.legs.map((l) => { let px = x; const d = l.pts.map((p, i) => { if (i) px += dist(l.pts[i - 1], p); return `${X(Math.min(px, x + l.len))},${Y(p[2])}`; }).join(' '); x += l.len; return `<polyline points="${d}" fill="none" vector-effect="non-scaling-stroke" stroke-width="3" stroke-linejoin="round" stroke="${l.kind === 'piste' ? COL[l.diff] : l.kind === 'lift' ? '#6b7d8e' : '#a9b9c6'}" ${l.kind === 'lift' ? 'stroke-dasharray="5 4"' : ''}/>`; }).join('') + '</svg>';
}
const secNow = () => { const [h, m, x] = new Date().toLocaleTimeString('en-GB', { timeZone: 'Europe/Paris' }).split(':').map(Number); return h * 3600 + m * 60 + x; };
const hm = (t) => { const m = Math.floor(t / 60) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const clock = (s) => hm(S.dep + s), toSec = (x) => { const [h, m] = x.split(':').map(Number); return h * 3600 + m * 60; };
const ranges = (w, drop = 0) => {
  const h = (drop > 0 && S.down[w.id]) || S.hours[w.id]; if (h) return h.map((x) => x.map(toSec));
  // 没有官方时间的雪道（不含短连接段）按本雪场雪道的常见时间估计
  return w.kind === 'piste' && w.len > 300 && S.usual ? [S.usual] : undefined;
};
function usual() {
  const L = g.ways.filter((w) => w.kind === 'piste' && S.hours[w.id]).map((w) => S.hours[w.id]); if (L.length < 20) return null;
  const mid = (a) => a.sort()[a.length >> 1]; return [toSec(mid(L.map((h) => h[0][0]))), toSec(mid(L.map((h) => h.at(-1)[1])))];
}
const hmd = (t) => (t >= 86400 ? '次日 ' : '') + hm(t);
// La Plagne 收班后全部显示关闭，这不等于当天或第二天不开。雪道没有运行时间，以多数缆车是否在运行时间内为准。
// Dolomiti 的官方状态是全天状态，夜里的“关闭”就是停运，不作此处理
let off = { m: -1 };
function allOff(now) {
  const m = Math.floor(now / 60); if (off.m === m && off.h === S.hours) return off.v;
  const L = Object.values(S.hours); return (off = { m, h: S.hours, v: L.length > 0 && L.filter((h) => now < toSec(h[0][0]) || now > toSec(h.at(-1)[1])).length > L.length * 0.8 }).v;
}
const offHours = (w, now) => { if (R.feed === 'dss') return false; const h = ranges(w); return h ? !h.some(([a, b]) => now >= a && now <= b) : allOff(now); };
function lateText(r) {
  const m = r.missed, at = m ? `预计 ${hm(m.at)} ${m.leg.kind === 'lift' ? `才能坐上 ${title(m.leg)}，已过末班` : `才到 ${title(m.leg)} 雪道，该雪道已在`} ${hmd(m.leg.ranges.at(-1)[1])}${m.leg.kind === 'lift' ? '' : ' 关闭'}。` : '';
  return `${hm(S.dep)} 出发赶不上：${at}${r.latest == null ? '这条路线一天内走不完。' : `按最快路线，最晚需在 ${hmd(r.latest)} 出发。`}`;
}
function safety(r) {
  if (!r.lifts || ($('ahead').checked && !$('dep').value)) return '';
  const na = r.noHours ? `${r.noHours} 趟缆车的运行时间未知，无法预判` : '', old = S.asOf ? `（运行时间为 ${S.asOf} 的数据）` : '';
  if (r.latest == null) return `<div class="safe na">${na || '缆车运行时间未知，无法预判'}</div>`;
  const tight = r.spare < 1800;
  return `<div class="safe${tight ? ' tight' : ''}">${tight ? '衔接很紧' : r.noHours ? '已知时间的都能赶上' : '途中缆车和雪道都能赶上'}：最多可耽搁 ${min(Math.floor(r.spare / 60) * 60)}，最晚 ${hmd(r.latest)} 出发${old}${na ? `。另有 ${na}` : ''}</div>`;
}
const hrs = (h) => (h ? `，${esc(h.map((x) => x.map((t) => hmd(toSec(t))).join('–')).join('、'))}` : '');
// 官方提示为法语，常见的译成中文，其余原样显示
const NOTE = [[/FERM[ÉE]E? POUR LA JOURN/i, '全天关闭'], [/PISTE FERM/i, '雪道关闭'], [/COMP[ÉE]TIT/i, '比赛专用，禁止进入'], [/PARTIELLEMENT|PARTICIALLY/i, '只开放部分路段'], [/VENT FORT/i, '大风'], [/FAIBLE ENNEIGEMENT/i, '积雪较薄'], [/MANQUE DE NEIGE/i, '缺雪'], [/TRONCON 1 UNIQUEMENT/i, '只开第一段']];
const noteOf = (id) => { const t = S.notes[id]; if (!t) return ''; const z = NOTE.find(([r]) => r.test(t)); return z ? z[1] : t; };
function warnLeg(l) {
  const out = l.type === 'skibus' || l.type === 'train' ? ['按班次运行，请先查时刻表'] : []; if (l.kind === 'link') return '';
  if (!$('ahead').checked && S.feed?.items?.length && l.wayIds.some((i) => !statusOf(g.ways[i].id))) out.push('开放状态未知');
  if (l.kind === 'lift') {
    if (l.hold > 60) out.push(`需等到 ${hm(S.dep + l.startsAt + l.hold)} 开始运行`);
    if (l.slack < 1800) out.push(`离末班只剩 ${min(l.slack)}`);
  } else if (l.kind === 'piste') {
    if (l.hold > 60) out.push(`需等到 ${hm(S.dep + l.startsAt + l.hold)} 开放`);
    if (l.slack < 1800) out.push(`${hm(l.close)} 关闭${S.hours[g.ways[l.wayIds[0]].id] ? '' : '（估计）'}，预计 ${hm(l.board)} 进入`);
  }
  const note = [...new Set(l.wayIds.map((i) => noteOf(g.ways[i].id)).filter(Boolean))]; if (note.length) out.push(`官方${R.feed !== 'dss' && allOff(secNow()) ? '当日' : ''}提示：${esc(note.join('、'))}`);
  return out.length ? `<div class="w">${esc(out.join('；'))}</div>` : '';
}
function renderRoutes(fit) {
  $('routes').innerHTML = S.routes.map((r, i) => {
    const sel = i === S.sel, mix = Object.entries(r.byDiff);
    return `<article class="route${sel ? ' sel' : ''}"><button class="rh" data-i="${i}" aria-expanded="${sel}"><span class="rt"><b>${min(r.seconds)}</b><span class="lab">${r.labels.join('、')}</span><span class="eta">${clock(r.seconds)} 到达</span></span>
    <div class="facts">滑行 ${km(r.pisteLen)}，下降 ${Math.round(r.down)} 米，缆车 ${r.lifts} 趟${r.walkLen > 30 ? `，步行 ${km(r.walkLen)}` : ''}，最陡 ${pct(r.max)}<br>${mix.map(([d, m]) => `${DIFF_LABEL[d]} ${km(m)}`).join('，')}</div>
    ${safety(r)}<div class="bar">${r.legs.map((l) => `<i class="${l.kind === 'piste' ? l.diff : ''}" style="flex:${l.seconds}${l.kind === 'piste' ? '' : `;background:${l.kind === 'lift' ? '#6b7d8e' : '#cbd6df'}`}"></i>`).join('')}</div></button>
    ${sel ? profile(r) + `<ol class="legs">${r.legs.map((l, j) => `<li data-leg="${j}" tabindex="0"><span class="dot ${l.kind === 'piste' ? l.diff : l.kind}"></span><div><div class="n">${esc(title(l))}</div><div class="d">${l.kind === 'piste' ? `${DIFF_LABEL[l.diff]}，${km(l.len)}，平均坡度 ${pct(l.avg)}，最陡 ${pct(l.max)}，下降 ${Math.round(l.drop)} 米` : l.kind === 'lift' ? `${TYPE[l.type] ?? '拖牵'}，${km(l.len)}，${l.drop <= 0 ? '上升' : '下降'} ${Math.abs(Math.round(l.drop))} 米，含排队 ${min(l.queue)}${l.board ? `<br>预计 ${hm(l.board)} 上车，末班 ${hmd(l.close)}` : ''}` : km(l.len)}</div>${warnLeg(l)}</div><time>${min(l.seconds)}</time></li>`).join('')}</ol>` : ''}</article>`;
  }).join('');
  S.leg = null; drawRoute(); paint(); if (fit) fitRoute(false);
}
const ll = (l) => l.pts.map((p) => [p[0], p[1]]);
const fitRoute = (animate) => map.fitBounds(L.latLngBounds(S.routes[S.sel].legs.flatMap(ll)).pad(0.12), { animate });
// 画出选中方案；选中某一段时该段加粗描边并标名，其余变淡
function drawRoute() {
  routeLayer.clearLayers(); const { legs } = S.routes[S.sel], on = S.leg === null ? null : legs[S.leg], line = (l, o) => L.polyline(ll(l), { interactive: false, ...o }).addTo(routeLayer);
  const core = (l, o) => line(l, { color: l.kind === 'piste' ? COL[l.diff] : '#2c3c4c', weight: 5, dashArray: l.kind === 'piste' ? null : l.kind === 'lift' ? '10 6' : '1 8', ...o });
  for (const l of legs) line(l, { color: '#ffc400', weight: on ? 8 : 12, opacity: on ? 0.4 : 0.95 });
  for (const l of legs) if (l !== on) core(l, on ? { weight: 4, opacity: 0.4 } : {});
  if (on) {
    line(on, { color: '#13304a', weight: 20 }); line(on, { color: '#ffc400', weight: 15 }); core(on, { weight: 7 });
    const p = ll(on), dot = (at, fill) => L.circleMarker(at, { radius: 7, color: '#13304a', weight: 3, fillColor: fill, fillOpacity: 1, interactive: false }).addTo(routeLayer);
    dot(p[0], '#fff'); dot(p.at(-1), '#13304a').bindTooltip(esc(title(on)), { permanent: true, direction: 'auto', offset: [12, 0], className: 'leg-tip' });
  }
  document.body.classList.toggle('leg-on', !!on);
  document.querySelectorAll('[data-leg]').forEach((e) => (+e.dataset.leg === S.leg ? e.setAttribute('aria-current', 'true') : e.removeAttribute('aria-current')));
}
function pickLeg(j, el) {
  S.leg = S.leg === j ? null : j; drawRoute(); if (S.leg === null) return fitRoute(true);
  map.fitBounds(L.latLngBounds(ll(S.routes[S.sel].legs[j])).pad(0.3), { maxZoom: 16 }); el.scrollIntoView({ block: 'nearest' });
}
$('routes').onclick = (e) => {
  const h = e.target.closest('.rh'), l = e.target.closest('[data-leg]');
  if (h) { S.sel = +h.dataset.i; renderRoutes(true); document.querySelector(`.rh[data-i="${S.sel}"]`)?.focus({ preventScroll: true }); }
  else if (l) pickLeg(+l.dataset.leg, l);
};
const prefs = store('prefs'); for (const k of ['level', 'maxDiff', 'wait']) { if (prefs?.[k]) $(k).value = prefs[k]; $(k).onchange = () => { store('prefs', { level: $('level').value, maxDiff: $('maxDiff').value, wait: $('wait').value }); route(); }; }
$('ahead').onchange = () => route(); $('dep').onchange = () => route(); $('now').onclick = () => { $('dep').value = ''; route(); };
$('form').onsubmit = (e) => e.preventDefault();

// ---------- 状态 ----------
// 有 Node 服务时用 api/status；GitHub Pages 上改读定时任务生成的 status.json
let feedUrl = location.hostname.endsWith('.github.io') ? 'status.json' : 'api/status';
// Dolomiti Superski：浏览器直接读取 South Tyrol Open Data Hub（CC0），按官方编号对应
async function loadDss() {
  const r = await fetch('https://tourism.api.opendatahub.com/v1/ODHActivityPoi?pagenumber=1&pagesize=3000&source=dss&active=true&fields=Id,IsOpen', { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(r.status);
  const items = (await r.json()).Items.map((i) => ({ id: i.Id, kind: { lift: 'lift', slope: 'piste' }[i.Id.split(':')[3]], status: i.IsOpen ? 'open' : 'closed' })).filter((i) => i.kind);
  return { items, fetchedAt: new Date().toISOString() };
}
const day = () => new Date().toLocaleDateString('sv', { timeZone: 'Europe/Rome' });
function matchDss(items) {
  const st = new Map(items.map((i) => [i.id, i.status])), status = {}, hours = {}, d = day();
  for (const w of g.ways) {
    const v = new Set((w.oid ?? []).map((o) => st.get(o))); if (v.size === 1 && [...v][0]) status[w.id] = [...v][0];
    const h = (w.hours ?? []).filter(([a, b]) => a <= d && d <= b).map((x) => x.slice(2)).sort(); if (h.length) hours[w.id] = h;
  }
  return { status, hours };
}
async function loadFeed() {
  if (R.feed === 'dss') return loadDss();
  let r = await fetch(`${feedUrl}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
  if (r.status === 404 && feedUrl === 'api/status') { feedUrl = 'status.json'; r = await fetch(`${feedUrl}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' }); }
  if (!r.ok) throw new Error(r.status);
  const f = await r.json(), age = Date.now() - Date.parse(f.fetchedAt);
  // 静态部署的状态会有延迟：超过 15 分钟提示，超过 90 分钟弃用
  if (feedUrl === 'status.json') { if (!(age < 90 * 6e4)) return { error: 'old', items: [], past: f }; f.stale = age > 15 * 6e4; }
  return f;
}
async function refresh() {
  let feed; try { feed = await loadFeed(); } catch { feed = { error: 'offline', items: [] }; }
  // 断网时沿用上次数据，但超过 30 分钟就不再当作实时状态使用
  if (!feed.items?.length && S.feed?.items?.length && Date.now() - Date.parse(S.feed.fetchedAt) < 18e5) feed = { ...S.feed, stale: true };
  const before = JSON.stringify(S.live); S.feed = feed;
  const m = R.feed === 'dss' ? matchDss(feed.items ?? []) : matchStatus(g.ways, feed.items ?? []); S.live = m.status; S.notes = m.notes ?? {};
  // 状态过期或断网时不再采信，但运行时间表逐日变化很小，继续用于预判末班
  const past = feed.past ?? store('last-' + R.id), had = Object.keys(S.hours).length;
  if (feed.items?.length) { S.hours = m.hours; S.down = m.down ?? {}; S.asOf = null; if (R.feed !== 'dss') store('last-' + R.id, { items: feed.items.filter((i) => i.hours?.length), fetchedAt: feed.fetchedAt }); }
  else if (R.feed === 'dss') S.hours = m.hours;
  else if (past?.items) { ({ hours: S.hours, down: S.down } = matchStatus(g.ways, past.items)); S.asOf = new Date(past.fetchedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', timeZone: 'Europe/Paris' }); }
  const lv = $('live'), ok = feed.items?.length > 0; lv.className = 'live ' + (ok && !feed.stale ? 'ok' : 'bad');
  if (ok) { const n = (k) => { const x = feed.items.filter((i) => i.kind === k && !i.extra); return `${x.filter((i) => i.status === 'open').length}/${x.length}`; }; lv.textContent = `缆车开放 ${n('lift')}，雪道开放 ${n('piste')}（${new Date(feed.fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })}${feed.stale ? '，可能已过时' : R.sync || ' 更新'}）`; } else lv.textContent = '暂无实时开放状态，点此重试';
  S.usual = R.feed === 'dss' ? null : usual();
  paint(); renderList(); if ((JSON.stringify(S.live) !== before || !had && Object.keys(S.hours).length) && S.from && S.to) route();
}
$('live').onclick = refresh; setInterval(() => { if (!document.hidden) refresh(); }, R.every * 1000); document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
function renderList() {
  const q = norm($('q').value), kind = $('kind').value, st = $('st').value;
  const rows = [...byName.values()].filter(({ w, ids }) => w.kind === kind && (!q || norm(title(w)).includes(q)) && (!$('area')?.value || String(w.area) === $('area').value) && (!st || (statusOf(g.ways[ids[0]].id) ?? 'unknown') === st)).sort((a, b) => a.w.name.localeCompare(b.w.name, 'fr'));
  $('listinfo').textContent = `${rows.length} 条。可手动更改状态，仅在本机当天有效，并立即用于规划。`;
  $('list').innerHTML = rows.map(({ w, ids }) => { const id = g.ways[ids[0]].id, live = { open: '开放', closed: '关闭' }[S.live[id]] ?? '未知', len = ids.reduce((s, i) => s + g.ways[i].len, 0), h = S.hours[id], v = S.manual[id] ?? '';
    return `<li><span class="dot ${w.kind === 'piste' ? w.diff : 'lift'}"></span><button class="t" data-id="${esc(id)}">${esc(title(w))}<small>${g.areas ? esc(areaName(w.area)) + '，' : ''}${w.kind === 'lift' ? TYPE[w.type] ?? '拖牵' : DIFF_LABEL[w.diff]}，${km(len)}${w.kind === 'lift' ? hrs(h) : ''}</small></button><select data-ids="${ids.join()}" class="${statusOf(id) ?? ''}" aria-label="${esc(w.name)} 状态"><option value="">官方：${live}</option><option value="open"${v === 'open' ? ' selected' : ''}>手动：开放</option><option value="closed"${v === 'closed' ? ' selected' : ''}>手动：关闭</option></select></li>`; }).join('');
}
$('list').onchange = (e) => { for (const i of e.target.dataset.ids.split(',')) { const id = g.ways[i].id; if (e.target.value) S.manual[id] = e.target.value; else delete S.manual[id]; } store(MK, { day: today, v: S.manual }); paint(); renderList(); route(); };
$('routes').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-leg]')) { e.preventDefault(); pickLeg(+e.target.dataset.leg, e.target); } });
$('list').onclick = (e) => { const b = e.target.closest('.t'); if (b) { const l = lines[b.dataset.id]; map.fitBounds(l.getBounds().pad(0.4), { maxZoom: 15 }); l.openPopup(); } };
if (g.areas) $('area').insertAdjacentHTML('beforeend', Object.entries(g.areas).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join(''));
for (const k of ['q', 'kind', 'st', 'area']) if ($(k)) $(k).oninput = renderList;
for (const t of ['nav', 'list']) $('tab-' + t).onclick = () => { for (const x of ['nav', 'list']) { $('view-' + x).hidden = x !== t; $('tab-' + x).setAttribute('aria-selected', x === t); } };
$('gen').textContent = ` 地图数据日期 ${g.generated.slice(0, 10)}。`;
route(); paint(); renderList(); refresh();
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js');
