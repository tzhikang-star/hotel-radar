# 海外酒店多平台比价助手 — 项目状态与交接文档（Project State）

> **当前版本**：`v1.6.23`（2026-12-08）
> **工作目录**：`./`（项目根目录）
> **便携包命名**：`海外酒店多平台比价助手_v1.6.23_便携版.zip`
> **用途**：供未来新会话快速接手维护、排错与功能迭代，阅读本文件即可掌握全局架构与历史踩坑结论。

---

## 1. 项目定位与当前架构

这是一个**无后端、纯本地运行的 Chrome Manifest V3 扩展 + 可导出单文件离线 HTML** 的海外酒店多平台比价与地图选房工具。
支持 **6 大平台** 聚合比价：**Booking、Agoda、Airbnb、同程旅行、Klook、去哪儿（微信小程序抓包桥）**。

### 核心文件职责清单

| 文件路径 | 核心职责 |
|---|---|
| `manifest.json` | MV3 清单，当前 `version: "1.6.23"`；配置 `content_scripts`（含 `document_start` 注入的 `airbnb_coord_hook.js`）与 `host_permissions` |
| `core.js` | 纯函数核心引擎（无 DOM 依赖，可直接在 Node VM 单测）：城市/地标库（33 城市 + 80+ 商圈精确锚点 `matchExactLandmark` + 60+ 地铁站 `BUILTIN_SUBWAY_STATIONS`）、6 平台 URL 生成、10 分制统一评分换算、税费与退改 3 态判定、稳定跨搜索指纹 `computeHotelStableKey`、多平台聚类聚合 `aggregateHotels`、多维筛选排序 `filterAndSortHotels` |
| `background.js` | 扩展后台调度：多平台并行抓取、Booking `&offset=25/50/75` 翻页补量、Agoda 后台独立窗口（`focused: false`）防节流、同程未登录状态监测与自动续抓、详情页坐标抓取（排除 Klook 防 302 跨域）、与本地去哪儿桥接服务 `127.0.0.1:8766` 同步、目标地标地理编码（带 `v2__` 缓存键防跨区脏缓存） |
| `content_parser.js` | 各 Web 平台页面 DOM + 接口数据解析器（Booking / Agoda / Airbnb / 同程 / Klook），含统一 `detectTaxStatus()`、星级/品质评级/房型识别、4 语种地铁步行距离解析、同程/Klook 后台滚动加载与分页、抓取评分底线过滤（10 分制 `>=8.0`，5 分制 `>=4.1`） |
| `airbnb_coord_hook.js` | `document_start` 注入所有 5 个 Web 平台的页面主世界 Hook：拦截 `fetch/XHR` 与首屏 JSON 提取精确经纬度，并在后台窗口中伪装 `visibilityState='visible'` 防止 Agoda 等 SPA 暂停渲染 |
| `index.html` / `style.css` / `app.js` | 100vh 全屏 App Shell 分屏主界面（左列表 + 右本地 Leaflet 1.9.4 高清中文底图）、原生 `<dialog>` + Popover 交互、跨搜索持久化收藏夹、离线单文件 HTML 导出（兼容 iPhone Safari）、JSON 备份导入导出 |
| `qunar_bridge/qunar_mitm_addon.py` | 去哪儿微信小程序 mitmproxy 抓包脚本：拦截去哪儿小程序酒店列表接口，解析 `dangciV2` 星级、民宿类型、`realTotalPrice` / `mobilePrice` 税费状态、`hotPoi` / `attributes.hotelAddress`、`seqNo` 深链，通过本地 HTTP `127.0.0.1:8766` 提供给插件，并输出 `latest_qunar_offers.json` 与 `last_capture_debug.json` |
| `qunar_bridge/start_bridge.ps1` / `启动去哪儿小程序抓包桥.bat` | 一键启动去哪儿抓包桥（含 `--set http2=false`、本地 `/proxy.pac` 自动分流、退出时自动恢复系统代理） |
| `lan-server.ps1` / `启动手机局域网访问.bat` | 局域网轻量静态服务，方便手机扫码或同网段直接访问 |
| `vendor/leaflet/` | 本地打包的 Leaflet 1.9.4 JS/CSS（无外部 CDN 依赖，离线 HTML 导出时直接内联） |
| `使用指南.md` | 面向最终用户的完整安装、使用、去哪儿小程序桥接（含按需开启代理与 CA 证书安全说明）及常见问题手册 |

---

## 2. 已落地核心功能速览（截至 v1.6.23）

1. **6 平台全链路抓取 & 儿童+年龄透传**
   - Booking、Agoda、Airbnb、同程（33 个已验证海外城市 ID + `keywords`）、Klook（`www.klook.cn`）、去哪儿（微信小程序抓包桥）。
   - 全平台支持成人 + 儿童人数 + 每位儿童精确年龄，抓取阶段强制评分底线（10 分制 `>=8.0` / 5 分制 `>=4.1`）并自动翻页/滚动尽量凑齐 ≥30 家高分房源。
2. **统一 10 分制评分、星级/房型与税费/退改透明化**
   - 所有平台统一映射为 0~10 分制（Airbnb 5 分制 ×2，并保留 `★ 房客推荐` 徽标）。
   - 严格区分 **Booking 酒店官方星级**（`rating-stars`）与 **民宿品质评级**（`rating-squares` → `starRating=null` + `民宿` + `品质 x/5`）。
   - 税费 3 态检测 `detectTaxStatus()`：`exact`（含税）/ `excluded`（不含税，橙色徽章提示）/ `unknown`；**严禁对不含税价格做静默 `*1.12` 估算改写**；Agoda URL 默认附 `&priceView=2` 并明确标注是否含税。
   - 退改 3 态筛选：`退改：不限` / `免费取消 (含未标注)` / `仅已标免费取消`。
   - 默认初始筛选：评分 `>=9.0`、星级 `>=3`（自动保留无星级民宿）、半径 `<=5km`、总价模式。
3. **高清地图、精准锚点与交互联动**
   - 默认 Google 中文 2x 高清底图（`google_zh`, `scale=2`），可切换地图样式与地铁站图层。
   - 80+ 热门海外商圈精确锚点 `matchExactLandmark`（如首尔明洞/弘大/江南/圣水、东京新宿/涩谷/浅草/银座等）+ `v2__` 缓存键，切换同城不同商圈不会黏在旧锚点。
   - 坐标补全优先级：页面/接口精确坐标 → 详情页坐标 → 45+ 商圈模糊地标定位（琥珀虚线 `~` 图钉，且距离显示按当前目标计算 `约距目标 xxxm` 而非平台市中心距）。
   - 点击左侧酒店卡片任意空白处或「地图定位」时，右侧地图平滑居中并将「图钉 + 上方详情弹窗」整体对齐到视觉正中央（`locateHotelOnMap`）。
4. **跨搜索持久化收藏夹（v1.6.22）**
   - `computeHotelStableKey()` 取代旧版易漂移的 `hotel_1` 序号，同一酒店跨次重搜稳定保持红心点亮并刷新最新报价。
   - 独立持久化键 `hotel_compare_favorites_v1`（`chrome.storage.local` + `localStorage` 双写）保存收藏酒店完整快照（含报价、坐标、星级、评分、原搜索地与日期）。
   - 勾选 **`仅看收藏 (N)`** 时合并展示本次 + 历史跨次收藏，并自动豁免 5km 半径门槛，方便跨商圈/跨城对比；离线 HTML 与 JSON 备份同步保留。
5. **离线单文件 HTML 导出（适配 iPhone）**
   - 内联 `leaflet.css` / `leaflet.js` / `core.js` / `app.js` 与完整数据快照；正确转义 `</script>`、清理运行时 Leaflet DOM 残留，桌面端与手机端（500×844）均已无头 Chrome 截图实测通过。

---

## 3. 历史踩坑与修改禁区（后续迭代务必注意！）

1. **去哪儿抓包桥 HTTP/2 报错**：微信 Windows 小程序在 mitmproxy 下开启 HTTP/2 会报 `HTTP/2 protocol error`，`start_bridge.ps1` 中必须保留 `--set http2=false`。
2. **去哪儿老字段 `dangci` 倒序陷阱**：去哪儿接口里的 `dangci: "5"` 实际代表经济型/2星！星级必须按 `dangciV2` → `extra.hotelLevel` → `attributes.hotelStars` → `dangciText` 优先级读取，不可回退到旧 `dangci`。
3. **去哪儿税费判定**：仅 `realTotalPrice` / 明确含税字段才标记 `exact`，`mobilePrice` 等未含税价不得误标含税。
4. **Booking 品质方块 ≠ 酒店星级**：`[data-testid="rating-squares"]` 是民宿品质评分，不能当作酒店星级写入 `starRating`；同时严禁通过扫描房型描述文案或同时计 `span + svg` 造成双倍星级。
5. **Agoda 后台标签页卡死**：Chrome 后台不可见 Tab 会让 Agoda SPA 暂停渲染，必须保留 `background.js` 的独立非聚焦窗口（`chrome.windows.create({ focused: false })`）+ `airbnb_coord_hook.js` 的 `visibilityState` 伪装。
6. **Klook 详情页坐标 302 跨域报错**：详情页批量抓坐标必须跳过 Klook（其链接 302 跳转 `appsflyer` 会触发 CORS 报错）。
7. **Leaflet `openPopup()` 截断 `setView()`**：调用 `locateHotelOnMap()` 时不可在异步 `setView` 后直接同步 `marker.openPopup()`（默认 `autoPan: true` 会打断居中动画把弹窗挤到角落）；必须保持当前「先 `moveend` 落地 + 临时关闭 `popup.autoPan` 打开后再恢复 + Y 轴向上补偿约 100px 视觉居中」的机制。
8. **离线 HTML 导出规范**：必须先克隆 DOM 并重置 `#hotelMap` 的 `className = 'hotel-map-canvas'`、清空 `innerHTML` 与 `style`，否则会出现地图重影和手机端横向溢出。
9. **Windows 脚本运行注意**：严禁直接调用 `python3`（会弹微软商店），需通过 `uv.exe run --python 3.12 python ...` 或指定 Python 可执行路径运行。

---

## 4. 快速自检与重新打包流程

修改完代码后，按以下顺序验证与出包：

1. **JS 语法检查**：
   ```bash
   node --check "core.js"
   node --check "app.js"
   node --check "background.js"
   node --check "content_parser.js"
   node --check "airbnb_coord_hook.js"
   ```
2. **Python 脚本语法检查**（若改动去哪儿桥接）：
   ```bash
   uv run --python 3.12 python -m py_compile "qunar_bridge/qunar_mitm_addon.py"
   ```
3. **版本同步清单**：发布新版本时同步更新 `manifest.json`（`version`）、`使用指南.md`（标题版本号）与便携 zip 文件名，并将旧 zip 删除替换。
4. **便携包排除项**：打包 `hotel-compare/` 时跳过 `__pycache__`、`*.pyc`、`latest_qunar_offers.json`、`last_capture_debug.json`（运行期临时/调试产物），并在 zip 根目录附带一份 `使用指南.md`。

---

## 5. 后续使用中可重点关注的方向

- **各 OTA 前端改版适配**：Booking / Agoda / Airbnb / 同程 / Klook 偶有 DOM class 或字段结构微调，若某平台突然抓数为 0 或价格/评分错乱，优先检查 `content_parser.js` 对应平台解析函数与 `airbnb_coord_hook.js`。
- **新城市 / 新商圈扩展**：若常搜小众海外城市或新商圈，可按现有格式直接在 `core.js` 的 `OVERSEAS_CITIES`、`EXACT_LANDMARKS`、`BUILTIN_SUBWAY_STATIONS` 追加条目。
- **收藏夹进阶需求**（如有需要再做）：例如在「仅看收藏」视图里增加单条备注/标签、或一键清空全部历史收藏按钮。
