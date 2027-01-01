# AGENTS.md

本文件给各类 coding agent。人类开发者读 [README.md](README.md)。

OctaFuse 官网与文档站，[Astro](https://astro.build) + [Starlight](https://starlight.astro.build)。与 `octafuse-gateway` 是独立仓库，构建和发布互不影响。生产站点 `https://octafuse.dev`。

## 命令

```bash
npm install
npm run dev          # http://localhost:4321 ，/ 会转到 /zh/
npm run build
npm run preview
```

本仓库的 `catalog/` 为 `octafuse-gateway/catalog/` 的自动同步分发镜像；依据 Gateway 贡献规则，修改目录请前往 `octafuse-gateway` 的 `develop` 分支编辑并运行 `npm run check:catalog`，官网侧构建检查运行 `npm run build && npm run check:site`。详见 [README「供应商、模型与 MCP 目录模板」](README.md#供应商模型与-mcp-目录模板)。

## 边界

- API、部署、迁移、架构、计费的技术文档维护在 `octafuse-gateway/docs`。官网维护品牌、首页、导航、SEO、中英文操作教程、截图和公开目录静态分发页。
- 技术参考页由 Astro 按 `src/config/gateway-reference.json` 渲染。新增文档入口、核对手写链接或切换正式版时见[版本与技术参考](README.md#版本与技术参考)。
- 公开目录源文件（`catalog/providers.json`、`catalog/models/*.json`、`catalog/provider-models/*.json`、`catalog/mcp-servers.json`、`catalog/vendors.json`、`catalog/examples/`）的单一事实来源在 `octafuse-gateway/catalog/`，合入 `octafuse-gateway` `develop` 后由 `.github/workflows/sync-catalog.yml` 自动同步至本仓库 `catalog/`，**不要直接在本仓库手改目录 JSON**。
- 目录没有生成步骤。`src/lib/catalog.ts` 在构建时直接读取 `catalog/`，补齐 `vendor_label`、`kind` 等派生字段，页面和 `/api/catalog/*` 共用。`npm run check:site` 会核对静态产物与 `catalog/` 的一致性。
- 中文在 `src/content/docs/zh/`，英文在 `src/content/docs/en/`。改一边时核对另一边是否要同步。
- 本仓库的 CI 不要去触发 gateway 的 Worker 或镜像发布。
