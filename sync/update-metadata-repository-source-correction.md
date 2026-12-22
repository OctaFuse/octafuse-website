# Website 更新目录修正方案

归类为 L1。官网侧已实现，生产联调待 Gateway 仓库提交首批完整发布记录。Gateway 仓库提供更新文件，website 的 GitHub Actions 读取、校验并保存全量目录，用户 Gateway 继续向官网查询和申请更新。

## 1. 固定来源与文件位置

生产来源固定为仓库 `OctaFuse/octafuse-gateway` 的 `develop` 分支。website 每轮同步只检出一次，取得完整提交 SHA，两个平台都读取这份检出中的文件。分支前进后由下一轮同步处理。

| 内容 | Gateway 仓库路径 | 维护方式 |
| --- | --- | --- |
| Docker 完整版本历史 | `release/docker-update.json` | 按发布顺序追加 |
| Cloudflare 完整版本历史 | `release/cloudflare-update.json` | 按发布顺序追加 |
| Docker 版本制品描述 | `release/artifacts/docker/v主.次.修订.json` | 每版本一份，公布后固定 |
| Cloudflare 版本制品描述 | `release/artifacts/cloudflare/v主.次.修订.json` | 每版本一份，公布后固定 |

例如 `v2.22.1` 的描述路径分别为 `release/artifacts/docker/v2.22.1.json` 与 `release/artifacts/cloudflare/v2.22.1.json`。

当前 Gateway 的两份版本文件已存在且内容为空。上述制品描述目录属于本次约定，后续由 Gateway 侧提供。首个完整版本发布前，官网保持空目录状态，公开更新接口返回 `503 UPDATE_CATALOG_SYNC_REQUIRED`。已存在本地历史时，源目录变空属于倒退，应拒绝同步。

Gateway 数据来源和官网实时复核永久固定使用 `develop`，按常规配置维护。隔离测试可向同步命令传入本地检出的完整提交，并在测试运行时替换 GitHub API 响应。公开 API 沿用现有查询参数。

## 2. Gateway 文件契约

### 2.1 版本记录

两个平台采用相同格式。

```json
{
  "releaseSchema": 1,
  "releases": [
    { "to": "v2.22.0", "mode": "online", "description": "" },
    {
      "to": "v2.22.1",
      "mode": "offline",
      "description": "调整请求日志结构，更新期间暂停业务。\n\n失败时需要人工处理。"
    }
  ]
}
```

- 第一条是支持基线，后续每条的前驱为上一条。记录只包含 `to`、`mode`、`description`。
- 版本格式为 `v主.次.修订`，严格递增且唯一。`mode` 为 `online` 或 `offline`，说明按纯文本分段处理。
- 已公布历史保持原样。官网将源文件的完整历史与本站历史逐条比较，通过后仅追加尾部新增记录。
- 平台各自独立。支持只发布其中一个平台，两份源文件都应存在，另一平台可以保持原样或保持首次空状态。

### 2.2 制品描述

沿用现有平台描述结构，至少核对 `platform`、`version`、`sourceCommit`、`automaticUpdate`。`version` 必须等于记录的 `to`，`sourceCommit` 必须是完整源码提交 SHA。

| 平台 | 描述继续携带的内容 |
| --- | --- |
| Docker | 控制协议、代理／后台／迁移镜像摘要、架构、支持起点、回退兼容声明、数据库 SQL 名称和 SHA-256 |
| Cloudflare | 发布档位、数据及运行兼容声明、SQL 名称和 SHA-256、迁移报告摘要，以及原有安装门禁所需字段 |

website 校验结构、版本身份、历史一致性和内容摘要。平台兼容性、镜像可用性、真实 SQL 及运行条件继续由 Gateway 发布校验和用户侧执行器核验。

每条记录包含基线在内，都须具备同名描述。文件使用 UTF-8、无 BOM，官网保存解码后的原始正文，计算正文 UTF-8 字节的 SHA-256，制品接口返回相同正文。保留空格、字段顺序及末尾换行。

**源码提交与目录提交分别固定。** 镜像和 Worker 源码绑定 `sourceCommit=S`，官网本轮读取仓库的提交为 `M`。描述可以由后续提交 `M` 加入仓库，`S` 应存在于发布分支历史中。校验描述时使用 `S` 核对源码、包版本及 SQL，避免要求描述写入包含自身内容的提交 SHA。Cloudflare 还需要保证 `S` 中的累计记录与该版本对应的目录前缀一致。

开发者在构建目标源码后准备描述，将完整记录及描述发布到 Gateway 的 `develop`。Actions 发现文件未齐时停止该轮同步，保留官网原目录。已公布描述的正文保持不可变。

## 3. Actions 如何抓取

沿用 `.github/workflows/sync-updates.yml` 的定时、手动触发、并发互斥和同步 PR 流程。用以下触发配置，每 6 小时执行一次，默认时区为 UTC。

```yaml
on:
  schedule:
    - cron: '17 */6 * * *'
  workflow_dispatch:
```

工作流进入 website 默认分支后启用。现有任务限定 `main`，手动运行也选择 `main`。定时执行可能延迟，维护者可在发版后手动触发。

保留 website 检出和 Node 设置步骤，增加第二仓库检出和双平台同步。

```yaml
- name: Checkout Gateway metadata
  uses: actions/checkout@v4
  with:
    repository: OctaFuse/octafuse-gateway
    ref: develop
    path: .gateway-update-source
    sparse-checkout: |
      release
    persist-credentials: false

- name: Sync and validate both platforms
  shell: bash
  run: |
    commit=$(git -C .gateway-update-source rev-parse HEAD)
    npm run sync:updates -- --gateway-dir .gateway-update-source --gateway-commit "$commit"
    npm run check:updates
```

第二次检出位于独立目录，使用同一 SHA 读取两平台。同步脚本仅解析约定的 JSON 文件，目录路径和版本号须校验后再定位文件。每份发布记录上限 1 MiB、2048 条，单份制品描述上限 1 MiB，全量快照沿用 16 MiB 上限，超限报错。

公开 Gateway 仓库可以直接检出。website 分支写入和 PR 继续使用现有 `UPDATE_SYNC_PUSH_TOKEN`。将来 Gateway 转私有时，单独提供具有该仓库内容读取权限的凭据。凭据只配置于 Actions 或 Pages 密钥，不能写入快照。

## 4. 增量落盘与官网发布

```text
检出一次 Gateway develop，固定 M
→ 读取两平台版本文件
→ 校验本站所有已有记录仍是源记录的相同前缀
→ 核对所有已保存描述与源中同名文件正文一致
→ 读取并校验新增记录及全部新增描述
→ 在临时文件中生成两平台全量候选
→ 两平台检查均通过后更新本站文件
→ 有差异时更新现有同步分支和草稿 PR
→ 维护者审核、合并 main
→ Cloudflare Pages 发布新目录
```

官网继续保存 `updates/docker.json`、`updates/cloudflare.json`，格式沿用现有 `schemaVersion/releases/artifacts`。其中每个描述保存 `{ "sha256": "…", "body": "…" }`。运行中的 Pages Functions 读取随部署打包的快照。

- 同步起点取官网历史末条，与用户当前版本无关。仓库文件整份读取，增量指本站仅追加新增部分。
- 同版本的模式、说明、顺序、描述正文发生变化，或出现删除、倒退、重复、缺文件时停止。即使没有新版本，也要完成历史和描述核验。
- 两平台全部检查通过后才创建提交和 PR。一平台失败时不发布另一平台的候选，执行失败后清理本轮临时文件，下轮从已提交官网数据重做。
- 并发沿用工作流互斥和本地文件锁。重复同步没有差异时结束。
- 新版对用户可见的时间为 Pages 生产部署成功之后。PR、构建或部署失败时，已部署目录继续服务。
- 页面回退沿用现有全量历史保护。正式记录、描述和 SQL 历史随发布累计保存。

## 5. `fresh=1` 改为核对仓库

普通查询使用已部署全量目录。准备和安装受理前，Function 从固定 GitHub 仓库执行以下只读复核。

```text
Gateway 请求区间或 /latest，携带 fresh=1
→ Function 固定本次官网部署快照
→ 查询 Gateway develop 当前提交 M
→ 从 M 读取该平台完整版本文件
→ 核对官网历史前缀及源末版本
→ 从同一 M 读取最新版描述，核对官网保存的正文摘要
→ 全部一致后返回原官网区间，Cache-Control: no-store
```

固定请求方式如下。

```http
GET https://api.github.com/repos/OctaFuse/octafuse-gateway/commits/develop
Accept: application/vnd.github.sha

GET https://api.github.com/repos/OctaFuse/octafuse-gateway/contents/release/docker-update.json?ref=<M>
Accept: application/vnd.github.raw+json

GET https://api.github.com/repos/OctaFuse/octafuse-gateway/contents/release/artifacts/docker/v2.22.1.json?ref=<M>
Accept: application/vnd.github.raw+json
```

Cloudflare 替换为对应平台的固定路径。GitHub 请求附带合规的 `User-Agent`，提交 SHA、平台和正式版本校验通过后才拼接路径。分支只解析一次，文件请求全部使用 `ref=M`。

| 仓库核对结果 | 官网返回 |
| --- | --- |
| 记录与官网一致，末版本及最新版描述摘要一致 | `200`，返回本次官网部署快照 |
| 历史前缀一致、源有新增且新增记录及描述完整 | `503 UPDATE_CATALOG_SYNC_REQUIRED` |
| 历史被修改、删除、倒退，或任一待发布描述缺失 | `503 UPDATE_SOURCE_UNAVAILABLE` |
| 超时、GitHub 限流、网络失败或响应非法 | `503 UPDATE_SOURCE_UNAVAILABLE` |

遇到新增版本时，复核其描述存在且可校验后返回待同步，避免把半成品当成已就绪发布。`fresh=1` 每次重新核实分支，GitHub 读取总预算为 5 秒，任何上游请求均受剩余预算约束，为 Gateway 的 8 秒请求时限留出响应余量。普通查询保留 60 秒缓存，实时复核及错误响应使用 `no-store`。

原有源码和描述可以由其他提交改动。只要版本记录、最新描述身份和内容一致，普通业务代码提交不会触发待同步。历史描述不可变由同步全量比较及发布审核保证，实时复核聚焦当前可安装的最新目标。

Pages 访问公开仓库可匿名读取，但受 GitHub API 限流约束。需要提高额度时，将只读凭据作为 `GATEWAY_METADATA_READ_TOKEN` 配置为 Pages 密钥。额度不足按来源不可用处理。Actions 的写入凭据仅用于官网同步分支及 PR。

移除 Actions 和 Pages 对 `OCTAFUSE_UPDATE_FEED_ORIGIN` 的依赖。用户 Gateway 继续使用 `OCTAFUSE_UPDATE_CATALOG_ORIGIN` 指向官网。

## 6. 两仓职责与改造清单

| 所属 | 需要完成 |
| --- | --- |
| Gateway | 维护两份完整历史及约定目录中的描述，发布前核验真实制品、源码和兼容性，修正原官方源设计及发布工具 |
| website 同步脚本 | 增加固定检出目录读取，完成全量历史／描述核验、增量生成和批次失败停止 |
| website Actions | 沿用定时与手动触发，一次检出 Gateway，再同步两平台和更新 PR |
| website 共享模块 | 复用记录、描述和摘要校验，增加按固定提交读取仓库文件的能力 |
| website Function | 用仓库最新性核验替换部署源请求，保留现有接口及错误语义 |
| website 文档和配置 | 同步修正 README、原设计及运行配置，删除官方部署地址要求 |

现有公开接口继续为 `/api/updates/v1/{platform}?current=...`、`/latest` 和 `/artifacts/{version}.json`。字段、响应头、`ETag`、模式计算、说明展示、用户准备／确认和独立 CLI 执行遵循原契约。

## 7. 验收

1. 从空官网目录导入两平台支持基线，再追加两轮版本。混合 `online/offline` 的跨版本区间和说明分段正确。
2. 同步过程中源分支前进，两平台仍来自同一个 M。重复运行没有无关变更。
3. 改写历史、同版本描述变化、缺制品、一平台失败、网络中断和并发时，生产目录及同步 PR 不带入未完成批次。
4. 源已完整发布、官网尚未发布时，`fresh=1` 返回待同步。官网发布后通过，未知起点继续拒绝。
5. 源只有普通代码提交时，实时复核继续通过。GitHub 不可用或限流时，普通目录可读，新的准备／安装受理停止。
6. 手动和定时工作流都能抓取、校验、维护同一 PR，合并后 Pages Functions 返回新快照。验证所有制品接口返回正文摘要一致。
7. 本地启动真实官网 Pages 和 Gateway，从仓库检出同步，跑通检查、准备、确认及更新完成。记录实际使用的分支、提交和平台，注明模拟边界。

## 8. 官方参考

- GitHub 工作流定时及事件规则。[事件说明](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)
- GitHub 手动运行工作流。[手动触发](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
- GitHub 指定提交读取文件及访问权限。[Contents API](https://docs.github.com/en/rest/repos/contents#get-repository-content)
- Cloudflare Pages 的 Git 发布。[Git 集成](https://developers.cloudflare.com/pages/configuration/git-integration/)
