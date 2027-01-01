#!/usr/bin/env node
/** Validate the actual build: routes, fragments, assets, language pairs and public catalog contracts. */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import reference from '../src/config/gateway-reference.json' with { type: 'json' };
import version from '../src/config/gateway-version.json' with { type: 'json' };

const { source, ref, commit } = version;
const base = `https://github.com/${source}/blob/`;
const root = process.cwd();
const dist = join(root, 'dist');
const errors = [];
const reviewed = [];
const read = (path) => readFileSync(path, 'utf8');
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
}
function decode(value) {
  return value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function target(pathname) {
  const path = decodeURIComponent(pathname);
  if (path === '/') return join(dist, 'zh/index.html');
  const direct = join(dist, path);
  if (existsSync(direct) && !path.endsWith('/')) {
    // A directory without a trailing slash is resolved below.
    try { readFileSync(direct); return direct; } catch { /* directory */ }
  }
  return join(direct, 'index.html');
}
if (!existsSync(dist)) throw new Error('Run npm run build before checking the site.');
const htmlFiles = files(dist).filter((path) => path.endsWith('.html') && !path.includes('/pagefind/'));
for (const path of htmlFiles) {
  const html = read(path);
  const route = '/' + path.slice(dist.length + 1).replace(/index\.html$/, '');
  if (path.endsWith('/404.html')) continue;
  const h1 = [...html.matchAll(/<h1(?:\s|>)/g)].length;
  if (h1 !== 1 && !(route === '/' && html.includes('http-equiv="refresh"'))) errors.push(`${route}: expected one h1, found ${h1}`);
  if (html.includes('This content is not available in your language yet')) errors.push(`${route}: locale fallback`);
  if (/<blockquote\b[^>]*>\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(html)) {
    errors.push(`${route}: unrendered alert marker, use Starlight Aside`);
  }
  const home = /^\/(zh|en)\/$/.exec(route);
  const demo = html.match(/<svg\b[^>]*class="of-map"[^>]*>/)?.[0];
  if (home && !demo?.includes(`lang="${home[1]}"`)) errors.push(`${route}: missing localized gateway animation`);
  if (!home && demo) errors.push(`${route}: gateway animation outside the homepage`);
  const currentGuide = /^\/(zh|en)\/docs\//.test(route) && !route.endsWith('/deploy/upgrades/');
  let links = 0;
  let images = 0;
  for (const match of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const [, attr, raw] = match;
    const value = decode(raw);
    if (!value || /^(data:|mailto:|tel:|javascript:)/.test(value)) continue;
    const url = new URL(value, 'https://octafuse.dev' + route);
    if (currentGuide && value.startsWith(base)) {
      const [tag, directory] = value.slice(base.length).split('/');
      if ((directory === 'docs' || directory === 'examples' || directory === 'cloudflare-worker') && tag !== ref) {
        errors.push(`${route}: expected Gateway ${ref} in ${value}`);
      }
    }
    if (url.origin !== 'https://octafuse.dev') continue;
    const destination = target(url.pathname);
    if (!existsSync(destination)) { errors.push(`${route}: missing ${attr} ${value}`); continue; }
    if (attr === 'src') images++; else links++;
    if (url.hash && destination.endsWith('.html')) {
      const id = decodeURIComponent(url.hash.slice(1));
      if (id && ![...read(destination).matchAll(/\sid="([^"]*)"/g)].some((x) => decode(x[1]) === id)) errors.push(`${route}: missing fragment ${value}`);
    }
  }
  reviewed.push({ path: route, h1, links, images });
}
const docs = join(root, 'src/content/docs');
const pairs = files(join(docs, 'zh')).filter((x) => x.endsWith('.mdx')).map((x) => x.slice(join(docs, 'zh').length));
const en = new Set(files(join(docs, 'en')).filter((x) => x.endsWith('.mdx')).map((x) => x.slice(join(docs, 'en').length)));
for (const path of pairs) {
  if (!en.delete(path)) errors.push(`Missing English page: ${path}`);
}
for (const path of en) errors.push(`Missing Chinese page: ${path}`);
// This check runs on the built site without a Gateway checkout.
const referenceItems = reference.sections.flatMap(({ items }) => items);
for (const lang of ['zh', 'en']) {
  const page = read(join(dist, lang, 'docs/github-reference/index.html'));
  if (!page.includes(`/commit/${commit}`)) errors.push(`${lang}: wrong Gateway commit`);
  for (const item of referenceItems) {
    if (!item.label[lang] || !item.description[lang] || !page.includes(`href="${base}${ref}/${item.path}"`)) {
      errors.push(`${lang}: missing Gateway reference ${item.path}`);
    }
  }
}

const modelTemplateDir = join(root, 'catalog/models');
const modelTemplateRows = readdirSync(modelTemplateDir)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .flatMap((file) => JSON.parse(read(join(modelTemplateDir, file))));
const modelTemplateIds = modelTemplateRows.map((row) => row.id);
const modelRetiredById = new Map(
  modelTemplateRows
    .filter((row) => typeof row.retired === 'string' && row.retired.trim())
    .map((row) => [row.id, row.retired.trim()]),
);
const today = new Date().toISOString().slice(0, 10);
const providerTemplates = JSON.parse(read(join(root, 'catalog/providers.json')));
const mcpServerTemplates = JSON.parse(read(join(root, 'catalog/mcp-servers.json')));
const providerTemplateDir = join(root, 'catalog/provider-models');
const providerModelRows = readdirSync(providerTemplateDir)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .flatMap((file) => JSON.parse(read(join(providerTemplateDir, file))));
const providerModelIds = providerModelRows.map((row) => row.provider.trim());
const modelTemplateIdSet = new Set(modelTemplateIds);
const providerNames = new Set(providerTemplates.map((row) => row.name.trim()));
const vendorKeys = new Set(JSON.parse(read(join(root, 'catalog/vendors.json'))).map((row) => row.key));
const modelKinds = new Set(['llm', 'image', 'asr', 'tts', 'embedding']);
const expected = {
  models: { count: modelTemplateIds.length, ids: modelTemplateIds, key: (item) => item.id },
  providers: { count: providerTemplates.length, ids: providerTemplates.map((row) => row.name.trim()), key: (item) => item.name },
  'provider-models': { count: providerModelIds.length, ids: providerModelIds, key: (item) => item.provider },
  'mcp-servers': { count: mcpServerTemplates.length, ids: mcpServerTemplates.map((row) => row.id.trim()), key: (item) => item.id },
};
for (const name of ['models', 'providers', 'provider-models', 'mcp-servers']) {
  const aliases = {};
  for (const alias of [`api/catalog/${name}`, `catalog/${name}.json`]) {
    if (!existsSync(join(dist, alias))) { errors.push(`Missing public JSON alias: ${alias}`); continue; }
    aliases[alias] = JSON.parse(read(join(dist, alias)));
  }
  const [first, ...rest] = Object.values(aliases);
  for (const other of rest) if (JSON.stringify(other) !== JSON.stringify(first)) errors.push(`Catalog aliases differ: ${name}`);
  if (!first) continue;
  const want = expected[name];
  if (first.catalog !== name) errors.push(`Catalog envelope name mismatch: ${name}`);
  if (first.count !== first.items.length || first.count !== want.count) errors.push(`Catalog count mismatch: ${name} (${first.count}/${first.items.length}, templates ${want.count})`);
  if (JSON.stringify(first.items.map(want.key)) !== JSON.stringify(want.ids)) errors.push(`Catalog items differ from catalog/ templates: ${name}`);
  if (name === 'models') for (const item of first.items) {
    if (!modelKinds.has(item.kind)) errors.push(`Unknown model kind: ${item.id}`);
    if (!vendorKeys.has(item.vendor)) errors.push(`Model vendor missing from catalog/vendors.json: ${item.id} (${item.vendor})`);
  }
  if (name === 'providers') for (const [index, item] of first.items.entries()) {
    const template = providerTemplates[index];
    if (Object.keys(item.endpoints).some((protocol) => !item.protocols.includes(protocol))) errors.push(`Omitted provider protocol: ${item.name}`);
    if (!isDeepStrictEqual(item.custom_params, template?.custom_params)) errors.push(`Provider custom_params differ from template: ${item.name}`);
    if (item.category !== template?.category) errors.push(`Provider category differs from template: ${item.name}`);
    if (item.plan !== template?.plan) errors.push(`Provider plan differs from template: ${item.name}`);
    const expectedIconKey = typeof template?.icon_key === 'string' && template.icon_key.trim() ? template.icon_key.trim() : undefined;
    if (item.icon_key !== expectedIconKey) errors.push(`Provider icon_key differs from template: ${item.name}`);
  }
  if (name === 'provider-models') for (const item of first.items) {
    if (!providerNames.has(item.provider)) errors.push(`Unknown provider in provider-models: ${item.provider}`);
    for (const entry of item.models) {
      if (entry.model_id && !modelTemplateIdSet.has(entry.model_id)) errors.push(`Unknown model_id in provider-models (${item.provider}): ${entry.model_id}`);
      const retired = entry.model_id ? modelRetiredById.get(entry.model_id) : undefined;
      if (retired && retired <= today) errors.push(`Retired model_id in provider-models (${item.provider}): ${entry.model_id} (retired ${retired})`);
    }
  }
}
const report = { pages: reviewed.length, languagePairs: pairs.length, errors, reviewed };
const output = process.argv.indexOf('--report');
if (output >= 0) writeFileSync(resolve(process.argv[output + 1]), JSON.stringify(report, null, 2) + '\n');
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log(`Verified ${reviewed.length} HTML pages, ${pairs.length} language pairs, internal links/fragments/assets and 8 catalog JSON aliases.`);
