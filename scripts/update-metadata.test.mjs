import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  gatewayArtifact, gatewayHasNewReleases, parseGatewayReleases, parseSnapshot,
  releasesAfter, RESPONSE_LIMIT, sha256, snapshotTag,
} from '../src/lib/update-metadata.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const commit = 'a'.repeat(40);
const records = [
  {to:'v2.22.0', mode:'online', description:''},
  {to:'v2.22.1', mode:'offline', description:'暂停业务。\n\n人工确认。'},
  {to:'v2.22.2', mode:'online', description:'兼容修复。'},
];
const empty = () => ({schemaVersion:1, releases:[], artifacts:{}});
const source = rows => JSON.stringify({releaseSchema:1, releases:rows});
const descriptor = (platform, version) => JSON.stringify({platform, version, sourceCommit:'b'.repeat(40), automaticUpdate:'allowed'}, null, 2)+'\n';
async function snapshot(platform='cloudflare', rows=records) {
  const artifacts={};
  for(const {to} of rows) artifacts[to]=await gatewayArtifact(descriptor(platform,to),platform,to);
  return {schemaVersion:1,releases:rows,artifacts};
}
async function handler(cf, docker=empty()) {
  let body=await readFile(new URL('../functions/api/updates/v1/[[path]].js',import.meta.url),'utf8');
  body=body.replace("import docker from '../../../../updates/docker.json';",'const docker='+JSON.stringify(docker)+';')
    .replace("import cloudflare from '../../../../updates/cloudflare.json';",'const cloudflare='+JSON.stringify(cf)+';')
    .replace("'../../../../src/lib/update-metadata.mjs'",JSON.stringify(new URL('../src/lib/update-metadata.mjs',import.meta.url).href));
  return (await import('data:text/javascript;base64,'+Buffer.from(body).toString('base64'))).onRequest;
}
function mockGithub(t, files, override) {
  const calls=[];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    const url=new URL(input);calls.push({url,options});
    assert.equal(url.origin,'https://api.github.com');
    assert.equal(options.redirect,'manual');assert.equal(options.cache,'no-store');
    assert.equal(options.headers['User-Agent'],'OctaFuse-Website');
    const changed=override?.(url);if(changed)return changed;
    if(url.pathname==='/repos/OctaFuse/octafuse-gateway/commits/develop')return new Response(commit);
    assert.equal(url.searchParams.get('ref'),commit);
    const name=url.pathname.split('/contents/')[1];
    return Object.hasOwn(files,name)?new Response(files[name]):new Response('missing',{status:404});
  });
  return calls;
}
function sourceFiles(rows=records) {
  return Object.fromEntries([
    ['release/cloudflare-update.json',source(rows)],
    ...rows.map(({to})=>['release/artifacts/cloudflare/'+to+'.json',descriptor('cloudflare',to)]),
  ]);
}

test('release history is ordered, normalized, bounded and append only',()=>{
  assert.deepEqual(parseGatewayReleases(source(records)),records);
  assert.equal(parseGatewayReleases(source([{...records[0],description:'\r\n text\r\n'}]))[0].description,' text');
  for(const rows of [[records[1],records[0]],[records[0],records[0]],[{...records[0],mode:'auto'}],[{...records[0],from:'v2.21.0'}],[{...records[0],to:'v02.22.0'}],[{...records[0],description:'x'.repeat(4001)}]])assert.throws(()=>parseGatewayReleases(source(rows)));
  assert.deepEqual(releasesAfter(records.slice(0,1),records),records.slice(1));
  assert.throws(()=>releasesAfter(records,records.slice(0,1)));
  assert.throws(()=>releasesAfter(records,[{...records[0],mode:'offline'},...records.slice(1)]));
});

test('snapshot binds immutable raw artifact bytes and prefix identity',async()=>{
  const s=await snapshot();assert.deepEqual(await parseSnapshot(JSON.stringify(s),'cloudflare'),s);
  assert.equal(await snapshotTag(s,'cloudflare',1),await snapshotTag(await snapshot('cloudflare',records.slice(0,1)),'cloudflare'));
  const tampered=structuredClone(s);tampered.artifacts[records[0].to].body+=' ';
  await assert.rejects(parseSnapshot(JSON.stringify(tampered),'cloudflare'));
  delete tampered.artifacts[records[0].to];await assert.rejects(parseSnapshot(JSON.stringify(tampered),'cloudflare'));
  await assert.rejects(gatewayArtifact(descriptor('docker',records[0].to),'cloudflare',records[0].to));
  await assert.rejects(gatewayArtifact(' '.repeat(RESPONSE_LIMIT+1),'cloudflare',records[0].to));
});

test('API returns complete cross-version interval, exact bytes and cache identities',async()=>{
  const s=await snapshot(),onRequest=await handler(s);
  const get=(suffix,headers={})=>onRequest({request:new Request('https://octafuse.dev/api/updates/v1/cloudflare'+suffix,{headers}),env:{}});
  const latest=await get('/latest');assert.equal(latest.status,200);assert.equal(latest.headers.get('X-Update-Latest'),'v2.22.2');assert.equal(latest.headers.get('X-Update-After'),'none');
  assert.deepEqual((await latest.json()).releases,[records[2]]);
  const interval=await get('?current=v2.22.0');assert.deepEqual((await interval.json()).releases,records.slice(1));
  assert.equal(interval.headers.get('ETag'),latest.headers.get('ETag'));
  assert.equal((await get('?current=v2.22.0',{'If-None-Match':'W/'+latest.headers.get('ETag')})).status,304);
  const final=await get('?current=v2.22.2');assert.deepEqual(await final.json(),{releases:[],artifacts:{}});
  const artifact=await get('/artifacts/v2.22.2.json');assert.equal(await artifact.text(),s.artifacts['v2.22.2'].body);
  assert.equal(artifact.headers.get('ETag'),'"'+s.artifacts['v2.22.2'].sha256+'"');
  for(const suffix of ['', '?current=v9.0.0','?current=v2.22.0&current=v2.22.1','?current=v2.22.0&fresh=0','/latest?current=v2.22.0','/artifacts/v2.22.2.json?fresh=1'])assert.ok((await get(suffix)).status>=400,suffix);
  assert.equal((await onRequest({request:new Request('https://octafuse.dev/api/updates/v1/docker/latest'),env:{}})).status,503);
  assert.equal((await onRequest({request:new Request('https://octafuse.dev/api/updates/v1/cloudflare/latest',{method:'POST'}),env:{}})).status,405);
});

test('fresh verification pins develop once and reads descriptor from the same commit',async t=>{
  const s=await snapshot(),calls=mockGithub(t,sourceFiles());
  assert.equal(await gatewayHasNewReleases(s,'cloudflare','local-test-token'),false);
  assert.equal(calls.filter(c=>c.url.pathname.endsWith('/commits/develop')).length,1);
  assert.equal(calls.length,3);assert.ok(calls.every(c=>c.options.headers.Authorization==='Bearer local-test-token'));
  const onRequest=await handler(s),response=await onRequest({request:new Request('https://octafuse.dev/api/updates/v1/cloudflare?current=v2.22.0&fresh=1',{headers:{'If-None-Match':await snapshotTag(s,'cloudflare')}}),env:{}});
  assert.equal(response.status,200);assert.match(response.headers.get('Cache-Control'),/no-store/);
});

test('fresh API stops on unpublished data, tampering, missing descriptors and GitHub failure',async t=>{
  const s=await snapshot('cloudflare',records.slice(0,2)),onRequest=await handler(s);
  const files=sourceFiles(),calls=mockGithub(t,files);
  const get=()=>onRequest({request:new Request('https://octafuse.dev/api/updates/v1/cloudflare?current=v2.22.0&fresh=1'),env:{}});
  assert.equal((await (await get()).json()).code,'UPDATE_CATALOG_SYNC_REQUIRED');
  delete files['release/artifacts/cloudflare/v2.22.2.json'];
  assert.equal((await (await get()).json()).code,'UPDATE_SOURCE_UNAVAILABLE');
  Object.assign(files,sourceFiles());files['release/artifacts/cloudflare/v2.22.1.json']+=' ';
  assert.equal((await (await get()).json()).code,'UPDATE_SOURCE_UNAVAILABLE');
  files['release/cloudflare-update.json']=source([{...records[0],mode:'offline'},...records.slice(1)]);
  assert.equal((await (await get()).json()).code,'UPDATE_SOURCE_UNAVAILABLE');
  t.mock.method(globalThis,'fetch',async()=>new Response('rate limited',{status:403}));
  assert.equal((await (await get()).json()).code,'UPDATE_SOURCE_UNAVAILABLE');
  assert.ok(calls.length>0);
  const ordinary=await onRequest({request:new Request('https://octafuse.dev/api/updates/v1/cloudflare?current=v2.22.0'),env:{}});
  assert.equal(ordinary.status,200);
});

test('repository synchronization is idempotent and a bad platform changes neither snapshot',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'octafuse-website-updates-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const site=path.join(home,'site'),gateway=path.join(home,'gateway');
  for(const dir of ['scripts','src/lib','updates'])await mkdir(path.join(site,dir),{recursive:true});
  for(const file of ['scripts/sync-update-metadata.mjs','src/lib/update-metadata.mjs'])await cp(path.join(root,file),path.join(site,file));
  await writeFile(path.join(site,'package.json'),'{"type":"module"}');
  for(const platform of ['docker','cloudflare'])await writeFile(path.join(site,'updates',platform+'.json'),JSON.stringify(empty()));
  await mkdir(gateway);const git=(...args)=>execFileSync('git',args,{cwd:gateway,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','--quiet');
  async function publish(cfRows=records.slice(0,1),dockerRows=records.slice(0,1)){
    for(const [platform,rows] of [['cloudflare',cfRows],['docker',dockerRows]]){
      await mkdir(path.join(gateway,'release/artifacts',platform),{recursive:true});
      await writeFile(path.join(gateway,'release',platform+'-update.json'),source(rows));
      for(const {to} of rows)await writeFile(path.join(gateway,'release/artifacts',platform,to+'.json'),descriptor(platform,to));
    }
    git('add','.');const tree=git('write-tree');
    return git('-c','user.name=Local Test','-c','user.email=test@example.test','commit-tree',tree,'-m','synthetic local metadata');
  }
  const run=(sha,...extra)=>spawnSync(process.execPath,[path.join(site,'scripts/sync-update-metadata.mjs'),'--gateway-dir',gateway,'--gateway-commit',sha,...extra],{encoding:'utf8',windowsHide:true});
  const read=()=>Promise.all(['docker','cloudflare'].map(p=>readFile(path.join(site,'updates',p+'.json'),'utf8')));
  let sha=await publish();assert.equal(run(sha,'--dry-run').status,0);assert.deepEqual((await read()).map(JSON.parse).map(x=>x.releases.length),[0,0]);
  assert.equal(run(sha).status,0);const baseline=await read();assert.equal(run(sha).status,0);assert.deepEqual(await read(),baseline);
  sha=await publish(records);assert.equal(run(sha).status,0);const full=await read();
  assert.deepEqual(JSON.parse(full[1]).releases,records);assert.equal(full[0],baseline[0]);
  const latestFile=path.join(gateway,'release/artifacts/cloudflare/v2.22.2.json');await writeFile(latestFile,'bad uncommitted content');
  assert.equal(run(sha).status,0);assert.deepEqual(await read(),full,'reads committed blobs, not working files');
  sha=await publish(records,[records[0],{...records[1],description:'new docker'}]);
  await rm(latestFile);git('add','.');sha=git('-c','user.name=Local Test','-c','user.email=test@example.test','commit-tree',git('write-tree'),'-m','missing descriptor');
  assert.notEqual(run(sha).status,0);assert.deepEqual(await read(),full,'no partial Docker write before Cloudflare fails');
  sha=await publish([{...records[0],mode:'offline'},...records.slice(1)]);
  assert.notEqual(run(sha).status,0);assert.deepEqual(await read(),full);
  await writeFile(path.join(site,'updates/sync.lock'),'held');assert.notEqual(run(sha).status,0);
  assert.equal(await readFile(path.join(site,'updates/sync.lock'),'utf8'),'held');
});

test('workflow and routing contract keep Gateway develop separate from website main',async()=>{
  const workflow=await readFile(new URL('../.github/workflows/sync-updates.yml',import.meta.url),'utf8');
  assert.match(workflow,/if: github.ref == 'refs\/heads\/main'/);
  assert.match(workflow,/repository: OctaFuse\/octafuse-gateway\s+ref: develop/);
  assert.match(workflow,/workflow_dispatch:/);assert.match(workflow,/17 \*\/6 \* \* \*/);
  const routes=JSON.parse(await readFile(new URL('../public/_routes.json',import.meta.url),'utf8'));
  assert.deepEqual(routes.include,['/api/updates/v1/*']);
});
