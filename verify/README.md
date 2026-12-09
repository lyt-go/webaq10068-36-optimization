# Cookie 策略工作台 — 首屏性能与撤回续办核验

本目录是本次优化的**可重复核验套件**，全部通过 Playwright 驱动本机 Chromium，
针对 `frontend/dist` 的 gzip 生产预览执行。

## 环境约定

- Node 22，Playwright 1.56 全局安装于 `/usr/local/lib/node_modules/playwright`；
  `node_modules/playwright` 是指向它的符号链接，保证脚本从本目录解析依赖。
- Chromium 固定使用 `/opt/s11-playwright-browsers/chromium-1194/chrome-linux/chrome`
  （可用环境变量 `CHROME_PATH` 覆盖）。
- 预览服务器 `scripts/gzip-preview.mjs`：托管 `frontend/dist`，对 JS/CSS/HTML 等
  文本资源实时 gzip（level 9），发送 `Content-Encoding: gzip` 与
  `Cache-Control: no-store`，SPA 路由回退 `index.html`，并把每个 JS 响应的
  原始/线上字节追加到 JSONL 日志。
- 浏览器侧双重关缓存：启动参数 `--disable-http-cache` + CDP
  `Network.setCacheDisabled`；每个性能用例使用全新浏览器上下文。

## 一键运行

```bash
cd /workspace/frontend && npm run build
cd /workspace/verify
node scripts/run-all.mjs            # 性能 + 全场景；产物在 reports/
```

也可以分步：

```bash
# 1) gzip 预览（任选端口，避开 4190 —— Node fetch 阻断端口）
node scripts/gzip-preview.mjs /workspace/frontend/dist 4280 reports/server.log &
PREVIEW_BASE=http://127.0.0.1:4280 node scripts/perf-check.mjs
# 2) 业务场景（脚本会自行在 4281 端口启动预览，并用持久化档案模拟关闭/重开）
SCENARIO_PORT=4281 node scripts/scenario.mjs
```

## 核验结果（2026-12-09 最终构建）

`run-all-summary.json`：`pass: true`，perf 退出码 0，scenario `71/71` 通过。

### 首屏性能（`reports/perf.json`、`perf-3-records.png`、`perf-590-records.png`）

里程碑定义：打开 `/cookie` 后，等最后一条记录行（3 条用例等 `row-3`，
590 条用例等 `row-590`）与 `action-1-确认策略` 按钮都出现，汇总此前已收到的 JS。

| 用例 | 渲染行 | 确认按钮 | 里程碑 JS 文件数 | gzip 响应体合计 | CDP encodedDataLength 合计 | 阈值 |
| --- | --- | --- | --- | --- | --- | --- |
| 3 条登记 | 3 | 3 | 8（含首启种子块） | 41,854 B | 43,972 B | — |
| **590 条登记** | **590** | **590** | 7 | **39,816 B** | **41,669 B** | **< 45,000 B ✅** |

590 用例的关键块（gzip 响应体字节）：`vue-vendor` 28,017、`local-service` 4,406、
`WorkbenchView` 3,353、`app` 2,342、`cookie-usage` 693、`BasisUsageCell` 542、
`modulepreload-polyfill` 399。撤回续办引擎 `policy-continuation`（3,090 B gz）
与事项单元格 `ItemLinkageCell`（1,210 B gz）在 Cookie 首屏**不加载**，
仅在表单/重定向页或打开弹窗时按需拉取；590 条数据通过 `addInitScript`
直接写入 `script-guard-desk:entries`。

### 撤回与续办业务场景（`reports/scenario-report.md` / `.json`、`scenario-0*.png`）

`scenario.mjs` 使用 `runtime/profile-scenario` 持久化档案，三轮浏览器启动
（主流程后重开、二次重开核对、第二轮后再重开），共 71 项断言全部通过，覆盖：

1. 登记并确认原始策略 `COOK-2001`（P1）；表单 `FORM-2001`（F1）与重定向
   `https://chain-2001.example/start`（R1）通过登记弹窗关联 P1。
2. F1 执行「确认提交」→ 原次回执 `FORM-RC-0004-01`，记录当时策略 P1；
   R1「提交确认」后保持待确认。
3. Cookie 页撤回 P1；关联事项列显示 F1/R1 两个引用。
4. 关闭浏览器再开：F1 仍已确认，原归属 P1 显示「已撤回」，原回执可查；
   重复点「确认提交」幂等返回原回执。
5. 从 F1 原表单的「续办提交」入口选回 P1 → 被拒（已撤回依据不能办新业务）；
   R1 直接点「追踪跳转」→ 被前置拦截，状态仍待确认（修复核心缺陷）；
   R1 续办对话框选 P1 同样被拒。
6. 登记 `COOK-2009`（草稿）→ 续办选择被拒（证明仍须完成新确认）；
   登记并确认替代策略 `COOK-2002`（P2）。
7. F1 在同一原事项用 P2 续办 → 新回执 `FORM-CX-0004-02`（含 P2）；
   重复提交只返回同一回执；办理记录共 2 笔（P1 原确认 + P2 续办）。
8. R1 用 P2 完成追踪 → 回执 `REDI-RT-0004-01`（含 P2、注明 P1 撤回），
   状态落已确认；重复提交/重复点追踪均幂等。
9. 再次关闭重开：F1 两笔回执、R1 追踪回执均查回，回执号不变；
   重开后再提交仍命中同一有效回执。
10. 控制组：未撤回策略 `COOK-3001`（P3）+ 控制表单 `FORM-3001`（先补关联）
    与控制重定向 `REDI-3001`，走原有「确认提交 / 追踪跳转」正常办结，回执均为 P3。
11. 第二轮完整重演：`COOK-4001`（P4）→ F2 `FORM-4001` 原确认、R2 `REDI-4001`
    待确认 → 撤回 P4 → 重开 → 凭 P4 办理被拒/拦截 → 登记确认 `COOK-4002`（P5）
    → F2 续办回执、R2 追踪回执均采用 P5 → 再重开核对两模块结果。
12. 数据层不变量：所有回执严格归属 `itemModule:itemId` 存储键（无跨事项借用）；
    回执号与幂等键唯一；原依据归属固定（P1/P4），`currentBasisCode` 更新为替代
    （P2/P5）；P1/P4 已撤回、P2/P5/P3 已确认、P9 草稿；浏览器无页面异常与脚本错误。

## 产物说明

| 文件 | 内容 |
| --- | --- |
| `reports/perf.json` | 3/590 两用例的逐请求字节、CDP 字节、里程碑耗时与判定 |
| `reports/perf-3-records.png`、`perf-590-records.png` | 首屏截图 |
| `reports/scenario-report.md` / `scenario-report.json` | 71 项断言明细与 localStorage 快照 |
| `reports/scenario-00..07-*.png` | 关键操作时刻截图 |
| `reports/server-*.jsonl` | gzip 预览服务器记录的每个 JS 响应线上字节 |
| `reports/run-all-summary.json` | 一键编排的最终判定 |
| `runtime/profile-scenario/` | 持久化 Chromium 档案（模拟关闭重开，可删除后自动重建） |
