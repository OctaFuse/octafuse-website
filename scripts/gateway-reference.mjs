#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import reference from '../src/config/gateway-reference.json' with { type: 'json' };
import version from '../src/config/gateway-version.json' with { type: 'json' };

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { 'gateway-dir': { type: 'string' } },
});
const [action, target] = positionals;
const isSet = action === 'set' && positionals.length === 2;
const isCheck = action === 'check' && positionals.length === 1;
if (!isSet && !isCheck) {
	throw new Error('Use npm run check:gateway-reference or npm run set:gateway-version -- vX.Y.Z');
}
const ref = target ?? version.ref;
const local = resolve(values['gateway-dir'] ?? '../octafuse-gateway');
const indexPaths = reference.sections.flatMap(({ items }) => items.map(({ path }) => path));
const paths = new Map([[ref, new Set(indexPaths)]]);
const prefix = `https://github.com/${version.source}/blob/`;

// Older migration links must resolve in their own releases.
for (const lang of ['zh', 'en']) {
	const root = `src/content/docs/${lang}/docs`;
	for (const file of readdirSync(root, { recursive: true })) {
		if (!file.endsWith('.mdx')) continue;
		const text = readFileSync(join(root, file), 'utf8');
		for (const match of text.matchAll(/(?:\]\(|href=["'])(https:\/\/[^)"'#?\s]+)/g)) {
			if (!match[1].startsWith(prefix)) continue;
			const [tag, ...parts] = match[1].slice(prefix.length).split('/');
			if (!paths.has(tag)) paths.set(tag, new Set());
			paths.get(tag).add(decodeURIComponent(parts.join('/')));
		}
	}
}

function git(dir, ...args) {
	return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
}

// Read Git objects directly, without checking out the tag or using uncommitted files.
const remote = !existsSync(local);
if (remote && values['gateway-dir'] !== undefined) throw new Error(`Missing Gateway repository: ${local}`);
const dir = remote ? mkdtempSync(join(tmpdir(), 'octafuse-gateway-')) : local;
try {
	if (remote) git(dir, 'init', '--quiet', '--bare');
	let commit;
	for (const [tag, files] of paths) {
		if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Expected a release tag, got ${tag}`);
		const tagRef = `refs/tags/${tag}`;
		if (remote) git(dir, 'fetch', '--quiet', '--depth=1', `https://github.com/${version.source}.git`, `${tagRef}:${tagRef}`);
		const sha = git(dir, 'rev-parse', '--verify', `${tagRef}^{commit}`);
		if (tag === ref) commit = sha;
		const tree = new Set(git(dir, 'ls-tree', '-rz', '--name-only', sha).split('\0'));
		const missing = [...files].filter((file) => !tree.has(file));
		if (missing.length) throw new Error(`Missing in ${tag}:\n${missing.join('\n')}`);
	}
	if (ref === version.ref && commit !== version.commit) {
		throw new Error(`${ref} resolves to ${commit}, expected ${version.commit}. Verify the release tag.`);
	}
	if (isSet && ref !== version.ref) {
		writeFileSync('src/config/gateway-version.json', JSON.stringify({ source: version.source, ref, commit }, null, 2) + '\n');
	}
	console.log(`Verified Gateway ${ref} (${commit}) and document paths for ${[...paths.keys()].join(', ')}.`);
} finally {
	if (remote) rmSync(dir, { recursive: true, force: true });
}
