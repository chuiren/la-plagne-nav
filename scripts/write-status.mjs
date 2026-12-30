// 静态部署用：抓取一次官方状态写入 status.json（GitHub Actions 定时运行）
import fs from 'node:fs';
import { fetchStatus, SOURCE } from '../lib/status.mjs';
const r = await fetchStatus();
if (!r.items.some((i) => i.kind === 'lift') || !r.items.some((i) => i.kind === 'piste')) throw new Error('官方数据不完整，不发布');
fs.writeFileSync(process.argv[2] ?? 'public/status.json', JSON.stringify({ source: SOURCE, ...r, fetchedAt: new Date().toISOString() }));
console.log(`${r.items.length} 条，官方更新于 ${r.updatedAt}`);
