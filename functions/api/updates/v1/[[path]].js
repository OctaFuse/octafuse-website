import docker from '../../../../updates/docker.json';
import cloudflare from '../../../../updates/cloudflare.json';
import {
  byteLength, CATALOG_PATH, catalogBody, gatewayHasNewReleases, isVersion, RESPONSE_LIMIT, snapshotTag,
} from '../../../../src/lib/update-metadata.mjs';

const snapshots = { docker, cloudflare };
const tags = {};
const invalid = () => failure(400, 'INVALID_UPDATE_QUERY', 'Invalid update catalog query');
const syncing = () => failure(503, 'UPDATE_CATALOG_SYNC_REQUIRED', 'Publish an up-to-date website catalog first');

function failure(status, code, message, headers = {}) {
  return Response.json({ code, message }, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
}

function reply(request, body, etag, headers = {}, fresh = false) {
  const responseHeaders = {
    ...headers,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': fresh ? 'no-store, no-transform' : 'public, max-age=60, no-transform',
    ETag: etag,
  };
  const matches = request.headers.get('If-None-Match')?.split(',')
    .some((part) => ['*', etag, `W/${etag}`].includes(part.trim()));
  return !fresh && matches
    ? new Response(null, { status: 304, headers: responseHeaders })
    : new Response(body, { headers: responseHeaders });
}

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') {
    return failure(405, 'INVALID_UPDATE_QUERY', 'Only GET is supported', { Allow: 'GET' });
  }

  const url = new URL(request.url);
  const [platform, ...route] = url.pathname.slice(CATALOG_PATH.length + 1).split('/');
  if (!Object.hasOwn(snapshots, platform)) return invalid();
  const snapshot = snapshots[platform];
  const query = url.searchParams;
  if (route.length === 2 && route[0] === 'artifacts') {
    if (query.size) return invalid();
    const name = route[1];
    const version = name.slice(0, -5);
    const artifact = name.endsWith('.json') && isVersion(version) && snapshot.artifacts[version];
    if (!artifact) return failure(404, 'UPDATE_ARTIFACT_NOT_FOUND', 'Update artifact unavailable');
    return reply(request, artifact.body, `"${artifact.sha256}"`);
  }

  const latestOnly = route.length === 1 && route[0] === 'latest';
  if (!latestOnly && route.length) return invalid();
  const allowed = latestOnly ? ['fresh'] : ['fresh', 'current'];
  if ([...query.keys()].some((key) => !allowed.includes(key) || query.getAll(key).length > 1) ||
      (query.has('fresh') && query.get('fresh') !== '1') ||
      (!latestOnly && !query.has('current'))) return invalid();

  const current = query.get('current');
  const position = latestOnly ? -1 : snapshot.releases.findIndex(({ to }) => to === current);
  if (!latestOnly && (!isVersion(current) || (snapshot.releases.length && position < 0))) {
    return failure(409, 'UNSUPPORTED_UPDATE_VERSION', 'Unsupported current update version');
  }
  const latest = snapshot.releases.at(-1)?.to;
  if (!latest) return syncing();

  const fresh = query.has('fresh');
  if (fresh) {
    try {
      if (await gatewayHasNewReleases(snapshot, platform, env.GATEWAY_METADATA_READ_TOKEN)) return syncing();
    } catch {
      return failure(503, 'UPDATE_SOURCE_UNAVAILABLE', 'Unable to verify the latest official update');
    }
  }

  const releases = latestOnly ? snapshot.releases.slice(-1) : snapshot.releases.slice(position + 1);
  const body = catalogBody(snapshot, platform, url.origin, releases);
  if (byteLength(body) > RESPONSE_LIMIT) {
    return failure(409, 'UPDATE_HISTORY_UNAVAILABLE', 'Update interval exceeds the response budget');
  }
  const etag = await (tags[platform] ??= snapshotTag(snapshot, platform));
  return reply(request, body, etag, {
    'X-Update-Latest': latest,
    'X-Update-After': current ?? 'none',
  }, fresh);
}
