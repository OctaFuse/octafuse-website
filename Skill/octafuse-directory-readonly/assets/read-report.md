# Model / Provider 查询汇报模板

替换为本次JSON证据；未执行项省略，不把占位内容当真。失败、未命中和不确定项不得隐藏。

任务：<用户需要的目录范围>

来源与时间：<实际目录URL>；原获取时间<source.fetched_at或source.snapshots各路时间，含时区>；本次结果时间<served_at>。

结果状态：<status>；查询范围<coverage.scope>；获取完整<coverage.complete>；未完成原因<reason或无>；展示截断<display_truncated>。

| 对象/主键 | 原始字段值 | source_path |
|---|---|---|
| <Model.id / Provider.name> | <保留0/null/缺省的本次原值> | <实际响应路径> |

快照范围：<实际dataset和snapshot_id；存在derived_scope时说明从全量快照派生，未新增下载>。

过滤条件<filter>；已观察命中<observed_hits>；完整命中数<total_hits，null时说明未知>；本次展示<returned_count>。

请求证据：<requests中各次尝试的dispatched、GET、URL、状态、Content-Type和失败；未dispatched不得称已发送；缓存命中时引用original_requests并明确没有新增HTTP>。

未命中/异常：<精确范围内的not_found、errors、missing_fields>。

时效与语义限制：<发布静态快照、CDN缓存/部署延迟、原时间与cache过期；具体部署版本未知；pricing计费语义未确认，未推算或换算>。

未取得部分与上游动作：<无则写无；范围不足/任务超限时说明停止原因，不自动执行任何业务写入>。
