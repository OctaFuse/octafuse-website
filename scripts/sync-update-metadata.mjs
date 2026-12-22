import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  byteLength, gatewayArtifact, gatewayReleasePath, isCommit, parseGatewayReleases, parseSnapshot,
  PLATFORMS, releasesAfter, RESPONSE_LIMIT, SNAPSHOT_LIMIT,
} from '../src/lib/update-metadata.mjs';

const emptySnapshot = '{ "schemaVersion": 1, "releases": [], "artifacts": {} }';
const updates = new URL('../updates/', import.meta.url);
const readExisting = (file) => readFile(file, 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return null;
  throw error;
});
const remove = (file) => unlink(file).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});

async function candidate(platform, readSource, original) {
  const snapshot = await parseSnapshot(original ?? emptySnapshot, platform);
  const releases = parseGatewayReleases(readSource(gatewayReleasePath(platform)));
  const added = releasesAfter(snapshot.releases, releases);
  const artifacts = { ...snapshot.artifacts };
  let size = byteLength(JSON.stringify(snapshot));
  for (const { to } of releases) {
    const body = readSource(gatewayReleasePath(platform, to));
    if (Object.hasOwn(artifacts, to)) {
      if (artifacts[to].body !== body) throw Error(`Gateway artifact history differs for ${platform} ${to}`);
      continue;
    }
    const artifact = await gatewayArtifact(body, platform, to);
    size += byteLength(JSON.stringify(artifact));
    if (size > SNAPSHOT_LIMIT) throw Error('Update snapshot exceeds budget');
    artifacts[to] = artifact;
  }
  const latest = releases.at(-1)?.to ?? 'empty';
  if (!added.length) return { latest, count: 0 };
  const body = JSON.stringify({ schemaVersion: 1, releases, artifacts }, null, 2) + '\n';
  await parseSnapshot(body, platform);
  return { latest, count: added.length, body };
}

async function writePending(file, body) {
  const pending = await open(file, 'wx');
  try {
    await pending.writeFile(body);
    await pending.sync();
  } finally {
    await pending.close();
  }
}

async function sync(platforms, readSource, dryRun) {
  const lockPath = new URL('sync.lock', updates);
  const jobs = platforms.map((platform) => {
    const temporary = `${platform}.json.${randomUUID()}`;
    return {
      platform, file: new URL(`${platform}.json`, updates),
      pending: new URL(`${temporary}.tmp`, updates), backup: new URL(`${temporary}.backup.tmp`, updates),
    };
  });
  await mkdir(updates, { recursive: true });
  const lock = await open(lockPath, 'wx').catch((error) => {
    if (error.code === 'EEXIST') throw Error('Update sync lock already exists');
    throw error;
  });
  try {
    for (const job of jobs) {
      job.original = await readExisting(job.file);
      job.candidate = await candidate(job.platform, readSource, job.original);
    }
    const changed = jobs.filter(({ candidate }) => candidate.count);
    if (!dryRun) {
      for (const job of changed) {
        await writePending(job.pending, job.candidate.body);
        if (job.original !== null) await writePending(job.backup, job.original);
      }
      for (const job of jobs) {
        if (await readExisting(job.file) !== job.original) throw Error('Local update history changed during sync');
      }
      const replaced = [];
      try {
        for (const job of changed) {
          await rename(job.pending, job.file);
          replaced.push(job);
        }
      } catch (error) {
        for (const job of replaced) {
          try {
            if (job.original === null) await remove(job.file);
            else await rename(job.backup, job.file);
          } catch (restoreError) {
            job.keepBackup = true;
            console.error(`Could not restore ${job.platform}: ${restoreError.message}`);
          }
        }
        throw error;
      }
    }
    for (const { platform, candidate: { latest, count } } of jobs) {
      const result = count ? `${dryRun ? 'would add' : 'added'} ${count} release(s) through ${latest}` : `already at ${latest}`;
      console.log(`${platform}: ${result}`);
    }
  } finally {
    try {
      for (const job of jobs) {
        await remove(job.pending);
        if (!job.keepBackup) await remove(job.backup);
      }
    } finally {
      await lock.close();
      await remove(lockPath);
    }
  }
}

try {
  const { values } = parseArgs({
    options: {
      'gateway-dir': { type: 'string' }, 'gateway-commit': { type: 'string' },
      platform: { type: 'string' }, 'dry-run': { type: 'boolean' },
    },
  });
  if (!values['gateway-dir']) throw Error('Use --gateway-dir <Gateway checkout directory>');
  if (values.platform !== undefined && !PLATFORMS.includes(values.platform)) {
    throw Error('Use --platform docker or --platform cloudflare');
  }
  const git = (...args) => execFileSync('git', args, {
    cwd: values['gateway-dir'], maxBuffer: RESPONSE_LIMIT, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const commit = values['gateway-commit'] ?? git('rev-parse', 'HEAD').toString().trim();
  if (!isCommit(commit) || git('cat-file', '-t', commit).toString().trim() !== 'commit') {
    throw Error('A full Gateway commit SHA is required');
  }
  const readSource = (path) => {
    try {
      const buffer = git('cat-file', 'blob', `${commit}:${path}`);
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch {
      throw Error(`Cannot read Gateway file ${path} at ${commit} as UTF-8 within the size limit`);
    }
  };
  console.log(`Gateway metadata commit: ${commit}`);
  await sync(values.platform ? [values.platform] : PLATFORMS, readSource, values['dry-run']);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
