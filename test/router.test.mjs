import test from 'node:test';
import assert from 'node:assert/strict';
import { prepare, plan, connect, nearest, steepest } from '../public/router.js';
import { matchStatus, norm } from '../public/match.js';

// 人造小雪场：0 山脚 →(缆车A)→ 1 山顶 →(红 R / 蓝 B)→ 2 对面村；另有绕行缆车 C 0→3 →蓝 D→ 2
const g = prepare({
  nodes: [[45.5, 6.6, 1500], [45.5, 6.62, 2000], [45.5, 6.64, 1600], [45.51, 6.62, 1900]],
  ways: [
    { id: 'A', kind: 'lift', name: 'A', type: 'chair_lift', detachable: true }, { id: 'R', kind: 'piste', name: 'R', diff: 'intermediate' },
    { id: 'B', kind: 'piste', name: 'B', diff: 'easy' }, { id: 'C', kind: 'lift', name: 'C', type: 'chair_lift' }, { id: 'D', kind: 'piste', name: 'D', diff: 'easy' },
  ],
  edges: [[0, 1, 0, 1600], [1, 2, 1, 1600], [1, 2, 2, 2600], [0, 3, 3, 1900], [3, 2, 4, 2500]],
});
const opt = { level: 'intermediate', wait: 4, maxDiff: 3 };
const names = (r) => r.legs.map((l) => l.name).join('>');

test('给出多条不同路线，最快在前', () => {
  const { routes } = plan(g, 0, 2, opt);
  assert.equal(names(routes[0]), 'A>R');
  assert.ok(routes[0].labels.includes('最快'));
  assert.ok(routes.length >= 2);
  assert.equal(new Set(routes.map(names)).size, routes.length);
});
test('耗时 = 排队 + 乘坐 + 滑行', () => {
  const r = plan(g, 0, 2, opt).routes[0];
  assert.ok(Math.abs(r.seconds - (240 + 1600 / 5 + 1600 / (14 / 3.6))) < 1);
  assert.equal(r.lifts, 1); assert.equal(r.pisteLen, 1600); assert.equal(r.down, 400);
  assert.equal(r.legs[1].avg, 0.25);
});
test('关闭的缆车被绕开', () => {
  for (const r of plan(g, 0, 2, opt, { A: 'closed' }).routes) assert.equal(names(r), 'C>D');
});
test('难度上限生效', () => {
  for (const r of plan(g, 0, 2, { ...opt, maxDiff: 1 }).routes) assert.ok(!names(r).includes('R'));
});
test('因关闭而不可达时指出是哪条', () => {
  const x = plan(g, 0, 2, opt, { A: 'closed', C: 'closed' });
  assert.equal(x.reason, 'closed'); assert.equal(x.blockers[0].id, 'A');
});
test('单行：不能逆行雪道或下行乘坐椅式缆车', () => assert.equal(plan(g, 2, 0, opt).reason, 'disconnected'));
test('就近吸附', () => assert.equal(nearest(g, [45.5001, 6.6201]).node, 1));
test('最陡坡度窗口', () => assert.ok(Math.abs(steepest([[45.5, 6.6, 1100], [45.501, 6.6, 1070], [45.502, 6.6, 1010]]) - 0.54) < 0.01));
test('名称匹配：重音/类型词/颜色/矛盾状态', () => {
  assert.equal(norm('Télésiège de la Bergerie'), norm('Bergerie'));
  const ways = [{ id: '1', kind: 'piste', name: 'Émile Allais', diff: 'intermediate' }, { id: '2', kind: 'lift', name: 'Arpette' }, { id: '3', kind: 'lift', name: 'X' }];
  const m = matchStatus(ways, [{ kind: 'piste', name: 'EMILE ALLAIS', status: 'closed' }, { kind: 'lift', name: 'TSD Arpette', status: 'open' },
    { kind: 'lift', name: 'X', status: 'open' }, { kind: 'lift', name: 'X', status: 'closed' }, { kind: 'lift', name: 'Autre', status: 'open' }]);
  assert.deepEqual(m.status, { 1: 'closed', 2: 'open' });
  assert.equal(m.unmatched.length, 1);
});
const H = 3600, at = (m) => ({ ...opt, depart: 15 * H, hours: (w) => m[w.id] });
test('过末班的缆车不会被安排，并给出最晚出发时间', () => {
  const x = plan(g, 0, 2, at({ A: [[9 * H, 15 * H + 60]] })); // 排队 4 分钟后已过 15:01
  assert.ok(x.routes.length); for (const r of x.routes) assert.equal(names(r), 'C>D');
  const y = plan(g, 0, 2, at({ A: [[9 * H, 14.5 * H]], C: [[9 * H, 14 * H]] }));
  assert.equal(y.reason, 'late'); assert.equal(y.missed.leg.name, 'A'); assert.equal(y.latest, 14.5 * H - 240);
});
test('转接缆车按到站时刻而不是出发时刻判断', () => {
  const h = prepare({ nodes: [[45.5, 6.6, 1500], [45.5, 6.62, 2000], [45.5, 6.64, 1600], [45.5, 6.66, 2100]], ways: [{ id: 'A', kind: 'lift', name: 'A', type: 'gondola' }, { id: 'P', kind: 'piste', name: 'P', diff: 'easy' }, { id: 'B', kind: 'lift', name: 'B', type: 'gondola' }], edges: [[0, 1, 0, 1600], [1, 2, 1, 3000], [2, 3, 2, 1600]] });
  // 15:00 出发时 B 仍开着（末班 15:15），但约 15:23 才能坐上
  const o = at({ A: [[9 * H, 17 * H]], B: [[9 * H, 15.25 * H]] }), x = plan(h, 0, 3, o);
  assert.equal(x.reason, 'late'); assert.equal(x.missed.leg.name, 'B');
  const ok = plan(h, 0, 3, { ...o, depart: x.latest }); assert.equal(ok.routes.length, 1); assert.ok(ok.routes[0].spare >= 0 && ok.routes[0].spare < 60);
  assert.equal(plan(h, 0, 3, { ...o, depart: x.latest + 60 }).reason, 'late');
});
test('未开门时等到开门；余量不足时另给更稳妥的路线', () => {
  const r = plan(g, 0, 2, { ...at({ A: [[16 * H, 17 * H]], C: [[16 * H, 17 * H]] }) }).routes[0];
  assert.equal(r.legs[0].hold, H); assert.ok(r.seconds > H);
  const s = plan(g, 0, 2, at({ A: [[9 * H, 15 * H + 600]], C: [[9 * H, 17 * H]] })).routes;
  assert.ok(s.find((x) => names(x) === 'A>R').spare < 1800); assert.equal(names(s.find((x) => x.labels.includes('更稳妥'))), 'C>D');
});
test('Haut/Bas 分段与同名厢缆/拖牵', () => {
  const ways = [{ id: '1', kind: 'piste', name: 'Levasset', diff: 'easy' }, { id: '2', kind: 'piste', name: 'Rossa Bas', diff: 'easy' }, { id: '3', kind: 'lift', name: 'Montalbert', type: 'gondola' }, { id: '4', kind: 'lift', name: 'Montalbert', type: 'drag_lift' }];
  const m = matchStatus(ways, [{ kind: 'piste', name: 'LEVASSET HAUT', status: 'open' }, { kind: 'piste', name: 'LEVASSET BAS', status: 'closed' }, { kind: 'piste', name: 'ROSSA', status: 'open' },
    { kind: 'lift', name: 'MONTALBERT', surface: false, status: 'open' }, { kind: 'lift', name: 'MONTALBERT', surface: true, status: 'closed' }]);
  assert.deepEqual(m.status, { 2: 'open', 3: 'open', 4: 'closed' });
});
test('起点在孤立练习坡旁：步行到附近缆车站', () => {
  const h = prepare({ nodes: [[45.5, 6.6, 1500], [45.5, 6.62, 2000], [45.503, 6.6, 1510], [45.5031, 6.6, 1505]], ways: [{ id: 'L', kind: 'lift', name: 'L', type: 'gondola' }, { id: 'P', kind: 'piste', name: 'P', diff: 'novice' }, { id: 'link', kind: 'link' }], edges: [[0, 1, 0, 1600], [2, 3, 1, 12]] });
  const [cg, a, b] = connect(h, { node: 2, at: [45.503, 6.6] }, { node: 1 });
  const r = plan(cg, a, b, opt).routes[0];
  assert.deepEqual(r.legs.map((l) => l.kind), ['link', 'lift']); assert.ok(Math.abs(r.walkLen - 334) < 3);
});
