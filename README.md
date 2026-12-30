# 滑雪导航：La Plagne 与 Dolomiti Superski

- La Plagne：<https://chuiren.github.io/la-plagne-nav/>
- Dolomiti Superski：<https://chuiren.github.io/la-plagne-nav/dolomiti/>

输入起点（搜索、GPS 或地图选点）和目的地，自动规划雪道与缆车，给出多条路线，并标出每段的难度、长度、平均/最陡坡度和预计耗时。

## 运行

需要 Node 20 或更高版本，无需安装依赖。

    npm start          # http://localhost:8080
    npm test

### 部署到 GitHub Pages

`.github/workflows/pages.yml` 会在推送到 `main` 时发布网站，并在雪季白天约每 5 分钟抓取一次官方状态。需要在仓库 Settings → Pages 中把 Source 设为 GitHub Actions。

- 建议用公开仓库：免费账户的私有仓库不能使用 Pages，定时任务也会很快用完免费额度。
- GitHub 的定时任务可能延后。页面显示抓取时间，超过 15 分钟提示可能已过时，超过 90 分钟不再使用。
- 公开仓库 60 天没有提交时，GitHub 会停用定时任务，需到 Actions 页面重新启用。

### 其他主机

手机上使用 GPS 需要 HTTPS，请把它部署到任意能运行 Node 的主机并启用 HTTPS。若服务器通过 `HTTPS_PROXY` 上网，启动时设 `NODE_USE_ENV_PROXY=1`（Node 22.21+ / 24+）。

## 数据

| 内容 | 来源 |
|---|---|
| 开放状态、缆车运行时间、官方难度 | `ouvertures.la-plagne.com`，即官网雪道图页面使用的 JSON。服务端每分钟最多请求一次 |
| 雪道和缆车走向 | OpenStreetMap（ODbL） |
| 高程 | SRTM，30 米网格 |

`npm run build:data` 重新生成 `public/data/`，建议每季开始前运行一次。

### Dolomiti Superski

`npm run build:data -- --resort dolomiti` 生成 `public/dolomiti/data/`。

- 开放状态、运行时间和官方难度来自 [South Tyrol Open Data Hub](https://opendatahub.com)（CC0，数据方 dolomitisuperski.com），浏览器直接读取，不经 GitHub 定时任务。官方数据约每 2 小时同步一次，临时停运可能未及时反映。
- 官方条目按坐标、编号和名称对应到地图，编号写入 `resort.json` 的 `oid`，规则见 `scripts/official-dolomiti.mjs`。目前对应上 408/438 条缆车、约 78% 的雪道长度，其余显示“开放状态未知”。
- 地图与官方难度不同时取较难的。
- 滑雪巴士和火车按至少候车 15 分钟估算，不含时刻表；官方没有坐标的巴士未收录。

## 规则

- 官方状态不是 `OPEN` 的一律视为关闭；延误、大风停运也算关闭。
- 官方与地图按名称对应。对应不上的雪道显示“开放状态未知”，仍可用于规划，但会在路线中提示。
- 到达时已过末班的缆车不会被安排。
- 官方状态中断后，旧数据最多沿用 30 分钟，并注明“可能已过时”（GitHub Pages 版为 90 分钟）。
- 耗时 = 排队 + 乘坐 + 滑行。滑行速度按水平、难度和坡度估算，见 `public/router.js` 顶部的常量。
- La Plagne 版只含 La Plagne，不含 Les Arcs、Peisey-Vallandry 和 Vanoise Express。

官方 JSON 不是有文档承诺的公开 API，格式可能变化；公开发布前请先征得雪场同意。
