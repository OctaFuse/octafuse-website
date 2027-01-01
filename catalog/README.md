# OctaFuse Catalog（自动同步镜像）

本目录下的全部 JSON 数据与模板样例均由 [`OctaFuse/octafuse-gateway`](https://github.com/OctaFuse/octafuse-gateway/tree/develop/catalog) 的 `develop` 分支通过 `.github/workflows/sync-catalog.yml` 自动同步维护，用于官网展示与静态 `/api/catalog/*`、`/catalog/*.json` 分发。

**请勿直接在本仓库手动修改这些文件**，否则下次自动同步会被覆盖。如需新增或修正供应商、模型、供应商模型映射、厂商字典或远程 MCP 模板，请依据 [`CONTRIBUTING.md`](https://github.com/OctaFuse/octafuse-gateway/blob/develop/CONTRIBUTING.md) 的贡献规则，向 [`OctaFuse/octafuse-gateway`](https://github.com/OctaFuse/octafuse-gateway/tree/develop/catalog) 的 `develop` 分支提交 PR，并在 Gateway 仓库运行 `npm run check:catalog` 校验。
