/**
 * 公开目录的唯一加载入口。
 *
 * 根目录 `catalog/` 下的全部数据由 `octafuse-gateway/catalog/` 经同步工作流自动同步至此，请勿直接在此手动编辑：
 * - `catalog/providers.json`：供应商导入模板
 * - `catalog/models/*.json`：模型模板，按厂商和模型类型拆分
 * - `catalog/provider-models/*.json`：各供应商支持的上游模型与标准模型映射
 * - `catalog/mcp-servers.json`：远程 MCP 服务接入模板
 * - `catalog/vendors.json`：厂商 key 与显示名
 *
 * 这里在构建时读取并补齐派生字段（`vendor_label`、`kind`、`source_path`、`count`），
 * 页面和 `/api/catalog/*` 接口共用同一份结果，不再生成并提交中间文件。
 */
import mcpServerRows from '../../catalog/mcp-servers.json';
import providerRows from '../../catalog/providers.json';
import vendorRows from '../../catalog/vendors.json';

export type CatalogModelKind = 'llm' | 'image' | 'asr' | 'tts' | 'embedding';
export type CatalogProviderCategory = 'model_vendor' | 'cloud' | 'aggregator' | 'other';
export type CatalogLocale = 'zh' | 'en' | 'ja' | 'ko';

export interface CatalogModelItem {
	id: string;
	display_name: string;
	description: string | null;
	i18n: Partial<Record<CatalogLocale, string>> | null;
	vendor: string;
	vendor_label: string;
	kind: CatalogModelKind;
	context_window?: number | null;
	max_tokens?: number | null;
	released?: string;
	retired?: string;
	suggested_provider_model_name?: string;
	modalities?: { input?: string[]; output?: string[] };
	pricing?: Record<string, unknown>;
	source_path: string;
}

export interface CatalogProviderItem {
	catalog_key: string;
	name: string;
	vendor_key: string;
	icon_key?: string;
	category?: CatalogProviderCategory;
	plan?: boolean;
	vendor_label: string;
	i18n: Record<string, { name: string; description: string }>;
	links: Record<string, string>;
	protocols: string[];
	endpoints: Record<string, unknown>;
	custom_params?: Record<string, { headers: Record<string, string> }>;
	description: string | null;
	source_path: string;
}

export interface CatalogProviderModelEntry {
	id: string;
	label?: string;
	model_id?: string;
	operations?: string[];
}

export interface CatalogProviderModelsItem {
	provider: string;
	vendor_key: string;
	models: CatalogProviderModelEntry[];
	source_path: string;
}

export type CatalogMcpCategory = 'docs' | 'search' | 'dev' | 'design' | 'productivity' | 'other';
export type CatalogMcpAuthType = 'none' | 'headers' | 'query' | 'oauth';

export interface CatalogMcpServerItem {
	id: string;
	slug: string;
	category: CatalogMcpCategory;
	url: string | null;
	url_is_template?: boolean;
	auth: {
		type: CatalogMcpAuthType;
		headers?: Array<{ key: string; value_prefix?: string; required?: boolean }>;
		oauth?: { recommended_scopes?: string[] };
	};
	defaults?: { timeout_ms?: number; max_response_bytes?: number };
	i18n: Record<string, { name: string; description: string; setup_hint?: string }>;
	links?: Record<string, string>;
	source_path: string;
}

export interface CatalogEnvelope<T> {
	schema_version: number;
	catalog: 'models' | 'providers' | 'provider-models' | 'mcp-servers';
	source_path: string;
	count: number;
	items: T[];
}

type ModelTemplateRow = Omit<CatalogModelItem, 'vendor_label' | 'kind' | 'source_path' | 'description' | 'i18n'> & {
	description?: string | null;
	i18n?: CatalogModelItem['i18n'];
};

interface ProviderTemplateRow {
	name?: string;
	vendor_key?: string;
	icon_key?: string;
	category?: string;
	plan?: boolean;
	description?: string | null;
	endpoints?: Record<string, unknown>;
	custom_params?: CatalogProviderItem['custom_params'];
	catalog?: { i18n?: CatalogProviderItem['i18n']; links?: CatalogProviderItem['links'] };
}

const PROVIDER_CATEGORIES = new Set<CatalogProviderCategory>(['model_vendor', 'cloud', 'aggregator', 'other']);

const SCHEMA_VERSION = 2;
export const MODEL_SOURCE_DIR = 'catalog/models';
export const PROVIDER_SOURCE_PATH = 'catalog/providers.json';
export const PROVIDER_MODELS_SOURCE_DIR = 'catalog/provider-models';
export const MCP_SERVERS_SOURCE_PATH = 'catalog/mcp-servers.json';

const vendorLabels = new Map((vendorRows as Array<{ key: string; label: string }>).map((row) => [row.key, row.label]));

function trimmed(value: unknown): string {
	return String(value ?? '').trim();
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Only publish header presets for protocols the provider actually exposes. */
function validateProviderHeaders(row: ProviderTemplateRow) {
	if (row.custom_params === undefined) return;
	const field = `${PROVIDER_SOURCE_PATH} (${row.name}).custom_params`;
	if (!isObject(row.custom_params)) throw new Error(`${field} must be an object`);
	for (const [protocol, config] of Object.entries(row.custom_params)) {
		if (!row.endpoints || !Object.hasOwn(row.endpoints, protocol) || !isObject(row.endpoints[protocol])) {
			throw new Error(`${field} has no matching endpoint for ${protocol}`);
		}
		if (!isObject(config) || Object.keys(config).length !== 1 || !isObject(config.headers)) {
			throw new Error(`${field}.${protocol} must contain only a headers object`);
		}
		const names = new Set<string>();
		for (const [name, value] of Object.entries(config.headers)) {
			const lower = name.toLowerCase();
			if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) || lower === '__proto__' || names.has(lower)) {
				throw new Error(`${field}.${protocol} has an invalid or duplicate header name: ${name}`);
			}
			if (typeof value !== 'string' || /[^\x20-\x7e]/.test(value)) {
				throw new Error(`${field}.${protocol} has an invalid header value for ${name}`);
			}
			names.add(lower);
		}
	}
}

function loadProviders(): CatalogEnvelope<CatalogProviderItem> {
	const rows = providerRows as ProviderTemplateRow[];
	if (rows.length === 0) throw new Error(`${PROVIDER_SOURCE_PATH} must not be empty`);

	const items = rows.map((row, index): CatalogProviderItem => {
		validateProviderHeaders(row);
		const name = trimmed(row.name);
		const vendorKey = trimmed(row.vendor_key ?? 'other') || 'other';
		const iconKey = trimmed(row.icon_key) || undefined;
		let category: CatalogProviderCategory | undefined;
		if (row.category !== undefined) {
			if (typeof row.category !== 'string' || !PROVIDER_CATEGORIES.has(row.category as CatalogProviderCategory)) {
				throw new Error(`${PROVIDER_SOURCE_PATH} (${name}).category has an invalid value: ${String(row.category)}`);
			}
			category = row.category as CatalogProviderCategory;
		}
		if (row.plan !== undefined && typeof row.plan !== 'boolean') {
			throw new Error(`${PROVIDER_SOURCE_PATH} (${name}).plan must be a boolean`);
		}
		const description = row.description != null && trimmed(row.description) ? trimmed(row.description) : null;
		return {
			catalog_key: String(index),
			name,
			vendor_key: vendorKey,
			...(iconKey ? { icon_key: iconKey } : {}),
			...(category ? { category } : {}),
			...(row.plan !== undefined ? { plan: row.plan } : {}),
			vendor_label: vendorLabels.get(vendorKey) ?? vendorKey,
			i18n: row.catalog?.i18n ?? {
				zh: { name, description: description ?? '可直接导入的 Gateway Provider 预设。' },
				en: { name, description: description ?? 'A ready-to-import Gateway Provider preset.' },
			},
			links: row.catalog?.links ?? {},
			protocols: Object.keys(row.endpoints ?? {})
				.filter((protocol) => Boolean(row.endpoints?.[protocol]))
				.sort(),
			endpoints: row.endpoints ?? {},
			custom_params: row.custom_params,
			description,
			source_path: PROVIDER_SOURCE_PATH,
		};
	});

	return { schema_version: SCHEMA_VERSION, catalog: 'providers', source_path: PROVIDER_SOURCE_PATH, count: items.length, items };
}

function loadModels(): CatalogEnvelope<CatalogModelItem> {
	const files = import.meta.glob<ModelTemplateRow[]>('../../catalog/models/*.json', { eager: true, import: 'default' });
	const paths = Object.keys(files).sort();
	if (paths.length === 0) throw new Error(`No model template JSON found in ${MODEL_SOURCE_DIR}`);

	const items = paths.flatMap((path) => {
		const rows = files[path];
		const file = path.slice(path.lastIndexOf('/') + 1);
		if (!Array.isArray(rows)) throw new Error(`${MODEL_SOURCE_DIR}/${file} must be a JSON array`);
		return rows.map(
			(row): CatalogModelItem => ({
				...row,
				description: row.description ?? row.i18n?.en ?? null,
				i18n: row.i18n ?? null,
				vendor_label: vendorLabels.get(row.vendor) ?? row.vendor ?? 'Other',
				kind: resolveModelKind(row),
				source_path: `${MODEL_SOURCE_DIR}/${file}`,
			}),
		);
	});
	if (items.length === 0) throw new Error(`Empty model catalog in ${MODEL_SOURCE_DIR}`);

	return { schema_version: SCHEMA_VERSION, catalog: 'models', source_path: MODEL_SOURCE_DIR, count: items.length, items };
}

/**
 * 与 octafuse-gateway `packages/core/src/db/model-kind.ts` 的 `resolveModelKind` 保持一致：
 * embedding > image > 有效的音频计费 > 输入输出模态 > llm。
 */
export function resolveModelKind(row: Pick<ModelTemplateRow, 'modalities' | 'pricing'>): CatalogModelKind {
	const input = Array.isArray(row.modalities?.input) ? row.modalities.input : null;
	const output = Array.isArray(row.modalities?.output) ? row.modalities.output : null;
	if (output?.includes('embedding')) return 'embedding';
	if (output?.includes('image')) return 'image';

	for (const profile of Object.values(row.pricing ?? {}) as Array<Record<string, any> | null | undefined>) {
		switch (profile?.audio_billing_mode) {
			case 'per_second':
				if (profile.audio != null) return 'asr';
				break;
			case 'token':
				if (Array.isArray(profile.tiers) && profile.tiers.length > 0) return 'asr';
				break;
			case 'per_character':
				if (profile.audio?.price_per_character != null) return 'tts';
				break;
			default:
				break;
		}
	}

	if (output != null) {
		const onlyOutput = (modality: string) => output.length === 1 && output[0] === modality;
		if (onlyOutput('audio') && (input == null || input.every((m) => m === 'text'))) return 'tts';
		if (onlyOutput('text') && input != null && input.includes('audio') && input.every((m) => m === 'audio' || m === 'text')) {
			return 'asr';
		}
	}
	return 'llm';
}

interface ProviderModelsTemplateRow {
	provider?: string;
	models?: Array<{
		id?: string;
		label?: string;
		model_id?: string;
		operations?: string[];
	}>;
}

function loadProviderModels(
	providers: CatalogEnvelope<CatalogProviderItem>,
	models: CatalogEnvelope<CatalogModelItem>,
): CatalogEnvelope<CatalogProviderModelsItem> {
	const files = import.meta.glob<ProviderModelsTemplateRow[]>('../../catalog/provider-models/*.json', { eager: true, import: 'default' });
	const paths = Object.keys(files).sort();
	if (paths.length === 0) throw new Error(`No provider-models JSON found in ${PROVIDER_MODELS_SOURCE_DIR}`);

	const providerMap = new Map(providers.items.map((item) => [item.name, item]));
	const modelIds = new Set(models.items.map((item) => item.id));
	const seenProviders = new Set<string>();

	const items = paths.flatMap((path) => {
		const rows = files[path];
		const file = path.slice(path.lastIndexOf('/') + 1);
		if (!Array.isArray(rows)) throw new Error(`${PROVIDER_MODELS_SOURCE_DIR}/${file} must be a JSON array`);
		return rows.map((row): CatalogProviderModelsItem => {
			const provider = trimmed(row.provider);
			const matchedProvider = providerMap.get(provider);
			if (!provider || !matchedProvider) {
				throw new Error(`Unknown provider "${provider}" in ${PROVIDER_MODELS_SOURCE_DIR}/${file}`);
			}
			if (seenProviders.has(provider)) {
				throw new Error(`Duplicate provider "${provider}" in ${PROVIDER_MODELS_SOURCE_DIR}/${file}`);
			}
			seenProviders.add(provider);
			if (!Array.isArray(row.models)) {
				throw new Error(`models must be an array for "${provider}" in ${PROVIDER_MODELS_SOURCE_DIR}/${file}`);
			}
			const seenIds = new Set<string>();
			const entries = row.models.map((entry): CatalogProviderModelEntry => {
				const id = trimmed(entry?.id);
				if (!id) throw new Error(`Missing model id for "${provider}" in ${PROVIDER_MODELS_SOURCE_DIR}/${file}`);
				if (seenIds.has(id)) throw new Error(`Duplicate model id "${id}" for "${provider}" in ${PROVIDER_MODELS_SOURCE_DIR}/${file}`);
				seenIds.add(id);
				const label = entry.label != null && trimmed(entry.label) ? trimmed(entry.label) : undefined;
				const model_id = entry.model_id != null && trimmed(entry.model_id) ? trimmed(entry.model_id) : undefined;
				if (model_id && !modelIds.has(model_id)) {
					throw new Error(`Unknown model_id "${model_id}" for "${provider}" in ${PROVIDER_MODELS_SOURCE_DIR}/${file}`);
				}
				const operations = Array.isArray(entry.operations) && entry.operations.length > 0
					? entry.operations.map((op) => trimmed(op)).filter(Boolean)
					: undefined;
				return { id, ...(label ? { label } : {}), ...(model_id ? { model_id } : {}), ...(operations ? { operations } : {}) };
			});
			return {
				provider,
				vendor_key: matchedProvider.vendor_key,
				models: entries,
				source_path: `${PROVIDER_MODELS_SOURCE_DIR}/${file}`,
			};
		});
	});

	return { schema_version: SCHEMA_VERSION, catalog: 'provider-models', source_path: PROVIDER_MODELS_SOURCE_DIR, count: items.length, items };
}

const MCP_CATEGORIES = new Set<CatalogMcpCategory>(['docs', 'search', 'dev', 'design', 'productivity', 'other']);
const MCP_AUTH_TYPES = new Set<CatalogMcpAuthType>(['none', 'headers', 'query', 'oauth']);
const MCP_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

function loadMcpServers(): CatalogEnvelope<CatalogMcpServerItem> {
	const rows = mcpServerRows as Array<Omit<CatalogMcpServerItem, 'source_path'>>;
	if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${MCP_SERVERS_SOURCE_PATH} must not be empty`);

	const seenIds = new Set<string>();
	const seenSlugs = new Set<string>();
	const items = rows.map((row): CatalogMcpServerItem => {
		const id = trimmed(row.id);
		const slug = trimmed(row.slug);
		if (!MCP_SLUG_PATTERN.test(id) || id === 'builtin') throw new Error(`Invalid MCP id "${id}" in ${MCP_SERVERS_SOURCE_PATH}`);
		if (!MCP_SLUG_PATTERN.test(slug) || slug === 'builtin') throw new Error(`Invalid MCP slug "${slug}" in ${MCP_SERVERS_SOURCE_PATH}`);
		if (seenIds.has(id)) throw new Error(`Duplicate MCP id "${id}" in ${MCP_SERVERS_SOURCE_PATH}`);
		if (seenSlugs.has(slug)) throw new Error(`Duplicate MCP slug "${slug}" in ${MCP_SERVERS_SOURCE_PATH}`);
		seenIds.add(id);
		seenSlugs.add(slug);
		if (!MCP_CATEGORIES.has(row.category)) throw new Error(`Invalid MCP category "${row.category}" for "${id}"`);
		if (!isObject(row.auth) || !MCP_AUTH_TYPES.has(row.auth.type)) {
			throw new Error(`Invalid MCP auth type for "${id}" in ${MCP_SERVERS_SOURCE_PATH}`);
		}
		if (row.url !== null) {
			const url = new URL(trimmed(row.url));
			if (url.protocol !== 'https:' || url.username || url.password) {
				throw new Error(`Invalid MCP URL for "${id}" in ${MCP_SERVERS_SOURCE_PATH}`);
			}
		}
		return {
			...row,
			id,
			slug,
			source_path: MCP_SERVERS_SOURCE_PATH,
		};
	});

	return { schema_version: SCHEMA_VERSION, catalog: 'mcp-servers', source_path: MCP_SERVERS_SOURCE_PATH, count: items.length, items };
}

export const providerCatalog = loadProviders();
export const modelCatalog = loadModels();
export const providerModelsCatalog = loadProviderModels(providerCatalog, modelCatalog);
export const mcpServerCatalog = loadMcpServers();
