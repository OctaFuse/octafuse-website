import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  CATALOG_PATH, fetchMetadata, parseSnapshot, PLATFORMS, PRODUCTION_ORIGIN, readMetadata, SNAPSHOT_LIMIT, snapshotTag,
} from '../src/lib/update-metadata.mjs';

const root = new URL('../', import.meta.url);
const git = (...args) => execFileSync('git', args, {
  cwd: fileURLToPath(root), encoding: 'utf8', maxBuffer: SNAPSHOT_LIMIT, stdio: ['ignore', 'pipe', 'pipe'],
});

async function checkHistory(snapshot, platform, path, base) {
  if (!git('ls-tree', base, '--', path)) return;
  const before = await parseSnapshot(git('show', `${base}:${path}`), platform);
  const length = before.releases.length;
  if (snapshot.releases.length < length ||
      await snapshotTag(snapshot, platform, length) !== await snapshotTag(before, platform)) {
    throw Error(`${platform}: update history differs from ${base}`);
  }
}

async function checkPublished(snapshot, platform) {
  const response = await fetchMetadata(`${PRODUCTION_ORIGIN}${CATALOG_PATH}/${platform}/latest`);
  // Before the first Functions deployment the path is served by the static site's 404 page.
  if (response.status === 404 && response.headers.get('Content-Type')?.includes('text/html')) {
    await response.body?.cancel();
    return;
  }
  const body = JSON.parse(await readMetadata(response));
  if (response.status === 503 && body?.code === 'UPDATE_CATALOG_SYNC_REQUIRED') return;
  if (!response.ok) throw Error(`${platform}: production update catalog returned HTTP ${response.status}`);
  const latest = response.headers.get('X-Update-Latest');
  const position = snapshot.releases.findIndex(({ to }) => to === latest);
  if (position < 0 || body?.releases?.length !== 1 || body.releases[0]?.to !== latest ||
      response.headers.get('X-Update-After') !== 'none' ||
      response.headers.get('ETag') !== await snapshotTag(snapshot, platform, position + 1)) {
    throw Error(`${platform}: local update history does not include the published snapshot`);
  }
}

try {
  const { values } = parseArgs({
    options: { base: { type: 'string', default: 'HEAD' }, published: { type: 'boolean' } },
  });
  const base = git('rev-parse', '--verify', '--end-of-options', `${values.base}^{commit}`).trim();
  const published = values.published || (process.env.CF_PAGES === '1' && process.env.CF_PAGES_BRANCH === 'main');
  for (const platform of PLATFORMS) {
    const path = `updates/${platform}.json`;
    const snapshot = await parseSnapshot(await readFile(new URL(path, root), 'utf8'), platform);
    await checkHistory(snapshot, platform, path, base);
    if (published) await checkPublished(snapshot, platform);
    console.log(`${platform}: ${snapshot.releases.length} release(s), latest ${snapshot.releases.at(-1)?.to ?? 'not published'}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
