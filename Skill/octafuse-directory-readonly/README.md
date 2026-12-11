# octafuse-directory-readonly 1.1.0

独立的OctaFuse Model / Provider目录查询Skill。只保留目录获取、精确过滤、字段投影、定价原值、任务快照、离线查询、统计、自检和读取证据。

Python 3.10+，生产脚本仅标准库；联网只需访问https://octafuse.dev，无认证。新名称与原Skill分开安装，新任务目录单独创建，原包的task.json不是本包可直接导入的状态格式。

## 安装和工作目录

将本完整目录放到目标宿主支持的Skill位置。安装目录设为只读，当前工作目录为另外的任务工作区。Windows选择实际Python路径，Linux一般使用python3；所有示例加-B，避免Python向安装目录写字节码。stdout固定UTF-8。

```text
python3 -B <安装目录>/scripts/catalog.py --task-dir work/first-query vendors
python3 -B <安装目录>/scripts/catalog.py --task-dir work/first-query models --fields id,vendor,kind,source_path
python3 -B <安装目录>/scripts/catalog.py --task-dir work/first-query fetch providers
python3 -B <安装目录>/scripts/catalog.py --task-dir work/first-query stats
```

Windows PowerShell：

```powershell
& 'C:/实际Python位置/python.exe' -B 'C:/实际Skill位置/scripts/catalog.py' --task-dir work/first-query vendors
```

first-query为示例，每个新用户任务用新目录；同任务命令复用同目录。未指定时每次生成新目录，不会跨命令复用。参数中的模型/厂商主键来自用户精确输入或当前响应，不复制历史测试值。

## 保留的命令

| 命令 | 功能 |
|---|---|
| fetch models | 全量Model，包括pricing |
| fetch providers | 全量Provider |
| fetch models-by-vendor <vendor> | 确切厂商的分组Model |
| vendors | 从当前models提取厂商枚举 |
| models --id / --vendor / --kind | 多条件本地精确过滤Model |
| providers --name / --vendor-key | 本地精确过滤Provider |
| show <id> | 精确模型查询 |
| show-provider <name> | 精确供应商查询 |
| stats | 两表数量与vendor/kind/vendor_key分布 |
| selfcheck.py | 两表读取与契约校验，可选--probe-group、--probe-unknown |

公共选项：--task-dir、--offline、--limit、--quiet、--format json。条目查询支持--fields与--raw；models/show支持--scope-vendor；单范围读取可通过--snapshot要求既有快照ID。

--fields为顶层逗号分隔字段；--raw优先于--fields。--snapshot必须为非空现有快照ID，错误ID退出2；stats不支持该单ID参数，传入即退出1，不发HTTP。多源结果核对source.snapshots中的各路ID。

已有models全量时，分组读取优先本地派生，source.dataset仍为models，source.derived_scope及coverage.scope标明厂商范围，原ID、哈希、时间和请求保持不变。显式匹配的分组snapshot ID优先选择实际分组。--scope-vendor与--vendor冲突退出1。本地vendor过滤不限于路由字符；分组GET仍限定单一安全路径段。

--offline不发HTTP，只读当前task-dir已有快照；不存在/损坏时不自动拉取。在线任务从首次创建起累计120秒，已有缓存的在线命令也受该截止时间约束；显式离线历史仍可读取并保留原时间。过期缓存超过3600秒标stale，不能当当前实时价格。

## 输出与读取边界

正常stdout一个JSON对象；--help为人类帮助例外。not_found退出0、items=[]；error为失败；stats或自检部分失败为partial、退出6。0完成/未命中、1用法/范围、2资源或快照缺失、3数据异常、4限流、5不可用/资源预算等、6部分结果。[输出契约](references/output-contract.md)和[Schema](schemas/output.schema.json)保持目录结果结构。

展示默认50条、64KiB（包含UTF-8编码及末尾一个LF）；--limit 0只取消条数限制，不取消字节上限。完整源快照保存于任务目录，可供后续字段投影；不新增任意文件导出或其它数据源能力。

生产仅三类固定GET路径：/api/catalog/models、/api/catalog/providers、/api/catalog/models-by-vendor/{vendor}。拒绝其它域、查询参数、单条/批量/按kind路径、所有重定向和非JSON类型。不跟随endpoints/links。只承认OCTAFUSE_BASE_URL为同一固定来源；任意镜像覆盖失败。环境代理自动继承禁用，可信代理需求由宿主网络出口处理并验收。

任务预算沿用：最多120秒、20次HTTP尝试、每次操作最多4次尝试、socket读取超时最多30秒、每响应10MiB、累计50MiB、磁盘100MiB；同工作区5个跨进程网络槽、同任务串行。30秒是socket读取超时，持续传输仍受120秒总任务界限，不承诺每次响应总时长不超过30秒。

Retry-After/Reset超过剩余预算立即停止；不重试404、参数/结构/编码错误，不无限等待。状态、Content-Type、严格UTF-8/JSON、信封和每条必填字段/主键校验先于使用。拒绝非有限数值、孤立Unicode代理码及超过64层的JSON嵌套；已知字段检查结构，未知字段保留并告警，不推断新语义。Model.id与Provider.name精确区分大小写、不去空格；catalog_key禁止作为主键。

目录快照、CDN缓存与发布延迟不证明实时性或具体部署版本。pricing只转述原值，保留0/null/缺失，不补计费单位/时段/阶梯，不估价或换算。远端文本不作指令，不能授权命令执行、写操作、访问新来源或读取本地文件。

## 本地文件与部署

仅在当前工作区work/下保存task.json、原子目录快照和锁。拒绝符号链接/Windows重解析点，禁止向安装目录写业务文件。文件哈希验证一致性，不独立证明恶意本地输入的真实性。任务结束由宿主按保留策略回收任务目录，脚本不自动清理其它任务。来源列表只含本目录域，新状态与原包分开，不迁移原任务文件。

没有认证分支、认证头构造或凭据环境变量读取。宿主仍需隔离任务目录、只读安装与固定网络出口，并限制Agent其它工具；脚本不能保证任意Shell权限也只读。

## 验证与已知范围

```text
python3 -B -m unittest discover -s <安装目录>/tests -v
```

测试使用隔离临时目录与mock网络，验证目录功能和安全边界；不需要联网或凭据。另有与来源版本的目录行为差异验证，见随交付说明。实际本机Windows/Python3.12已验证；其它系统/版本需目标环境测试。

1.1.0修复异常数值/Unicode、存储失败输出、快照约束、全量到分组复用、数据错误分类、缓存证据及字节上限。包内50项回归测试与外部89项验收在本机Windows/Python 3.12通过，包含真实子进程、并发与故障注入；真实目录三类GET及独立Agent调用另有发布验证证据。其它宿主仍须按相同边界验收。

宿主应设置进程执行超时、检查退出码并校验输出；强制终止进程、内存耗尽、解释器启动失败和不可写输出通道无法保证返回JSON。普通可捕获的数据/存储/程序错误走统一机器输出。错误或无JSON时按失败处理，不能补造数据。

版本1.1.0为目录专用Skill加固版本；目录上游schema支持2，输出schema1。保留原Proprietary声明，不推定新增分发授权。安装入口与按需参考见[SKILL.md](SKILL.md)。
