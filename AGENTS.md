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

仅更新目录条目时，沿用 `sync/manifest.json` 中的 Gateway 版本生成目录并检查。生成、构建、发布和上线核对步骤见 [README「供应商和模型模板」](README.md#供应商和模型模板)。

## 边界

- API、部署、迁移、架构、计费的技术文档维护在 `octafuse-gateway/docs`。官网维护品牌、首页、导航、SEO、多语言、轻量指南和公开目录模板。
- 官网技术参考页按 `sync/contract.json` 生成。新增技术文档先改 Gateway 仓库，再按需改同步契约。
- Gateway 管理后台默认通过官网目录 API 读取导入、同步模板与路由供应商模型候选。供应商模板维护在 `catalog/providers.json`，模型模板按厂商和模型类型维护在 `catalog/models/*.json`，供应商支持的上游模型映射维护在 `catalog/provider-models/*.json`（仅保留当前仍支持的模型，已下线或退役模型应及时移除）。Gateway 单测直接读这些文件，不要再把模板复制回 Gateway 仓库。新增或修改模型时对照 `catalog/examples/`（`example-llm.json`、`example-image.json`、`example-audio-asr.json`、`example-audio-tts.json`、`example-embedding.json`）。这些样例不进入公开目录。
- 目录没有生成步骤。`src/lib/catalog.ts` 在构建时直接读取 `catalog/providers.json`、`catalog/models/*.json`、`catalog/provider-models/*.json` 和 `catalog/vendors.json`，补齐 `vendor_label`、`kind` 等派生字段，页面和 `/api/catalog/*` 共用。只改 `catalog/` 下的源文件并提交官网 PR，通过官网的 Cloudflare Pages 流程发布。新增厂商时同步补 `catalog/vendors.json`，`npm run check:site` 会拦截缺失。
- 中文在 `src/content/docs/zh/`，英文在 `src/content/docs/en/`。改一边时核对另一边是否要同步。
- 本仓库的 CI 不要去触发 gateway 的 Worker 或镜像发布。
