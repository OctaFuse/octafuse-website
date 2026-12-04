/**
 * 公开目录的唯一加载入口。
 *
 * 数据只在仓库根目录的 `catalog/` 维护：
 * - `catalog/providers.json`：供应商导入模板
 * - `catalog/models/*.json`：模型模板，按厂商和模型类型拆分
 * - `catalog/vendors.json`：厂商 key 与显示名
 *
 * 这里在构建时读取并补齐派生字段（`vendor_label`、`kind`、`source_path`、`count`），
 * 页面和 `/api/catalog/*` 接口共用同一份结果，不再生成并提交中间文件。
 */
import providerRows from '../../catalog/providers.json';
import vendorRows from '../../catalog/vendors.json';

export type CatalogModelKind = 'llm' | 'image' | 'asr' | 'tts' | 'embedding';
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
	vendor_label: string;
	i18n: Record<string, { name: string; description: string }>;
	links: Record<string, string>;
	protocols: string[];
	endpoints: Record<string, unknown>;
	description: string | null;
	source_path: string;
}

export interface CatalogEnvelope<T> {
	schema_version: number;
	catalog: 'models' | 'providers';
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
	description?: string | null;
	endpoints?: Record<string, unknown>;
	catalog?: { i18n?: CatalogProviderItem['i18n']; links?: CatalogProviderItem['links'] };
}

const SCHEMA_VERSION = 2;
export const MODEL_SOURCE_DIR = 'catalog/models';
export const PROVIDER_SOURCE_PATH = 'catalog/providers.json';

const vendorLabels = new Map((vendorRows as Array<{ key: string; label: string }>).map((row) => [row.key, row.label]));

function trimmed(value: unknown): string {
	return String(value ?? '').trim();
}

function loadProviders(): CatalogEnvelope<CatalogProviderItem> {
	const rows = providerRows as ProviderTemplateRow[];
	if (rows.length === 0) throw new Error(`${PROVIDER_SOURCE_PATH} must not be empty`);

	const items = rows.map((row, index): CatalogProviderItem => {
		const name = trimmed(row.name);
		const vendorKey = trimmed(row.vendor_key ?? 'other') || 'other';
		const description = row.description != null && trimmed(row.description) ? trimmed(row.description) : null;
		return {
			catalog_key: String(index),
			name,
			vendor_key: vendorKey,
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

export const providerCatalog = loadProviders();
export const modelCatalog = loadModels();
