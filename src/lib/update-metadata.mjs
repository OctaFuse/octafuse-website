export const PLATFORMS = ['docker', 'cloudflare'];
export const GATEWAY_REPOSITORY = 'OctaFuse/octafuse-gateway';
export const GATEWAY_BRANCH = 'develop';
export const CATALOG_PATH = '/api/updates/v1';
export const PRODUCTION_ORIGIN = 'https://octafuse.dev';
export const RESPONSE_LIMIT = 1024 * 1024;
export const SNAPSHOT_LIMIT = 16 * RESPONSE_LIMIT;

const encoder = new TextEncoder();
const digestPattern = /^[a-f0-9]{64}$/;
export const isCommit = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const byteLength = (value) => encoder.encode(value).byteLength;
export const isVersion = (value) => typeof value === 'string' && value.length <= 64 &&
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value);

export async function sha256(value) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function compareVersions(left, right) {
  const parts = (version) => version.slice(1).split('.').map(BigInt);
  const a = parts(left), b = parts(right);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function parseReleases(value) {
  if (!Array.isArray(value) || value.length > 2048) throw Error('Invalid update release inventory');
  let previous;
  return value.map((row) => {
    if (!object(row) || Object.keys(row).sort().join(',') !== 'description,mode,to' ||
        !isVersion(row.to) || (previous && compareVersions(row.to, previous) <= 0) ||
        !['online', 'offline'].includes(row.mode) || typeof row.description !== 'string' ||
        row.description.length > 4000 || byteLength(row.description) > 16384) {
      throw Error('Invalid or unordered update record');
    }
    previous = row.to;
    const description = row.description.replace(/\r\n?/g, '\n').replace(/^(?:[^\S\n]*\n)+|(?:\n[^\S\n]*)+$/g, '');
    return { to: row.to, mode: row.mode, description };
  });
}

export function gatewayReleasePath(platform, version) {
  if (!PLATFORMS.includes(platform) || (version !== undefined && !isVersion(version))) {
    throw Error('Invalid Gateway release path');
  }
  return version === undefined ? `release/${platform}-update.json` : `release/artifacts/${platform}/${version}.json`;
}

export function parseGatewayReleases(body) {
  if (byteLength(body) > RESPONSE_LIMIT) throw Error('Gateway release file exceeds budget');
  const file = JSON.parse(body);
  if (!object(file) || Object.keys(file).sort().join(',') !== 'releaseSchema,releases' || file.releaseSchema !== 1) {
    throw Error('Invalid Gateway release file format');
  }
  return parseReleases(file.releases);
}

export function releasesAfter(published, source) {
  if (source.length < published.length || published.some(({ to, mode, description }, index) =>
    source[index].to !== to || source[index].mode !== mode || source[index].description !== description)) {
    throw Error('Gateway release history differs from the website snapshot');
  }
  return source.slice(published.length);
}

function artifactInventory(artifacts, releases) {
  if (!object(artifacts) || Object.keys(artifacts).length !== releases.length ||
      releases.some(({ to }) => !Object.hasOwn(artifacts, to))) {
    throw Error('Artifact inventory does not match update records');
  }
}

function checkArtifactBody(body, platform, version) {
  if (byteLength(body) > RESPONSE_LIMIT) throw Error(`Artifact descriptor exceeds budget for ${version}`);
  const artifact = JSON.parse(body);
  if (artifact?.platform !== platform || artifact.version !== version || !isCommit(artifact.sourceCommit) ||
      !['allowed', 'manual'].includes(artifact.automaticUpdate)) {
    throw Error(`Artifact identity does not match ${platform} ${version}`);
  }
}

export async function gatewayArtifact(body, platform, version) {
  checkArtifactBody(body, platform, version);
  return { body, sha256: await sha256(body) };
}

export async function validateArtifact(entry, platform, version) {
  if (!object(entry) || Object.keys(entry).sort().join(',') !== 'body,sha256' ||
      typeof entry.body !== 'string' ||
      typeof entry.sha256 !== 'string' || !digestPattern.test(entry.sha256)) {
    throw Error(`Invalid artifact descriptor for ${version}`);
  }
  checkArtifactBody(entry.body, platform, version);
  if (await sha256(entry.body) !== entry.sha256) {
    throw Error(`Artifact digest does not match ${platform} ${version}`);
  }
}

export async function parseSnapshot(body, platform) {
  if (byteLength(body) > SNAPSHOT_LIMIT) throw Error('Update snapshot exceeds budget');
  const snapshot = JSON.parse(body);
  if (!object(snapshot) || Object.keys(snapshot).sort().join(',') !== 'artifacts,releases,schemaVersion' ||
      snapshot.schemaVersion !== 1) throw Error('Invalid update snapshot format');
  const releases = parseReleases(snapshot.releases);
  const { artifacts } = snapshot;
  artifactInventory(artifacts, releases);
  for (const [index, { to, description }] of releases.entries()) {
    if (description !== snapshot.releases[index].description) throw Error(`Description is not normalized for ${to}`);
    await validateArtifact(artifacts[to], platform, to);
  }
  if (byteLength(catalogBody(snapshot, platform, PRODUCTION_ORIGIN, releases)) > RESPONSE_LIMIT) {
    throw Error('Update catalog response exceeds budget');
  }
  return { ...snapshot, releases };
}

export async function snapshotTag(snapshot, platform, count = snapshot.releases.length) {
  const entries = snapshot.releases.slice(0, count).map(({ to, mode, description }) =>
    [to, mode, description, snapshot.artifacts[to].sha256]);
  return `"${await sha256(JSON.stringify([snapshot.schemaVersion, platform, entries]))}"`;
}

export function catalogBody(snapshot, platform, origin, releases) {
  const artifacts = Object.fromEntries(releases.map(({ to }) => [to, {
    url: `${origin}${CATALOG_PATH}/${platform}/artifacts/${to}.json`,
    sha256: snapshot.artifacts[to].sha256,
  }]));
  return JSON.stringify({ releases, artifacts });
}

export function fetchMetadata(url, { signal = AbortSignal.timeout(5000), headers } = {}) {
  return fetch(url, { redirect: 'manual', cache: 'no-store', signal, headers });
}

export async function readMetadata(response) {
  if (!response.body) throw Error('Missing update metadata body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > RESPONSE_LIMIT) throw Error('Update metadata response exceeds budget');
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function gatewayHasNewReleases(snapshot, platform, token) {
  const releasePath = gatewayReleasePath(platform);
  const signal = AbortSignal.timeout(5000);
  const repository = `https://api.github.com/repos/${GATEWAY_REPOSITORY}`;
  const headers = { 'User-Agent': 'OctaFuse-Website' };
  if (token) headers.Authorization = `Bearer ${token}`;

  async function read(path, accept) {
    signal.throwIfAborted();
    const response = await fetchMetadata(repository + path, {
      signal, headers: { ...headers, Accept: accept },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error(`Gateway repository returned HTTP ${response.status}`);
    }
    return readMetadata(response);
  }

  const commit = (await read(`/commits/${GATEWAY_BRANCH}`, 'application/vnd.github.sha')).trim();
  if (!isCommit(commit)) throw Error('Invalid Gateway repository commit');
  const readFile = (path) => read(`/contents/${path}?ref=${commit}`, 'application/vnd.github.raw+json');
  const releases = parseGatewayReleases(await readFile(releasePath));
  const added = releasesAfter(snapshot.releases, releases);
  const latest = snapshot.releases.at(-1)?.to;
  if (latest) {
    const body = await readFile(gatewayReleasePath(platform, latest));
    if ((await gatewayArtifact(body, platform, latest)).sha256 !== snapshot.artifacts[latest].sha256) {
      throw Error('The latest website artifact differs from the Gateway repository');
    }
  }
  for (let i = 0; i < added.length; i += 8) {
    await Promise.all(added.slice(i, i + 8).map(async ({ to }) => {
      checkArtifactBody(await readFile(gatewayReleasePath(platform, to)), platform, to);
    }));
  }
  signal.throwIfAborted();
  return added.length > 0;
}
