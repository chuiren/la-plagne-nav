// 纯函数路线引擎：浏览器与 Node 测试共用。
import { norm } from './match.js';
export const DIFF = { novice: 0, easy: 1, intermediate: 2, advanced: 3 };
export const DIFF_LABEL = { novice: '绿道', easy: '蓝道', intermediate: '红道', advanced: '黑道' };
// 含途中短暂停留的平均速度 (km/h)，按 绿/蓝/红/黑
const SPEED = {
  beginner: [10, 9, 6, 4],
  intermediate: [18, 18, 14, 8],
  expert: [26, 28, 25, 16],
};
const LIFT_MS = { gondola: 5.5, cable_car: 8, mixed_lift: 5, chair_lift: 2.5, funicular: 8, skibus: 7, train: 11, magic_carpet: 0.7, 'rope_tow': 1.5 };
const R = 6371008.8, rad = Math.PI / 180;

export function dist(a, b) {
  const x = (b[1] - a[1]) * rad * Math.cos(((a[0] + b[0]) / 2) * rad), y = (b[0] - a[0]) * rad;
  return Math.hypot(x, y) * R;
}

export function liftSeconds(way, len) {
  // way.dur 是整条缆车的分钟数；中间站按长度比例折算
  if (way.dur && way.len) return way.dur * 60 * (len / way.len);
  const v = way.type === 'chair_lift' && way.detachable ? 5 : LIFT_MS[way.type] ?? 3;
  return len / v;
}

// 巴士和火车按班次运行，至少按 15 分钟候车估算
export const waitSeconds = (way, opt) => 60 * (way.type === 'skibus' || way.type === 'train' ? Math.max(15, opt.wait) : opt.wait);

export function edgeSeconds(way, len, drop, opt, grade = len ? drop / len : 0) {
  if (way.kind === 'lift') return liftSeconds(way, len);
  if (way.kind === 'link') return len / (3 / 3.6) + 20;
  let v = SPEED[opt.level][DIFF[way.diff] ?? 1];
  if (grade < 0.01) v = Math.min(v, 5);       // 平路/微上坡：撑杖滑行
  else if (grade < 0.04) v = Math.min(v, 11);
  if (grade < -0.03) v = 2.5;
  return len / (v / 3.6);
}

// 每段的坡度取前后各 75 m 的平均，避免高程网格噪声把缓坡误判成平路
function grades(data) {
  const res = new Array(data.edges.length), E = data.edges, z = (n) => data.nodes[n][2];
  for (let i = 0; i < E.length;) {
    let j = i; while (j + 1 < E.length && E[j + 1][2] === E[i][2] && E[j + 1][0] === E[j][1]) j++;
    for (let k = i; k <= j; k++) {
      let p = k, q = k, L = E[k][3], back = 0, fwd = 0;
      while (p > i && back < 75) { p--; back += E[p][3]; } while (q < j && fwd < 75) { q++; fwd += E[q][3]; }
      L += back + fwd; res[k] = L ? (z(E[p][0]) - z(E[q][1])) / L : 0;
    }
    i = j + 1;
  }
  return res;
}
// 主网络 = 能去也能回的成片区域（强连通分量，至少 60 个节点；互不相连的雪区各成一片）。落点吸附优先选它，避免停在死胡同里
function mainNet(edges, ways, n) {
  const f = Array.from({ length: n }, () => []), r = Array.from({ length: n }, () => []);
  for (const [a, b, w] of edges) { f[a].push(b); r[b].push(a); if (ways[w].both) { f[b].push(a); r[a].push(b); } }
  const seen = new Uint8Array(n), order = [], main = new Uint8Array(n), comp = new Int32Array(n), size = [], done = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue; seen[s] = 1; const st = [[s, 0]];
    while (st.length) { const t = st.at(-1); if (t[1] < f[t[0]].length) { const v = f[t[0]][t[1]++]; if (!seen[v]) { seen[v] = 1; st.push([v, 0]); } } else { order.push(t[0]); st.pop(); } }
  }
  for (const s of order.reverse()) {
    if (done[s]) continue; done[s] = 1; const c = [s];
    for (let i = 0; i < c.length; i++) for (const v of r[c[i]]) if (!done[v]) { done[v] = 1; c.push(v); }
    for (const v of c) { comp[v] = size.length; if (c.length >= 60) main[v] = 1; }
    size.push(c.length);
  }
  return { main, comp, size };
}

export function prepare(data) {
  const out = data.nodes.map(() => []), gr = grades(data);
  data.edges.forEach(([a, b, w, len], i) => {
    const way = data.ways[w];
    const e = { a, b, w, len, grade: gr[i], drop: data.nodes[a][2] - data.nodes[b][2] };
    out[a].push(e);
    if (way.both) out[b].push({ a: b, b: a, w, len, grade: -gr[i], drop: -e.drop });
  });
  return { ...data, out, ...mainNet(data.edges, data.ways, data.nodes.length) };
}

export function nearest(g, p) {
  let best = -1, score = Infinity;
  for (let i = 0; i < g.nodes.length; i++) {
    const x = dist(g.nodes[i], p) + (g.main?.[i] ? 0 : 120);
    if (x < score) { score = x; best = i; }
  }
  return { node: best, dist: dist(g.nodes[best], p) };
}

// 把起终点接入网络。人在雪道上时只接最近的点；在村镇、雪道外或孤立的小练习坡时，
// 还可步行到附近各片雪道的最近点和缆车站（限制高差，避免翻越山坡）
function access(g, p, isStart) {
  const link = g.ways.findIndex((w) => w.kind === 'link'), at = p.at ?? g.nodes[p.node], near = p.at ? nearest(g, at) : { node: p.node, dist: 0 };
  const z = g.nodes[near.node][2], pick = new Map([[near.node, near.dist]]);
  if (link >= 0 && (p.place || near.dist > 60 || g.size[g.comp[near.node]] < 150)) {
    const best = new Map(), lift = new Uint8Array(g.nodes.length);
    if (isStart) g.out.forEach((es, i) => { if (es.some((e) => g.ways[e.w].kind === 'lift' && e.drop < 0)) lift[i] = 1; });
    else if (p.place) for (const es of g.out) for (const e of es) if (g.ways[e.w].kind === 'lift') lift[e.b] = 1; // 下缆车后步行到镇里
    g.nodes.forEach((n, i) => {
      if (Math.abs(n[0] - at[0]) > 0.013 || Math.abs(n[2] - z) > 80) return;
      const d = dist(n, at); if (d > 1300) return;
      if (lift[i] && d < 700) pick.set(i, d);
      const c = g.comp[i]; if (g.main[i] && d < (best.get(c)?.[1] ?? Infinity)) best.set(c, [i, d]);
    });
    for (const [i, d] of best.values()) pick.set(i, d);
  }
  return { at: [at[0], at[1], z], link, list: [...pick] };
}
/** p: {node, at?: [lat, lon], place?: 是否村镇} → 可直接传给 plan 的图与起终点编号 */
export function connect(g, from, to) {
  const A = access(g, from, true), B = access(g, to, false), n = g.nodes.length;
  if (A.link < 0) return [g, from.node, to.node];
  const out = g.out.slice(), nodes = [...g.nodes, A.at, B.at], edge = (a, b, len) => ({ a, b, w: A.link, len: Math.max(1, len), grade: 0, drop: 0 });
  out.push(A.list.map(([i, d]) => edge(n, i, d)), []);
  for (const [i, d] of B.list) out[i] = [...out[i], edge(i, n + 1, d)];
  return [{ ...g, nodes, out }, n, n + 1];
}

/** 到站后能否坐上缆车。ranges: [[开门秒, 末班秒]…]（当天零点起算），margin: 要求预留的秒数。坐不上返回 null */
export function boarding(ranges, arrive, wait, margin = 0) {
  if (!ranges?.length) return { at: arrive + wait, hold: 0 };
  for (const [o, c] of ranges) {
    const at = Math.max(arrive, o) + wait;
    if (at <= c - margin) return { at, hold: Math.max(0, o - arrive), close: c, last: ranges.at(-1)[1] };
  }
  return null;
}
// 按给定出发时刻走一遍，返回第一趟赶不上的缆车或第一条已关闭的雪道
function firstMissed(legs, depart) {
  let t = depart;
  for (const l of legs) {
    const b = boarding(l.ranges, t, l.queue); if (!b) return { leg: l, at: t + l.queue }; t = b.at + l.ride;
  }
  return null;
}
// 全程都能赶上末班的最晚出发时刻（精确到分钟）；没有任何运行时间信息时返回 undefined，全天都赶不上时返回 null
export function latestDeparture(legs) {
  if (!legs.some((l) => l.ranges?.length)) return undefined;
  let lo = -1, hi = 1 + Math.ceil(Math.max(...legs.flatMap((l) => (l.ranges ?? []).map((x) => x[1]))) / 60); while (hi - lo > 1) { const m = (lo + hi) >> 1; if (firstMissed(legs, m * 60)) hi = m; else lo = m; }
  return lo < 0 ? null : lo * 60;
}

const PROFILES = {
  fastest: { label: '最快', f: (w, s) => s },
  easiest: { label: '最轻松', f: (w, s) => (w.kind === 'piste' ? s * [0.9, 1, 3.5, 10][DIFF[w.diff] ?? 1] : s) },
  fewest: { label: '少坐缆车', f: (w, s) => (w.kind === 'lift' ? s + 900 : s) },
  skiing: { label: '多滑雪', f: (w, s) => (w.kind === 'piste' ? s * 0.35 : w.kind === 'lift' ? s * 1.4 : s * 1.5) },
};

function dijkstra(g, from, goals, opt, blocked, weight, penal) {
  const n = g.nodes.length, D = new Float64Array(n).fill(Infinity), T = new Float64Array(n), prev = new Array(n), done = new Uint8Array(n);
  const heap = [];
  const push = (k, v) => {
    let i = heap.push([k, v]) - 1;
    while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        let c = 2 * i + 1; if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
        if (heap[i][0] <= heap[c][0]) break;
        [heap[c], heap[i]] = [heap[i], heap[c]]; i = c;
      }
    }
    return top;
  };
  D[from] = 0; push(0, from);
  while (heap.length) {
    const [, u] = pop();
    if (done[u]) continue; done[u] = 1;
    if (goals.has(u)) {
      const path = []; for (let v = u; v !== from; v = prev[v].a) path.push(prev[v]);
      return path.reverse();
    }
    for (const e of g.out[u]) {
      if (done[e.b] || blocked(e.w)) continue;
      const way = g.ways[e.w];
      let s = edgeSeconds(way, e.len, e.drop, opt, e.grade);
      if (way.kind === 'lift') {
        const q = waitSeconds(way, opt), b = opt.hours ? boarding(opt.hours(way, e.drop), opt.depart + T[u], q, opt.margin) : { hold: 0 };
        if (!b) continue; // 轮到上车时已过末班
        s += q + b.hold;
      } else if (opt.hours && way.kind === 'piste' && !(prev[u] && sameRun(g.ways[prev[u].w], way))) { // 雪道按进入时刻判断，已在道上的可以滑完
        const b = boarding(opt.hours(way, e.drop), opt.depart + T[u], 0, opt.margin);
        if (!b) continue;
        s += b.hold;
      }
      let c = weight(way, s); if (penal?.has(e.w)) c *= 2.2;
      if (D[u] + c < D[e.b]) { D[e.b] = D[u] + c; T[e.b] = T[u] + s; prev[e.b] = e; push(D[e.b], e.b); }
    }
  }
  return null;
}

// 以约 100 m 的滑动窗口取最陡坡度，避免 30 m 高程网格的噪声
export function steepest(pts, win = 100) {
  let max = 0, j = 0; const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  for (let i = 1; i < pts.length; i++) {
    while (j + 1 < i && cum[i] - cum[j + 1] >= win) j++;
    if (cum[i] - cum[j] >= win) max = Math.max(max, (pts[j][2] - pts[i][2]) / (cum[i] - cum[j]));
  }
  const L = cum.at(-1); if (L && L < win) max = Math.max(0, (pts[0][2] - pts.at(-1)[2]) / L);
  return max;
}

const sameRun = (a, b) => a.kind === b.kind && a.kind !== 'lift' && (a === b || a.kind === 'link' || ((a.name ? !!b.name && norm(a.name) === norm(b.name) : !b.name) && a.diff === b.diff));

function build(g, path, opt) {
  const groups = [];
  for (const e of path) {
    const w = g.ways[e.w], last = groups.at(-1), lw = last && g.ways[last.w];
    if (lw && sameRun(w, lw)) last.edges.push(e); else groups.push({ w: e.w, edges: [e] });
  }
  // 把不足 120 m 的无名小段并入相邻雪道，让指引可读；更难的小段不并，以免掩盖难度
  const glen = (x) => x.edges.reduce((s, e) => s + e.len, 0);
  for (let i = 0; i < groups.length; i++) {
    const w = g.ways[groups[i].w]; if (w.kind === 'lift' || w.name || glen(groups[i]) > (w.kind === 'link' ? 40 : 120)) continue;
    const ok = (x) => x && g.ways[x.w].kind === 'piste' && (w.kind === 'link' || DIFF[w.diff] <= DIFF[g.ways[x.w].diff]);
    const p = groups[i - 1], n = groups[i + 1];
    if (ok(p)) p.edges.push(...groups[i].edges); else if (ok(n)) n.edges.unshift(...groups[i].edges); else continue;
    groups.splice(i, 1); i = Math.max(-1, i - 2);
  }
  for (let i = 1; i < groups.length; i++) if (sameRun(g.ways[groups[i].w], g.ways[groups[i - 1].w])) { groups[i - 1].edges.push(...groups[i].edges); groups.splice(i--, 1); }
  const legs = groups.map(({ w, edges }) => {
    const way = g.ways[w], pts = [g.nodes[edges[0].a], ...edges.map((e) => g.nodes[e.b])];
    const len = edges.reduce((s, e) => s + e.len, 0), drop = pts[0][2] - pts.at(-1)[2];
    const ride = edges.reduce((s, e) => s + edgeSeconds(g.ways[e.w], e.len, e.drop, opt, e.grade), 0);
    const queue = way.kind === 'lift' ? waitSeconds(way, opt) : 0;
    return {
      kind: way.kind, wayIds: [...new Set(edges.map((e) => e.w).filter((x) => sameRun(g.ways[x], way) || x === w))], name: way.name, ref: way.ref, diff: way.diff, type: way.type,
      len, drop, avg: len ? drop / len : 0, max: way.kind === 'piste' ? steepest(pts) : 0, queue, ride, ranges: way.kind !== 'link' && opt.hours ? opt.hours(way, edges[0].drop) : null, pts,
    };
  }).filter((l) => l.len > 5);
  const sum = (k, f) => legs.filter((l) => l.kind === k).reduce((s, l) => s + f(l), 0);
  let t = 0;
  for (const l of legs) {
    l.startsAt = t; l.hold = 0;
    if (l.ranges?.length) { const b = boarding(l.ranges, opt.depart + t, l.queue); if (b) { l.hold = b.hold; l.board = b.at; l.close = b.close; l.slack = b.last - b.at; } }
    l.seconds = l.hold + l.queue + l.ride; t += l.seconds;
  }
  const latest = opt.hours ? latestDeparture(legs) : undefined;
  const byDiff = {};
  for (const l of legs) if (l.kind === 'piste') byDiff[l.diff] = (byDiff[l.diff] ?? 0) + l.len;
  return {
    legs, seconds: t, pisteLen: sum('piste', (l) => l.len), liftLen: sum('lift', (l) => l.len), walkLen: sum('link', (l) => l.len),
    lifts: legs.filter((l) => l.kind === 'lift').length, down: sum('piste', (l) => Math.max(0, l.drop)),
    max: Math.max(0, ...legs.map((l) => l.max)), byDiff, latest, spare: latest == null ? undefined : Math.min(...legs.map((l) => l.slack ?? Infinity)),
    noHours: opt.hours ? legs.filter((l) => l.kind === 'lift' && !l.ranges?.length).length : 0,
  };
}

/** opt: {level, wait(分钟), maxDiff(0-3), depart?(当天秒数), hours?(way, 本段落差) => [[开门秒, 末班秒]…]}; status: wayId -> 'open'|'closed'|undefined */
export function plan(g, from, to, opt, status = {}) {
  const goals = new Set([].concat(to));
  if (goals.has(from)) return { routes: [], reason: 'same' };
  const tooHard = (w) => g.ways[w].kind === 'piste' && (DIFF[g.ways[w].diff] ?? 1) > opt.maxDiff;
  const closed = (w) => status[g.ways[w].id] === 'closed';
  const blocked = (w) => closed(w) || tooHard(w);
  const found = [];
  const add = (key, label, path) => {
    if (!path) return;
    const r = build(g, path, opt);
    const sig = r.legs.filter((l) => l.kind !== 'link').map((l) => l.kind + (l.name ?? l.wayIds[0])).join('|');
    // 八成五以上重合、且缆车趟数与最高难度相同的，视为同一条路线
    const mine = new Set(path), hard = (x) => Math.max(0, ...Object.keys(x.byDiff).map((d) => DIFF[d]));
    const share = (x) => x.path.reduce((s, e) => s + (mine.has(e) ? e.len : 0), 0) / Math.max(x.path.reduce((s, e) => s + e.len, 0), path.reduce((s, e) => s + e.len, 0));
    const dup = found.find((x) => x.sig === sig || (key !== 'safe' && share(x) > 0.85 && x.lifts === r.lifts && hard(x) === hard(r)));
    if (dup) { if (label !== '备选') dup.labels.push(label); return; }
    found.push({ ...r, sig, labels: [label], path });
  };
  for (const [k, p] of Object.entries(PROFILES)) add(k, p.label, dijkstra(g, from, goals, opt, blocked, p.f));
  if (!found.length) {
    const anyTime = opt.hours && dijkstra(g, from, goals, { ...opt, hours: null }, blocked, PROFILES.fastest.f);
    if (anyTime) { const { legs } = build(g, anyTime, opt); return { routes: [], reason: 'late', missed: firstMissed(legs, opt.depart), latest: latestDeparture(legs) }; }
    opt = { ...opt, hours: null };
    const p = dijkstra(g, from, goals, opt, tooHard, PROFILES.fastest.f);
    if (p) return { routes: [], reason: 'closed', blockers: [...new Set(p.map((e) => e.w).filter(closed))].map((w) => g.ways[w]) };
    if (dijkstra(g, from, goals, opt, closed, PROFILES.fastest.f)) return { routes: [], reason: 'difficulty' };
    return { routes: [], reason: 'disconnected' };
  }
  // 余量不足半小时就再找一条每趟缆车都留足半小时的路线
  if (opt.hours && Math.min(...found.map((r) => r.spare ?? Infinity)) < 1800) add('safe', '更稳妥', dijkstra(g, from, goals, { ...opt, margin: 1800 }, blocked, PROFILES.fastest.f));
  const isLink = (w) => g.ways[w].kind === 'link', used = new Set(found[0].path.map((e) => e.w).filter((w) => !isLink(w)));
  for (let i = 0; i < 3 && found.length < 4; i++) {
    const p = dijkstra(g, from, goals, opt, blocked, PROFILES.fastest.f, used);
    add('alt', '备选', p); p?.forEach((e) => { if (!isLink(e.w)) used.add(e.w); });
  }
  const best = Math.min(...found.map((r) => r.seconds));
  const routes = found.filter((r) => r.seconds <= best * 2.5 + 900 || r.labels.includes('更稳妥')).sort((a, b) => a.seconds - b.seconds).slice(0, 6);
  routes.forEach((r) => { delete r.path; });
  return { routes };
}
