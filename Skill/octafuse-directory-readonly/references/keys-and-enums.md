# 主键、枚举与查询范围

Model主键id、Provider主键name：区分大小写，保留用户输入空格，精确相等。catalog_key只是易变的上游展示字段，不作主键。脚本逐条检查必填字段与主键唯一性，不用数组字段并集掩盖缺失。

Model.vendor和Provider.vendor_key不完全重合，不假设同名即可自动关联；kind/vendor/vendor_key均从当前响应观察，不固化厂商或模型清单。kind新增字符串可保留，但未确认计费语义不能自造。用户明确输入的id/name/vendor可直接精确过滤，“不得硬编码”不要求为每个id预先额外枚举。

厂商路由参数限制为单一ASCII字母数字/下划线/连字符段；不规范化输入。此限制只用于分组路由，Model.vendor本身允许非空白字符串，本地--vendor即使带点、斜杠或空格也逐字过滤，不作为路径；未来形态不阻断全量查询。勿放宽到任意URL。冷启动models --vendor会取models一次并过滤，避免先取vendors全量再重取分组。

分组快照范围是models.vendor:<vendor>。show --scope-vendor明确只在该范围查找；不带scope的全站查询需要models.all。models --vendor可复用同任务已有对应分组；没有则取全量。已取全量优先复用并派生厂商视图，source.dataset=models且source.derived_scope标明范围，保持原snapshot_id、哈希、fetched_at与请求证据。派生视图不是新下载或新快照，空视图只说明该厂商范围无结果。--scope-vendor与--vendor不相同则报参数错误。

每个新任务新task-dir，同任务复用目录。缓存身份绑定固定来源、dataset、vendor与解析版本，meta保留快照ID、原读取时间、内容哈希与原始请求。--snapshot必须非空且准确匹配本次所用快照。全量派生视图使用全量ID；同时存在全量和分组时，显式匹配的分组ID选择该分组，错误ID直接失败不联网。stats不支持单ID约束，传入即用法错误；不能用它跨任务导入任意文件。

写入原子化，任务锁跨进程串行；不同进程同时访问同一任务不会重复获取成功快照。离线快照超过3600秒会标stale；在线任务还受120秒任务截止限制。目录CDN的max-age与本地历史年龄是不同概念。

不提供任意镜像、任意JSON文件注入或旧缓存迁移能力。任务目录可由宿主回收；不在每次读取中自动清理其它任务文件。
