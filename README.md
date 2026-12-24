# OctaFuse Website

OctaFuse 官网与文档站（[Astro](https://astro.build) + [Starlight](https://starlight.astro.build)）。与 [`octafuse-gateway`](https://github.com/OctaFuse/octafuse-gateway) **独立仓库**，构建与发布流水线互不干扰。

**生产站点（canonical）**：[`https://octafuse.dev`](https://octafuse.dev) — 由根目录 `astro.config.mjs` 的 `site` 字段声明，用于 sitemap / 绝对 URL；Cloudflare Pages 自定义域名需与此一致。

## 品牌资源

- `public/logo.svg` 用于页头、首页与页脚，与 Gateway 的 `packages/admin/public/brand/octafuse-symbol.svg` 保持一致。
- `public/favicon.svg` 与多尺寸 `public/favicon.ico` 用于浏览器标签页，`public/apple-touch-icon.png` 用于 Apple 主屏图标。
- 中英文首页共用品牌标记；深浅主题的蓝色强调色统一在 `src/styles/custom.css` 中维护。首次访问使用浅色主题，手动选择深色或跟随系统后保留用户选择。
- 首页动图来自 Gateway 登录页。更新时先按 Gateway 的 `docs/developers/local-development.md` 重新生成，再在本站根目录运行 `cp ../octafuse-gateway/docs/assets/brand/gateway-flow-{zh,en}.svg src/assets/`。两份 SVG 随本站提交，构建时无需启动 Gateway。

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
| Node.js version | `24`（或读取 `.nvmrc`） |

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
| [`.github/workflows/site-ci.yml`](.github/workflows/site-ci.yml) | `pull_request`、推送到 `main` | `npm ci`、`npm run build` 与 `npm run check:site`，校验静态站 |

生产发布由 Cloudflare Pages 的 Git 集成完成：合并到配置的生产分支后自动构建。构建使用仓内的版本记录和双语索引，独立于 Gateway 仓库。

## 内容结构

```
src/content/docs/
  zh/             # 中文（默认语言）
    docs/         # 产品指南与技术参考入口
    updates/      # 动态与版本发布文章
  en/             # 英文镜像
    docs/         # Product guides and technical references
    updates/      # Updates and release posts
```

- `/zh/`、`/en/` — 官网首页（splash）
- `/zh/updates/`、`/en/updates/` — 动态索引与版本发布文章
- `/zh/docs/`、`/en/docs/` — 文档首页与导航下的子页

## 文档维护边界

技术文档的单一事实来源在 `octafuse-gateway/docs`：

- API、部署、迁移、架构、计费、审计、时间语义：维护在 `octafuse-gateway`。
- 官网负责中英文产品教程、常用参数、操作示例、排障步骤与截图。Gateway 仓内保留当前代码的最短运行路径和最小请求，详细技术规则由对应版本的仓内文档维护。
- 官网 [GitHub 技术参考](src/content/docs/zh/docs/github-reference.mdx) 由 Astro 在构建时渲染。新增入口或切换正式版本见[版本与技术参考](#版本与技术参考)。

### 供应商和模型模板

Gateway 管理后台通过目录 API 读取「导入」和「同步」使用的模板，默认访问 `https://octafuse.dev`。两类模板都在本仓库维护，Gateway 仓库不再保存副本。修改模板后，在同级 Gateway 仓库运行 `npm run check:website-catalog` 核对兼容性。仓库位置不同时，用 `OCTAFUSE_WEBSITE_ROOT` 指向本仓库根目录。内网镜像配置见 [Gateway 目录说明](https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/developers/reference/provider-import-presets.md#数据来源)。

| 修改内容 | 编辑位置 |
| --- | --- |
| 供应商稳定键（`name`）、多语言展示名（`catalog.i18n.*.name`）、协议端点、预设请求头、介绍与链接 | [catalog/providers.json](catalog/providers.json) |
| 模型 ID、上下文、输入输出模态和价格 | [catalog/models/](catalog/models/) 下对应厂商和模型类型的 JSON 文件，例如 [DeepSeek 模型](catalog/models/deepseek.json)。字段结构见 [catalog/examples/](catalog/examples/README.md) |
| 各供应商当前仍支持的上游模型名称、操作与标准模型 ID 映射（不保留已下线模型） | [catalog/provider-models/](catalog/provider-models/) 下对应厂商的 JSON 文件，例如 [MiniMax 映射](catalog/provider-models/minimax.json) |

`catalog/providers.json` 中每条记录的顶层 `name` 是写入 Gateway 数据库 `providers.kind` 的稳定主键（含额度适配器与供应商模型清单索引，没有迁移前不可改名）；`catalog.i18n.{zh,en,ja,ko}.name` 定义界面各语言展示名，四种语言均必填且在同一语言内不可重名。展示名在导入目录、筛选器、请求日志与分析页中共用，需简短易读（不在名称中重复中英文或塞入技术/协议括号，国际后缀中文统一为「国际」、英文统一为 `Intl`），协议兼容性与域名说明写在 `description` 中。

供应商可在 `custom_params.<协议>.headers` 中预设公开请求头，例如 `{"openai":{"headers":{"x-opencode-session":"{{session_id}}"}}}`。协议须在 `endpoints` 中配置对应的端点对象。头名不区分大小写且不能重复，取值仅允许可打印 ASCII 字符。目录会原样公开这些值，不要写入密钥、凭证或真实会话 ID。变量由支持它的网关在转发时解析。

**检查。** 目录没有生成步骤：构建时由 [src/lib/catalog.ts](src/lib/catalog.ts) 直接读取模板，补上 `vendor_label`、`kind`、`source_path` 和 `count`。厂商显示名在 [catalog/vendors.json](catalog/vendors.json)，新增厂商时一并补充。修改后在官网仓库根目录执行：

```bash
npm run build && npm run check:site
```

`check:site` 会核对接口条数、条目和预设请求头与 `catalog/` 一致、模型类型有效、厂商都在 `catalog/vendors.json` 中，并校验 `provider-models` 引用的供应商有效且仅映射未退役的 `model_id`。

**发布。** 把 `catalog/` 下改动的源文件提交到官网 PR。合并到配置的生产分支后，Cloudflare Pages Git 集成自动构建发布。

部署成功后，在对应 API 的 `items` 中按供应商 `name` 或模型 `id` 找到条目，核对本次改动。[供应商目录 API](https://octafuse.dev/api/catalog/providers) · [模型目录 API](https://octafuse.dev/api/catalog/models) · [供应商模型映射 API](https://octafuse.dev/api/catalog/provider-models)

Agent 指令见 [AGENTS.md](AGENTS.md)。

## 相关仓库

- 网关源码与权威文档：[OctaFuse/octafuse-gateway](https://github.com/OctaFuse/octafuse-gateway)


## 内容维护与验收

日常指南直接编辑 `src/content/docs/zh/docs/` 与 `src/content/docs/en/docs/`。普通页面、样式和目录改动只需在本站构建检查。

- MDX 提示框使用 Starlight 的 `Aside` 组件，示例见 [快速开始](src/content/docs/zh/docs/quick-start.mdx)。构建检查会拦截正文中未渲染的 GitHub 提示标记。
- 执行 `npm run build && npm run check:site`。检查器逐页验证语言配对、唯一标题、站内链接、锚点、静态资源、目录协议与六个 JSON 地址的一致性。
- 启动 `npm run dev`，逐页确认内容与截图，并在桌面和手机宽度检查导航、表格、代码块与目录筛选。

公共目录 API `/api/catalog/models`、`/api/catalog/providers`、`/api/catalog/provider-models` 与 `/catalog/models.json`、`/catalog/providers.json`、`/catalog/provider-models.json` 在构建时由同一份模板生成静态响应，不依赖运行时限流绑定。跨域与缓存头由 `public/_headers` 提供；客户端应缓存公开快照。

## 版本与技术参考

- [gateway-version.json](src/config/gateway-version.json) 记录正式标签和提交，供首页与技术参考共用。
- [gateway-reference.json](src/config/gateway-reference.json) 维护路径、双语标题与摘要。[技术参考组件](src/components/GatewayReference.astro) 负责渲染。新增分组时在双语 `github-reference.mdx` 中添加对应章节。
- 修改技术参考或指南中的 Gateway 文档链接后，运行 `npm run check:gateway-reference`。它读取同级 `octafuse-gateway` 的 Git 标签，检查索引和正文链接的文件路径。可追加 `-- --gateway-dir /path/to/gateway` 指定仓库。默认位置没有仓库时，临时从 GitHub 获取所需标签。

切换正式版前，按 [Gateway 发版检查](https://github.com/OctaFuse/octafuse-gateway/blob/develop/docs/maintainers/release-versioning.md#官网文档影响检查) 对比上次记录的提交与新标签。核对首页、双语教程、示例、图片和版本动态，更新当前版本的引用，保留历史迁移链接。确认标签已发布后，将下面的 `vX.Y.Z` 换成正式版本。

```bash
npm run set:gateway-version -- vX.Y.Z
npm run build && npm run check:site
```

设置命令先校验引用，成功后只更新版本记录。若同一标签解析到不同提交，请核实发布记录。技术含义、译文和 GitHub 章节锚点需人工核对。
