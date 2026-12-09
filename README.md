# OctaFuse Website

OctaFuse 官网与文档站（[Astro](https://astro.build) + [Starlight](https://starlight.astro.build)）。与 [`octafuse-gateway`](https://github.com/OctaFuse/octafuse-gateway) **独立仓库**，构建与发布流水线互不干扰。

**生产站点（canonical）**：[`https://octafuse.dev`](https://octafuse.dev) — 由根目录 `astro.config.mjs` 的 `site` 字段声明，用于 sitemap / 绝对 URL；Cloudflare Pages 自定义域名需与此一致。

## 品牌资源

- `public/logo.svg` 用于页头、首页与页脚，与 Gateway 的 `packages/admin/public/brand/octafuse-symbol.svg` 保持一致。
- `public/favicon.svg` 与多尺寸 `public/favicon.ico` 用于浏览器标签页，`public/apple-touch-icon.png` 用于 Apple 主屏图标。
- 中英文首页共用品牌标记；深浅主题的蓝青强调色统一在 `src/styles/custom.css` 中维护。

## 本地开发

```bash
npm install
npm run dev
```

默认开发地址：<http://localhost:4321>（`/` 会重定向到 `/zh/`）。

## 构建

```bash
npm run build
npm run preview
```

产物目录：`dist/`。

## Cloudflare Pages

在 Cloudflare Pages 新建项目并关联本仓库：

| 项 | 值 |
| --- | --- |
| Framework preset | Astro |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Node.js version | `22`（或读取 `.nvmrc`） |

预览与生产构建仅在本仓库提交时触发，**不会**联动 `octafuse-gateway` 的 Worker / 镜像发布。

### 自定义域名与上线验收

1. 在 **Workers & Pages → 本项目 → Custom domains** 添加 **`octafuse.dev`**（及可选 **`www.octafuse.dev`**），等待状态 **Active** 与证书就绪。
2. 按向导在 **DNS** 添加 **CNAME**（或 apex 所需的 **CNAME flattening** / **A/AAAA** 记录，以 Cloudflare 提示为准）。
3. 选定 **规范主机名**（apex 或 `www` 二选一为主域），另一主机名配置 **301** 重定向，避免 SEO 重复收录。
4. 若曾使用旧域名（如 `docs.octafuse.ai`），在旧 Pages 项目或 **Bulk Redirects / Redirect Rules** 配置 **301 → `https://octafuse.dev`**。
5. 发布后抽检：`/zh/`、`/en/docs/quick-start/`、文档内外链与深色/浅色切换。

### 本仓库 CI/CD（与 gateway 发布隔离）

| Workflow | 触发 | 作用 |
| --- | --- | --- |
| [`.github/workflows/site-ci.yml`](.github/workflows/site-ci.yml) | `pull_request`、推送到 `main` | `npm ci` + `npm run build`，校验静态站 |
| [`.github/workflows/pages-deploy.yml`](.github/workflows/pages-deploy.yml) | 仅 `workflow_dispatch` | 可选：用 Wrangler 将 `dist/` 推到 Pages（需仓库 Secrets，见下） |
| [`.github/workflows/sync-from-gateway.yml`](.github/workflows/sync-from-gateway.yml) | 手动 | 按指定 Gateway 版本刷新技术参考页（不涉及供应商和模型目录） |

在 GitHub 本仓库 **Settings → Secrets and variables → Actions** 中按需配置（仅在使用 Wrangler 手动部署时需要）：

- `CLOUDFLARE_API_TOKEN`：含 **Cloudflare Pages — Edit** 权限的 API Token  
- `CLOUDFLARE_ACCOUNT_ID`：账户 ID（与 `wrangler whoami` / Dashboard 右侧栏一致）

## 内容结构

```
src/content/docs/
  zh/             # 中文（默认语言）
    updates/      # 动态与版本发布文章
  en/             # 英文镜像
    updates/      # Updates and release posts
```

- `/zh/`、`/en/` — 官网首页（splash）
- `/zh/updates/`、`/en/updates/` — 动态索引与版本发布文章
- `/zh/docs/`、`/en/docs/` — 文档首页与导航下的子页

## 文档维护边界

技术文档的单一事实来源在 `octafuse-gateway/docs`：

- API、部署、迁移、架构、计费、审计、时间语义：维护在 `octafuse-gateway`。
- 官网正文：维护品牌、首页、导航、SEO、多语言，以及面向使用者的轻量任务指南。
- 官网 [GitHub 技术参考](src/content/docs/zh/docs/github-reference.mdx) 根据 [同步契约](sync/contract.json) 生成。新增技术文档时，先更新 Gateway 文档，再按需把入口加入契约。

### 供应商和模型模板

Gateway 管理后台通过目录 API 读取「导入」和「同步」使用的模板，默认访问 `https://octafuse.dev`。两类模板都在本仓库维护，Gateway 仓库不再保存副本。Gateway 的单元测试和生图文档直接读取本仓库 `catalog/`：把两个仓库克隆到同一级目录，或设置 `OCTAFUSE_WEBSITE_ROOT` 指向本仓库根目录。内网镜像配置见 [Gateway 目录说明](https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/developers/reference/provider-import-presets.md#数据来源)。

| 修改内容 | 编辑位置 |
| --- | --- |
| 供应商稳定键（`name`）、多语言展示名（`catalog.i18n.*.name`）、协议端点、介绍与链接 | [catalog/providers.json](catalog/providers.json) |
| 模型 ID、上下文、输入输出模态和价格 | [catalog/models/](catalog/models/) 下对应厂商和模型类型的 JSON 文件，例如 [DeepSeek 模型](catalog/models/deepseek.json) |
| 各供应商当前仍支持的上游模型名称、操作与标准模型 ID 映射（不保留已下线模型） | [catalog/provider-models/](catalog/provider-models/) 下对应厂商的 JSON 文件，例如 [MiniMax 映射](catalog/provider-models/minimax.json) |

`catalog/providers.json` 中每条记录的顶层 `name` 是写入 Gateway 数据库 `providers.kind` 的稳定主键（含额度适配器与供应商模型清单索引，没有迁移前不可改名）；`catalog.i18n.{zh,en,ja,ko}.name` 定义界面各语言展示名，四种语言均必填且在同一语言内不可重名。展示名在导入目录、筛选器、请求日志与分析页中共用，需简短易读（不在名称中重复中英文或塞入技术/协议括号，国际后缀中文统一为「国际」、英文统一为 `Intl`），协议兼容性与域名说明写在 `description` 中。

**检查。** 目录没有生成步骤：构建时由 [src/lib/catalog.ts](src/lib/catalog.ts) 直接读取模板，补上 `vendor_label`、`kind`、`source_path` 和 `count`。厂商显示名在 [catalog/vendors.json](catalog/vendors.json)，新增厂商时一并补充。修改后在官网仓库根目录执行：

```bash
npm run build && npm run check:site
```

`check:site` 会核对接口条数和条目与 `catalog/` 一致、模型类型有效、厂商都在 `catalog/vendors.json` 中，并校验 `provider-models` 引用的供应商有效且仅映射未退役的 `model_id`。

**发布。** 把 `catalog/` 下改动的源文件提交到官网 PR。使用 Cloudflare Pages Git 集成时，合并到配置的生产分支后会自动构建发布。采用手动部署时，在 GitHub Actions 选择 [Pages deploy (Wrangler)](.github/workflows/pages-deploy.yml)，从生产分支运行并指定对应的 Pages 项目。

部署成功后，在对应 API 的 `items` 中按供应商 `name` 或模型 `id` 找到条目，核对本次改动。[供应商目录 API](https://octafuse.dev/api/catalog/providers) · [模型目录 API](https://octafuse.dev/api/catalog/models) · [供应商模型映射 API](https://octafuse.dev/api/catalog/provider-models)

Agent 指令见 [AGENTS.md](AGENTS.md)。

## 相关仓库

- 网关源码与权威文档：[OctaFuse/octafuse-gateway](https://github.com/OctaFuse/octafuse-gateway)


## 内容维护与验收

长期指南以 `gatewayRef` 标记核验过的正式版本；`sync/manifest.json` 记录生成技术参考页时使用的 Gateway 版本。发布新版本时，同时检查首页能力、受影响任务指南、中英文内容和截图，不能只增加更新文章。

- 技术行为、字段与迁移先更新 Gateway 文档；官网保留任务摘要和对应版本的参考入口。
- 更新 `sync/contract.json` 的正式版 ref。同步脚本会从该 ref 的独立快照读取，既不切换开发工作区，也不读取未提交文件。
- 执行 `npm run sync:gateway`，检查参考变更；再执行 `npm run sync:gateway:check` 确认无漂移。
- 执行 `npm run build && npm run check:site`。检查器逐页验证语言配对、唯一标题、站内链接、锚点、静态资源、目录协议与六个 JSON 地址的一致性。
- 启动 `npm run dev`，逐页确认内容与截图，并在桌面和手机宽度检查导航、表格、代码块与目录筛选。

公共目录 API `/api/catalog/models`、`/api/catalog/providers`、`/api/catalog/provider-models` 与 `/catalog/models.json`、`/catalog/providers.json`、`/catalog/provider-models.json` 在构建时由同一份模板生成静态响应，不依赖运行时限流绑定。跨域与缓存头由 `public/_headers` 提供；客户端应缓存公开快照。
