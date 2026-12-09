# 脚本拦截看板

登记跨域脚本拦截规则，核对启用前后的请求过滤及安全风险处置。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 拦截规则 | `filtr` | 拦截规则 | 规则名称、匹配模式、生效范围 |
| 跨域白名单 | `domain` | 跨域白名单 | 域名、通配范围、协议限制 |
| 脚本标签 | `script` | 脚本标签 | 标签来源、脚本摘要、哈希校验 |
| CSP策略 | `csp` | CSP策略 | 策略名称、允许来源、报告端点 |
| 违规事件 | `violation` | 违规事件 | 受侵资源、违规类型、发生时刻 |
| 注入检测 | `inject` | 注入检测 | 检测规则、目标元素、检测时刻 |
| 沙箱隔离 | `sandbox` | 沙箱隔离 | 隔离标识、宿主页面、隔离等级 |
| 内嵌框架 | `iframe` | 内嵌框架 | 框架来源、权限声明、嵌套深度 |
| Cookie策略 | `cookie` | Cookie策略 | 站点范围、跨站行为、安全标记 |
| 重定向链 | `redirect` | 重定向链 | 起始URL、跳转次数、最终目标 |
| 表单提交 | `form` | 表单提交 | 表单编号、提交目标、字段加密 |
| 存储审计 | `storage` | 存储审计 | 存储类型、键名列表、数据体积 |
| Worker审查 | `worker` | Worker审查 | Worker脚本、消息端口、终止条件 |
| eval追踪 | `eval` | eval追踪 | 调用来源、参数预览、异常处理 |
| 导航策略 | `nav` | 导航策略 | 目标URL、打开方式、来源验证 |
| 协议检查 | `protoc` | 协议检查 | 请求URL、协议版本、证书链 |
| 资源哈希 | `hash` | 资源哈希 | 资源路径、算法名称、哈希数值 |
| 污点汇集 | `sink` | 污点汇集 | 汇点路径、来源分支、流经标记 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `script-guard-desk:entries` 这一项，或调用 `resetModule(模块)`。

## Cookie 策略撤回后的办理链路

Cookie 策略（`cookie`）是表单提交（`form`）与重定向链（`redirect`）的**办理依据**。
三者通过 `src/features/policy-continuation.ts` 与
`src/data/continuation-store.ts`（localStorage 键
`script-guard-desk:policy-continuations`）建立「原事项 + 原依据归属 + 回执」链路：

1. 登记 Cookie 策略并执行「确认策略」成为有效依据（状态 `已确认`）。
2. 登记表单/重定向事项时在弹窗的「关联 Cookie 策略」下拉中选择该策略；
   也可在未关联行的「办理记录」里补关联。原依据编号（`COOK-XXXX`）与原归属永久保留，
   续办只记录 `currentBasisCode`，不改原归属、不换事项行编号。
3. 表单在依据有效时执行「确认提交」，生成**原次确认回执**（`FORM-RC-xxxx-nn`），
   回执记录当时采用的策略编号、时间与状态。
4. Cookie 策略执行「撤回记录」后状态变为 `已撤回`：
   - 重定向链再点通用「追踪跳转」会被前置拦截，待办不会被直接改成已确认；
   - 表单/重定向的「续办提交 / 续办追踪」对话框允许先选回原依据尝试，
     服务端返回明确拒绝（已撤回依据不能办新业务）；选择草稿/待确认策略也会被拒，
     提示必须先在 Cookie 模块完成「确认策略」。
5. 登记并确认替代策略后，在**同一原事项**的续办入口选择替代依据提交：
   - 表单生成**续办回执**（`FORM-CX-xxxx-nn`）；
   - 重定向完成实际追踪并生成**追踪回执**（`REDI-RT-xxxx-nn`），事项落为已确认；
   - 两笔新回执都带采用的替代策略编号与办理时状态。
6. 幂等：幂等键为 `事项模块:事项id:续办类型:依据编号`。同一次续办重复提交、
   关闭重开后再次提交，都返回第一笔有效回执，回执只保留一份。
7. 办理记录抽屉（`data-testid="records-<module>-<id>"`）与表格「办理依据与回执」列
   在重开页面后仍可查回原确认与各笔新回执；Cookie 页「关联事项」列展示策略被哪些
   表单/重定向引用。所有回执严格归属本事项键，不能借另一事项或另一策略已关联的记录办结。

未关联 Cookie 依据的模块/记录以及未撤回策略 + 控制记录，仍走原来的通用动作路径，行为不变。

## 首开性能

生产构建按路由与功能拆块：Vue 运行时独立 vendor 块，两个页面与 18 个领域模块、
示例种子数据、撤回续办引擎/弹窗均按需异步加载；路由使用 `src/router/index.ts` 中
极小的 history 路由（URL 仍为 `/`、`/cookie` 等，可直接打开与刷新）。
Cookie 页首屏里程碑（590 条登记、记录行与「确认策略」按钮出现）所需 JS 的 gzip
线上字节合计低于 45000 B（实测约 4.0×10⁴ B，CDP 含响应头口径约 4.2×10⁴ B）。

## 本地核验脚本（Playwright + gzip 生产预览）

`/workspace/verify/` 下提供自包含核验（使用全局 Playwright 与
`/opt/s11-playwright-browsers` 下的 Chromium，可用 `CHROME_PATH` 覆盖）：

```bash
cd /workspace/frontend && npm run build
node /workspace/verify/scripts/run-all.mjs        # 性能 + 全场景，报告在 /workspace/verify/reports/
# 或分步：
node /workspace/verify/scripts/gzip-preview.mjs /workspace/frontend/dist 4180 ...
PREVIEW_BASE=http://127.0.0.1:4180 node /workspace/verify/scripts/perf-check.mjs
node /workspace/verify/scripts/scenario.mjs       # 自带 4181 gzip 预览与持久化浏览器档案
```

- `reports/perf.json` / `perf-3-records.png` / `perf-590-records.png`：3 条与 590 条首屏。
- `reports/scenario-report.md` / `.json` / `scenario-*.png`：撤回-重开-续办两轮主场景、
  控制组、幂等与重开持久化的 71 项断言。
- 预览服务器对 JS 等文本资源实时 gzip（level 9）并发送 `Cache-Control: no-store`，
  浏览器侧另用启动参数与 CDP `Network.setCacheDisabled` 关闭缓存。
