# 目录输出契约1

正式结构：[JSON Schema](../schemas/output.schema.json)。正常输出为单个UTF-8 JSON对象，--help是人类帮助例外。错误、未命中、部分结果与成功具有相同顶层字段。可捕获异常使用统一结构；进程/宿主故障边界见README。

| 字段 | 含义 |
|---|---|
| output_schema_version | 输出结构固定1，与上游schema_version独立 |
| request_id | 当前命令标识，不是业务主键 |
| status | ok / not_found / partial / error |
| operation | 实际目录子命令或selfcheck |
| served_at | 本次结果建立时间，不替代原获取时间 |
| source | task_id、task_dir、目录origin/dataset、snapshot_id、fetched_at、内容哈希和original_requests；全量派生视图增加derived_scope，dataset仍为models；stats/selfcheck按snapshots列各数据集 |
| coverage.scope | models.all、models.vendor:<vendor>、providers.all、组合统计或健康检查范围 |
| coverage.complete | 请求范围是否完成，不证明价格语义/实时性/部署版本 |
| coverage.reason | 未完成原因；成功为null |
| coverage.expected_count / fetched_count | 所声明范围的总量及已取数量（派生视图为该厂商条数），不等于本地过滤命中或展示数量 |
| coverage.consistency | 单响应或多个独立响应；两表不是原子快照 |
| cache | 命中、过期、原获取年龄；stats/selfcheck逐路信息在source.snapshots[*].cache中；顶层hit为全部命中，stale为任一路过期，age为最大年龄 |
| requests | 本次尝试的URL、GET、起止、状态、类型、字节数、尝试序号与dispatched；false表示预留后未调用HTTP发送，true表示已进入HTTP调用，不证明对端收到；缓存命中可为空 |
| filter | 精确查询条件 |
| total_hits | 完整查询的命中数；error/partial为null |
| observed_hits / returned_count | 已观察结果数 / 本次items展示数 |
| display_truncated | 只裁剪了展示；不同于获取不完整 |
| items | 原值、投影、枚举、分布或健康检查项 |
| missing_fields | 投影中未提供字段及item_key，不以默认值替代 |
| warnings / errors | 静态快照、未知字段、未确认定价语义等限制和失败code/message |

精确未命中只限声明查询范围；分组内未命中不能提升为全站不存在。远端404与本地not_found分别处理。上游空目录items是数据异常；本地过滤或全量派生的厂商范围为空可以是正常not_found。

0、null、字段缺省保留区别。--fields只支持顶层精确名，不支持任意点路径。--raw返回条目原字段，仍受展示预算；不自动访问条目links/endpoints。

默认50条/65536字节（严格UTF-8及末尾LF均计入）；0仅取消条数限制。超大条目可能从展示移除，真实total_hits保留且display_truncated=true。元信息本身超限返回output_limit。统计/自检告警按dataset汇总静态快照、过期与未知字段；同时保留各路cache和原时间。最终序列化失败返回output_serialization、退出5，保留request_id。

快照meta校验原GET路径、状态、Content-Type、字节数、哈希、起止时间与快照身份；兼容1.0.0未包含dispatched的成功记录。meta保留原请求证据；这不是本次发起HTTP，也不是签名认证。恶意本地工作区不在哈希所能认证的信任边界内，宿主须隔离目录权限。
