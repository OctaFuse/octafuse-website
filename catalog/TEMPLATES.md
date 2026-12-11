# 目录模板格式：providers.json 与 models/*.json

本文从 `catalog/` 现有数据（93 条供应商、38 个模型文件、208 条模型）反推并整理出**统一完整模板**，用于新增和修改条目时对照。所有字段、取值范围都来自现有文件，未做任何改写建议。

- 供应商模板：[catalog/providers.json](providers.json)
- 模型模板：[catalog/models/](models/) 下按「厂商 + 模型类型」拆分的 JSON 数组
- 厂商显示名：[catalog/vendors.json](vendors.json)

## 0. 读取链路与派生字段

唯一加载入口是 [src/lib/catalog.ts](../src/lib/catalog.ts)，构建时直接读源文件，**没有生成步骤**。模板里不写派生字段，由代码补齐：

| 派生字段 | 来源 | 说明 |
| --- | --- | --- |
| `vendor_label` | `catalog/vendors.json` | `vendor` / `vendor_key` 查不到时回退为 key 本身 |
| `kind` | `resolveModelKind()` | 模型类型，见 [2.4](#24-kind-推导规则) |
| `source_path` | 文件路径 | providers 固定 `catalog/providers.json`，models 为 `catalog/models/<file>` |
| `catalog_key` | 数组下标 | 供应商条目在数组中的序号字符串 |
| `protocols` | `Object.keys(endpoints)` | 只保留配置为真值的协议，并按字母排序 |
| `count` / `schema_version` | 运行时 | 响应信封，`schema_version` 当前为 `2` |
| `description`（模型） | `row.description ?? row.i18n?.en` | 顶层缺省时回退英文 i18n |
| `i18n`（供应商） | `row.catalog?.i18n` | 缺省时用 `name` + 兜底文案生成 zh/en |

`npm run check:site`（[scripts/check-site.mjs](../scripts/check-site.mjs)）只校验：接口条数与模板一致、`id` / `name` 顺序与模板一致、`kind` 属于 `llm | image | asr | tts | embedding`、模型 `vendor` 存在于 `vendors.json`、供应商 `protocols` 与 `endpoints` 键一致。**其余结构（端点子键、价格字段）由 octafuse-gateway 解析，官网不校验。**

---

## 1. providers.json 统一完整模板

文件是**顶层 JSON 数组**，一条记录一个供应商。现有 93 条 `name` 全部唯一。

### 1.1 完整模板（含全部字段）

```json
[
	{
		"name": "Example Provider",
		"vendor_key": "example",
		"icon_key": "example-icon",
		"endpoints": {
			"openai": {
				"base": "https://api.example.com/v1",
				"endpoints": {
					"chat": "https://api.example.com/v1/chat/completions",
					"responses": "https://api.example.com/v1/responses",
					"embeddings": "https://api.example.com/v1/embeddings",
					"images.generations": "https://api.example.com/v1/images/generations",
					"images.edits": "https://api.example.com/v1/images/edits",
					"audio.speech": "https://api.example.com/v1/audio/speech",
					"audio.transcriptions": "https://api.example.com/v1/audio/transcriptions"
				}
			},
			"anthropic": {
				"base": "https://api.example.com/anthropic",
				"endpoints": {
					"messages": "https://api.example.com/v2/llm/anthropic/messages"
				}
			},
			"gemini": {
				"base": "https://api.example.com/v1beta/models",
				"auth": "bearer",
				"endpoints": {
					"models.generate": "https://api.example.com/v1beta/models/{model}:{action}"
				}
			},
			"dashscope": {
				"base": "https://dashscope.aliyuncs.com/api/v1",
				"endpoints": {
					"audio.transcriptions.multimodal": "https://api.example.com/api/v1/services/aigc/multimodal-generation/generation",
					"images.generations.multimodal": "https://api.example.com/api/v1/services/aigc/multimodal-generation/generation",
					"audio.speech": "https://api.example.com/api/v1/services/audio/tts/SpeechSynthesizer",
					"audio.realtime.inference": "wss://api.example.com/api-ws/v1/inference",
					"audio.realtime.session": "wss://api.example.com/api-ws/v1/realtime"
				}
			},
			"volcengine": {
				"base": "https://ark.cn-beijing.volces.com/api/v3"
			},
			"minimax": {
				"base": "https://api.minimaxi.com/v1"
			},
			"elevenlabs": {
				"base": "https://api.elevenlabs.io/v1"
			}
		},
		"description": "English technical note for maintainers: which host, which protocol paths, what is derived from base and what is not, plan/region isolation, key format.",
		"catalog": {
			"i18n": {
				"zh": { "name": "示例供应商", "description": "面向用户的中文简介。" },
				"en": { "name": "Example Provider", "description": "English description for users." },
				"ja": { "name": "示例供应商", "description": "ユーザー向けの日本語説明。" },
				"ko": { "name": "示例供应商", "description": "사용자용 한국어 설명." }
			},
			"links": {
				"platform": "https://platform.example.com/",
				"api_keys": "https://platform.example.com/api_keys",
				"referral": "https://example.com/invite/CODE"
			}
		}
	}
]
```

上面是**字段全集**，实际条目只写自己用到的协议和子键，不要留空对象或 `null`（现有数据中没有任何空协议配置）。

### 1.2 顶层字段

| 字段 | 类型 | 必填 | 现状 | 说明 |
| --- | --- | --- | --- | --- |
| `name` | string | 是 | 93/93 | **稳定主键**，写入 Gateway `providers.kind`，含额度适配器与模型发现索引，迁移前不可改名。接口按它比对条目 |
| `vendor_key` | string | 是 | 93/93 | API 运营方/二级供应商标识，取值须在 `vendors.json` 的 `key` 中（现有 44 个不同值，另有 `other` 兜底） |
| `icon_key` | string | 否 | 35/93 | 现有值：`qwen` `bailian` `hunyuan` `xiaomimimo` `zai` `kimi` `vertexai` `longcat`。**官网代码未读取该字段**，用途以 Gateway 侧为准 |
| `endpoints` | object | 是 | 93/93 | 协议 → 端点配置，见 [1.3](#13-endpoints-协议与子键) |
| `description` | string | 否 | 87/93 | 英文技术备注（维护者视角）：域名、协议路径、base 派生了什么、套餐/地域隔离、Key 格式。缺省的 6 条：OpenAI、Mistral AI、Cerebras、Fireworks AI、Novita AI、Baichuan AI |
| `catalog` | object | 是 | 93/93 | 展示层配置：`i18n` + `links` |

### 1.3 `endpoints` 协议与子键

`protocols` 由 `endpoints` 的键推导，键必须为真值配置。现有协议分布：`openai` 89、`anthropic` 70、`dashscope` 12、`gemini` 12、`volcengine` 2、`minimax` 2、`elevenlabs` 1。

| 协议 | 子键 | 类型 | 现状 | 说明 |
| --- | --- | --- | --- | --- |
| `openai` | `base` | string | 4 | 只给 base 时由 Gateway 派生 chat / responses / images / audio / embeddings；**不给 base 就不派生**（图片、音频等能力需显式列出） |
| `openai` | `endpoints.chat` | string | 85 | 完整 URL |
| `openai` | `endpoints.responses` | string | 60 | 完整 URL |
| `openai` | `endpoints.embeddings` | string | 26 | 完整 URL |
| `openai` | `endpoints.images.generations` | string | 12 | 键名带点号，是**字面键**，不是嵌套对象 |
| `openai` | `endpoints.images.edits` | string | 4 | 同上 |
| `openai` | `endpoints.audio.speech` | string | 4 | TTS |
| `openai` | `endpoints.audio.transcriptions` | string | 4 | ASR |
| `anthropic` | `base` | string | 69 | Messages base |
| `anthropic` | `endpoints.messages` | string | 1 | 路径无 `/v1` 时用完整 URL 覆盖（例：网宿 `…/v2/llm/anthropic/messages`） |
| `gemini` | `base` | string | 7 | 含 `/v1beta/models`；无 base 时不派生 embeddings |
| `gemini` | `auth` | string | 10 | 现有值仅 `bearer`；其他取值以 Gateway 为准 |
| `gemini` | `endpoints.models.generate` | string | 5 | 可含占位符 `{model}`、`{action}` |
| `dashscope` | `base` | string | 11 | 如 `https://dashscope.aliyuncs.com/api/v1` |
| `dashscope` | `endpoints.audio.transcriptions.multimodal` | string | 1 | 多模态 ASR |
| `dashscope` | `endpoints.images.generations.multimodal` | string | 1 | 多模态生图 |
| `dashscope` | `endpoints.audio.speech` | string | 1 | TTS |
| `dashscope` | `endpoints.audio.realtime.inference` | string | 1 | `wss://` |
| `dashscope` | `endpoints.audio.realtime.session` | string | 1 | `wss://` |
| `volcengine` | `base` | string | 2 | 原生透传 / `volcengine-image` 适配器都调 `/images/generations` |
| `minimax` | `base` | string | 2 | `https://api.minimaxi.com/v1` / `https://api.minimax.io/v1` |
| `elevenlabs` | `base` | string | 1 | `https://api.elevenlabs.io/v1` |

同一供应商需要区分套餐/地域时**拆成多条记录**（例：`Volcengine Ark` 与 `Volcengine Ark (Coding Plan)`），`name` 不同、`vendor_key` 可相同。

### 1.4 `catalog.i18n` 与 `catalog.links`

| 字段 | 类型 | 必填 | 现状 | 说明 |
| --- | --- | --- | --- | --- |
| `catalog.i18n.zh.name` / `.description` | string | 是 | 93/93 | 界面展示名与简介 |
| `catalog.i18n.en.*` | string | 是 | 93/93 | 同上 |
| `catalog.i18n.ja.*` | string | 是 | 93/93 | 同上 |
| `catalog.i18n.ko.*` | string | 是 | 93/93 | 同上 |
| `catalog.links.platform` | string | 是 | 93/93 | 控制台/平台首页 |
| `catalog.links.api_keys` | string | 否 | 37/93 | Key 申请页 |
| `catalog.links.referral` | string | 否 | 2/93 | 邀请/返佣链接 |

四种语言全部必填，同一语言内展示名不可重名。命名规范（见 [README](../README.md#供应商和模型模板)）：展示名简短，名称里不重复中英文、不塞技术/协议括号；国际后缀中文统一「国际」、英文统一 `Intl`；协议兼容性与域名说明写在 `description` 里。

### 1.5 最小可用模板

```json
[
	{
		"name": "Example Provider",
		"vendor_key": "example",
		"endpoints": {
			"openai": { "base": "https://api.example.com/v1" }
		},
		"catalog": {
			"i18n": {
				"zh": { "name": "示例供应商", "description": "中文简介。" },
				"en": { "name": "Example Provider", "description": "English description." },
				"ja": { "name": "示例供应商", "description": "日本語の説明。" },
				"ko": { "name": "示例供应商", "description": "한국어 설명." }
			},
			"links": { "platform": "https://platform.example.com/" }
		}
	}
]
```

新增 `vendor_key` 时必须同步在 [vendors.json](vendors.json) 补 `{ "key": "...", "label": "..." }`，否则 `check:site` 拦截。

---

## 2. catalog/models/*.json 统一完整模板

每个文件是**顶层 JSON 数组**，一条记录一个模型。现有 208 条 `id` 全部唯一；允许空数组（现有 7 个空文件：`baichuan` `baidu` `cohere` `meta` `mistral` `perplexity` `stability`），但所有文件合计不能为空。

### 2.1 完整模板（含全部字段）

```json
[
	{
		"id": "example-model-1",
		"display_name": "Example Model 1",
		"description": "English description used as fallback when i18n is absent.",
		"i18n": {
			"en": "English description.",
			"zh": "中文描述。",
			"ja": "日本語の説明。",
			"ko": "한국어 설명."
		},
		"vendor": "example",
		"context_window": 128000,
		"max_tokens": 8000,
		"suggested_provider_model_name": {
			"volcengine-ark": "example-model-1-260915",
			"byteplus": "dola-example-model-1-260915"
		},
		"pricing": {
			"usd": {
				"tiers": [
					{
						"upto": 32000,
						"input_price": 0.03,
						"output_price": 0.13,
						"cache_read_price": 0.006,
						"cache_write_price": 0.0375,
						"image_input_price": 1.5,
						"image_input_cache_price": 2,
						"image_output_price": 30
					},
					{
						"upto": null,
						"input_price": 0.2,
						"output_price": 0.8,
						"cache_read_price": 0.04,
						"cache_write_price": 0.25,
						"image_input_price": null,
						"image_input_cache_price": null,
						"image_output_price": null
					}
				],
				"schedule": [
					{ "start": "09:00", "end": "12:00", "factor": 2, "days": [1, 2, 3, 4, 5] }
				],
				"audio_billing_mode": "token",
				"audio": {
					"price_per_second": 0.00009,
					"minimum_seconds": 1,
					"price_per_character": 0.00002,
					"minimum_characters": 0
				},
				"image_billing_mode": "per_image",
				"image": {
					"default": 0.04,
					"by_size": { "1k": 0.04, "1.5k": 0.05, "2k": 0.06 },
					"by_quality": { "low": 0.04, "medium": 0.06 },
					"by_quality_size": { "low:1k": 0.04, "medium:2k": 0.08 },
					"input": { "default": 0.003 },
					"uncertain_result_policy": "requested"
				}
			},
			"cny": {
				"tiers": [
					{
						"upto": null,
						"input_price": 2,
						"output_price": 8,
						"cache_read_price": 0.2,
						"cache_write_price": null
					}
				]
			}
		},
		"modalities": {
			"input": ["text", "image", "video", "audio", "file"],
			"output": ["text", "image", "audio", "embedding"]
		},
		"released": "2026-09-10",
		"retired": "2027-01-19"
	}
]
```

这是**字段全集**，实际条目按计费形态只写其中一组（见 [2.3](#23-pricing-六种计费形态)），不要同时写 `tiers` 与 `image` / `audio`（现有数据中没有任何一条同时出现）。

### 2.2 顶层字段

| 字段 | 类型 | 必填 | 现状 | 说明 |
| --- | --- | --- | --- | --- |
| `id` | string | 是 | 208/208 | 模型 ID，全局唯一；接口按它比对条目 |
| `display_name` | string | 是 | 208/208 | 展示名 |
| `description` | string | 是 | 208/208 | 英文描述；缺省时回退 `i18n.en` |
| `i18n` | object | 是 | 208/208 | **值为字符串**（与供应商的 `{name, description}` 结构不同）；`en` `zh` `ja` `ko` 四种全部存在 |
| `vendor` | string | 是 | 208/208 | **模型源厂商**，须在 `vendors.json` 中。现有 15 个：`aliyun` `openai` `google` `anthropic` `bytedance` `minimax` `zhipu` `elevenlabs` `xai` `moonshot` `xiaomi` `tencent` `deepseek` `stepfun` `meituan` |
| `context_window` | number \| null | 否 | 169/208（其中 29 为 null） | 缺键与 `null` 都存在：图片/音频类常写 `null`，部分条目直接省略 |
| `max_tokens` | number \| null | 否 | 169/208（其中 35 为 null） | 同上 |
| `suggested_provider_model_name` | object | 否 | 1/208 | 供应商键 → 该供应商侧的模型名。现有仅 `doubao-seedream-5-0-flash`：`volcengine-ark`、`byteplus` |
| `pricing` | object | 是 | 208/208 | 币种 → 计费档，见 [2.3](#23-pricing-六种计费形态) |
| `modalities` | object | 是 | 208/208 | `input` / `output` 字符串数组 |
| `released` | string | 否 | 150/208 | `YYYY-MM-DD`（现有全部合规） |
| `retired` | string | 否 | 30/208 | `YYYY-MM-DD`，下线日期 |

`modalities` 现有取值：`input` = `text`(190) `image`(137) `video`(65) `audio`(52) `file`(41)；`output` = `text`(152) `image`(28) `audio`(23) `embedding`(7)。

### 2.3 pricing 六种计费形态

币种键只有 `usd`、`cny`。`cny` 208/208 都有，`usd` 205/208（缺 `usd` 的 3 条：`doubao-seed-2-1-pro-260915`、`doubao-seed-2-1-lite-260915`、`glm-5v-turbo`）。同一模型各币种的**字段集合**一致，但**阶梯档数可以不同**（现有 10 条 usd 与 cny 档数不同，如 `qwen3.5-flash` usd 1 档 / cny 3 档、`glm-5` usd 1 档 / cny 2 档）。下表「现有条数」按币种档统计。

| 形态 | 档内字段 | 现有条数（usd / cny） | 适用 |
| --- | --- | --- | --- |
| 仅 `tiers` | — | 130 / 133 | LLM、embedding 等按 Token 计费 |
| `tiers` + `schedule` | — | 3 / 3 | 分时段倍率（仅 DeepSeek） |
| `audio_billing_mode` + `audio` | `per_second` / `per_character` | 35 / 35 | ASR 按秒、TTS 按字符 |
| `audio_billing_mode` + `tiers` | `token` | 9 / 9 | 按 Token 计费的 ASR |
| `image_billing_mode` + `image` | `per_image` | 14 / 14 | 按张计费 |
| `image_billing_mode` + `tiers` | `token` | 14 / 14 | 按 Token 计费的生图 |

**`tiers[]` 字段**（每个计费档一条；`upto` 递增，最后一档 `upto: null` 表示无上限；下表「现状」按档条目计数）：

| 字段 | 类型 | 现状 | 说明 |
| --- | --- | --- | --- |
| `upto` | number \| null | 411 | 阶梯上限（Token 数）；`null` 为最后一档 |
| `input_price` | number | 411 | 必填 |
| `output_price` | number | 411 | 必填；embedding/图片 Token 形态常为 `0` |
| `cache_read_price` | number \| null | 393 | 不支持时写 `null` |
| `cache_write_price` | number \| null | 393 | 不支持时写 `null` |
| `image_input_price` | number \| null | 28 | 仅图片 Token 形态 |
| `image_input_cache_price` | number \| null | 28 | 仅图片 Token 形态 |
| `image_output_price` | number \| null | 28 | 仅图片 Token 形态 |

阶梯长度分布：1 档 230 处、2 档 74 处、3 档 11 处；不存在空 `tiers` 数组。

**`schedule[]` 字段**（分时段倍率）：

| 字段 | 类型 | 示例 | 说明 |
| --- | --- | --- | --- |
| `start` | string | `"09:00"` | `HH:mm` |
| `end` | string | `"12:00"` | `HH:mm` |
| `factor` | number | `2` | 倍率 |
| `days` | number[] | `[1,2,3,4,5]` | 星期，1–5 为工作日 |

**`audio` 对象**（配合 `audio_billing_mode`）：

| 字段 | 类型 | 现状 | 说明 |
| --- | --- | --- | --- |
| `price_per_second` | number | 32 | `audio_billing_mode: "per_second"` |
| `minimum_seconds` | number | 32 | 同上，最小计费秒数 |
| `price_per_character` | number | 38 | `audio_billing_mode: "per_character"` |
| `minimum_characters` | number | 38 | 同上，最小计费字符数 |

`audio_billing_mode` 现有取值：`per_character`(38) `per_second`(32) `token`(18)。

**`image` 对象**（配合 `image_billing_mode`）：

| 字段 | 类型 | 现状 | 说明 |
| --- | --- | --- | --- |
| `default` | number | 28 | 默认单张价 |
| `by_size` | object | 8 | 尺寸键 → 单价，键如 `1k` `1.5k` `2k` |
| `by_quality` | object | 2 | 质量键 → 单价，键如 `low` `medium` |
| `by_quality_size` | object | 2 | 组合键 `"<quality>:<size>"` → 单价，如 `low:1k` |
| `input` | object | 10 | 输入（图生图）单价，现有仅 `input.default` |
| `uncertain_result_policy` | string | 28 | 现有值：`requested`(24) `zero`(4) |

`image_billing_mode` 现有取值：`per_image`(28) `token`(28)。

价格单位口径（每百万 Token、每张、每秒、每字符）以 octafuse-gateway 计费文档为准，本仓库只保存数值。

### 2.4 kind 推导规则

`kind` 不写在模板里，由 [resolveModelKind](../src/lib/catalog.ts#L139-L169) 按以下优先级推导（与 Gateway `packages/core/src/db/model-kind.ts` 保持一致）：

1. `modalities.output` 含 `embedding` → `embedding`
2. `modalities.output` 含 `image` → `image`
3. 任一币种档命中：`audio_billing_mode = per_second` 且 `audio` 存在 → `asr`；`audio_billing_mode = token` 且 `tiers` 非空 → `asr`；`audio_billing_mode = per_character` 且 `audio.price_per_character` 存在 → `tts`
4. `modalities.output` 只有 `audio` 且输入全为 `text`（或未声明）→ `tts`；输出只有 `text` 且输入含 `audio`（其余只能是 `text`）→ `asr`
5. 其余 → `llm`

### 2.5 文件拆分约定

文件名只影响 `source_path`，不参与 `kind` 推导；现有命名为 `<vendor>[-<类型>].json`：

| 后缀 | 文件 | 条数 |
| --- | --- | --- |
| 无后缀（LLM 为主） | `aliyun` `anthropic` `bytedance` `deepseek` `google` `meituan` `minimax` `moonshot` `openai` `stepfun` `tencent` `xai` `xiaomi` `zhipu` | 20/13/10/4/15/1/6/7/19/4/5/7/7/11 |
| `-image` | `aliyun` `bytedance` `google` `minimax` `openai` `xai` `zhipu` | 6/3/5/4/7/2/1 |
| `-embedding` | `aliyun` `google` `openai` | 3/1/3 |
| `-audio-asr` | `aliyun` `elevenlabs` `minimax` `openai` | 12/3/1/7 |
| `-audio-tts` | `aliyun` `elevenlabs` `minimax` | 11/8/2 |
| 空数组占位 | `baichuan` `baidu` `cohere` `meta` `mistral` `perplexity` `stability` | 0 |

一个文件内所有条目的 `vendor` 必须一致（现有全部满足）。

---

## 3. 校验与发布

```bash
npm run build && npm run check:site
```

通过后把 `catalog/` 下改动的源文件提交官网 PR，合并到生产分支后由 Cloudflare Pages 构建发布。发布后按供应商 `name` 或模型 `id` 在 [供应商目录 API](https://octafuse.dev/api/catalog/providers)、[模型目录 API](https://octafuse.dev/api/catalog/models) 的 `items` 中核对。流程细节见 [README「供应商和模型模板」](../README.md#供应商和模型模板)。
