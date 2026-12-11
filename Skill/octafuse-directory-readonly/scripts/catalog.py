#!/usr/bin/env python3
"""OctaFuse directory: validated snapshots and exact local queries."""
from __future__ import annotations
from collections import Counter
from datetime import datetime
import json
import re
import sys
sys.dont_write_bytecode = True
import time
import uuid

import _common as C

PATHS = {'models': '/api/catalog/models', 'providers': '/api/catalog/providers',
         'models-by-vendor': '/api/catalog/models-by-vendor/{vendor}'}
DEFAULT_FIELDS = {'models': ['id', 'vendor', 'kind', 'pricing', 'source_path'],
                  'providers': ['name', 'vendor_key', 'protocols', 'source_path']}
REQUIRED = {'models': ['id', 'vendor', 'kind', 'source_path'],
            'providers': ['name', 'vendor_key', 'source_path']}
KNOWN = {'models': set(REQUIRED['models'] + ['display_name', 'vendor_label', 'context_window', 'max_tokens',
    'released', 'retired', 'suggested_provider_model_name', 'modalities', 'pricing', 'description', 'i18n']),
    'providers': set(REQUIRED['providers'] + ['vendor_label', 'endpoints', 'protocols', 'description', 'i18n', 'links', 'catalog_key'])}


def validate(envelope, dataset, vendor=''):
    typ = 'providers' if dataset == 'providers' else 'models'
    C.require(isinstance(envelope, dict), 'Catalog envelope must be an object.')
    C.require(set(['schema_version', 'catalog', 'source_path', 'count', 'items']) <= envelope.keys(), 'Catalog envelope fields missing.')
    C.require(type(envelope['schema_version']) is int and envelope['schema_version'] == 2,
              'Unsupported catalog schema version.', 'unsupported_schema')
    C.require(envelope['catalog'] == typ and envelope['source_path'] == ('catalog/providers.json' if typ == 'providers' else 'catalog/models'),
              'Catalog identity or source_path mismatch.')
    items = envelope['items']
    C.require(isinstance(items, list) and len(items) > 0, 'Catalog items must be a non-empty array.')
    C.require(type(envelope['count']) is int and envelope['count'] == len(items), 'Catalog count mismatch.')
    seen, unknown = set(), set()
    for i, row in enumerate(items):
        C.require(isinstance(row, dict), 'Catalog item must be an object.')
        for key in REQUIRED[typ]:
            C.require(isinstance(row.get(key), str) and bool(row[key].strip()), f'Catalog item {i} missing non-empty {key}.')
        pk = row['name' if typ == 'providers' else 'id']
        C.require(pk not in seen, 'Duplicate catalog primary key.'); seen.add(pk)
        try:
            C.catalog_path(row['source_path'], allow_root=False)
        except C.Failure as exc:
            raise C.Failure(3, 'invalid_data', 'Invalid source catalog path.') from exc
        for field in ['description', 'vendor_label'] + (['display_name', 'released', 'retired'] if typ == 'models' else ['catalog_key']):
            C.require(row.get(field) is None or isinstance(row[field], str), f'Invalid {field}.')
        if typ == 'models':
            suggested = row.get('suggested_provider_model_name')
            C.require(suggested is None or isinstance(suggested, dict) and all(isinstance(x, str) for x in suggested.values()),
                      'Invalid suggested_provider_model_name mapping.')
            if vendor:
                C.require(row['vendor'] == vendor, 'Grouped response contains another vendor.')
            for field in ['context_window', 'max_tokens']:
                if row.get(field) is not None:
                    C.require(type(row[field]) is int and row[field] >= 0, f'Invalid {field}.')
            for field in ['pricing', 'modalities', 'i18n']:
                C.require(row.get(field) is None or isinstance(row[field], dict), f'Invalid {field}.')
            for field in ['input', 'output']:
                value = (row.get('modalities') or {}).get(field)
                C.require(value is None or isinstance(value, list) and all(isinstance(x, str) for x in value),
                          f'Invalid modalities.{field}.')
            for currency, value in (row.get('pricing') or {}).items():
                C.require(value is None or isinstance(value, dict), f'Invalid pricing.{currency}.')
                if isinstance(value, dict):
                    for field in ['tiers', 'schedule']:
                        entries = value.get(field)
                        C.require(entries is None or isinstance(entries, list) and all(isinstance(x, dict) for x in entries),
                                  f'Invalid pricing.{currency}.{field}.')
        else:
            C.require(row.get('protocols') is None or isinstance(row['protocols'], list)
                      and all(isinstance(p, str) for p in row['protocols']), 'Invalid protocols.')
            for field in ['endpoints', 'links', 'i18n']:
                C.require(row.get(field) is None or isinstance(row[field], dict), f'Invalid {field}.')
        unknown.update(set(row) - KNOWN[typ])
    return sorted(unknown)


def identity(dataset, vendor=''):
    if dataset == 'models-by-vendor':
        C.vendor_value(vendor)
    else:
        C.require(not vendor, 'Vendor positional argument only applies to grouped fetch.', 'invalid_arguments', 1)
    return C.digest((C.CATALOG + PATHS[dataset].format(vendor=vendor) + '|schema2').encode())


def load(task, dataset, vendor='', snapshot=None):
    key = identity(dataset, vendor)
    meta = task.state['snapshots'].get(key)
    if meta is not None:
        C.require(isinstance(meta, dict) and meta.get('url') == C.CATALOG + PATHS[dataset].format(vendor=vendor)
                  and meta.get('dataset') == dataset and meta.get('vendor') == vendor
                  and isinstance(meta.get('snapshot_id'), str) and isinstance(meta.get('fetched_at'), str)
                  and isinstance(meta.get('request'), dict) and meta['request'].get('status') == 200,
                  'Invalid snapshot metadata.')
        req = meta['request']
        C.require(req.get('method') == 'GET' and req.get('url') == meta['url']
                  and type(req.get('status')) is int and req['status'] == 200
                  and isinstance(req.get('content_type'), str)
                  and req['content_type'].split(';')[0].strip().lower() == 'application/json'
                  and isinstance(req.get('content_sha256'), str)
                  and bool(re.fullmatch('[0-9a-f]{64}', req['content_sha256']))
                  and req['content_sha256'] == meta.get('content_sha256')
                  and type(req.get('received_bytes')) is int and 0 < req['received_bytes'] <= C.MAX_BODY
                  and type(req.get('attempt')) is int and 1 <= req['attempt'] <= 4
                  and req.get('dispatched', True) is True,
                  'Invalid snapshot request evidence.')
        try:
            start, finish = (datetime.fromisoformat(req[x]) for x in ['started_at', 'finished_at'])
            C.require(start.tzinfo is not None and finish.tzinfo is not None and start <= finish,
                      'Invalid snapshot request timestamps.')
        except (KeyError, ValueError, TypeError) as exc:
            raise C.Failure(3, 'invalid_data', 'Invalid snapshot request timestamps.') from exc
        C.require(bool(re.fullmatch('[0-9a-f]{32}', meta['snapshot_id'])), 'Invalid snapshot identity.')
    if snapshot is not None:
        C.require(isinstance(snapshot, str) and bool(snapshot), 'Snapshot ID must not be empty.', 'invalid_arguments', 1)
        C.require(meta is not None and meta['snapshot_id'] == snapshot, 'Snapshot does not match requested scope.', 'snapshot_scope', 2)
    if meta is not None:
        filename = 'snapshot-' + key + '.json'
        path = task.file(filename)
        C.require(path.exists(), 'Snapshot file missing.', 'snapshot_missing', 2)
        body = task.read_file(path)
        C.require(C.digest(body) == meta.get('content_sha256') and len(body) == req['received_bytes'], 'Snapshot integrity check failed.')
        obj = C.strict_json(body); unknown = validate(obj, dataset, vendor)
        try:
            stamp = datetime.fromisoformat(meta['fetched_at'])
            C.require(stamp.tzinfo is not None, 'Snapshot timestamp must include a timezone.')
            age = time.time() - stamp.timestamp()
        except (ValueError, TypeError) as exc:
            raise C.Failure(3, 'invalid_data', 'Snapshot timestamp invalid.') from exc
        C.require(age >= -5, 'Snapshot timestamp is in the future.')
        stale = age > 3600
        if not task.offline:
            task.check_time()
            C.require(not stale, 'Snapshot expired; start a new task.', 'stale_snapshot', 5)
        return obj, meta, {'hit': True, 'stale': stale, 'age_seconds': max(0, int(age))}, unknown
    C.require(not task.offline, 'No offline snapshot for requested scope.', 'snapshot_missing', 2)
    url = C.CATALOG + PATHS[dataset].format(vendor=vendor)
    body, req = task.request(url)
    obj = C.strict_json(body); unknown = validate(obj, dataset, vendor)
    meta = {'dataset': dataset, 'vendor': vendor, 'url': url, 'snapshot_id': uuid.uuid4().hex,
            'content_sha256': C.digest(body), 'fetched_at': req['finished_at'], 'request': req.copy()}
    task.atomic(task.file('snapshot-' + key + '.json'), body)
    task.state['snapshots'][key] = meta; task.save()
    return obj, meta, {'hit': False, 'stale': False, 'age_seconds': 0}, unknown


def project(items, fields):
    missing, rows = [], []
    for i, item in enumerate(items):
        row = {}
        for field in fields:
            if field in item:
                row[field] = item[field]
            else:
                missing.append({'item_key': item.get('id', item.get('name')), 'field': field})
        rows.append(row)
    return rows, missing


def report_source(r, data, meta, cache, unknown):
    r['source'].update(kind='catalog', origin=C.CATALOG, dataset=meta['dataset'], schema_version=2,
                       snapshot_id=meta['snapshot_id'], fetched_at=meta['fetched_at'],
                       content_sha256=meta['content_sha256'], deployment_relation='unknown',
                       original_requests=[meta['request']])
    if meta.get('derived_scope'):
        r['source']['derived_scope'] = meta['derived_scope']
    r['coverage'].update(scope='providers.all' if meta['dataset'] == 'providers' else
                       meta.get('derived_scope') or ('models.vendor:' + meta['vendor'] if meta['vendor'] else 'models.all'),
                       expected_count=data['count'], fetched_count=data['count'], consistency='single_response')
    r['cache'] = cache
    source_warnings(r, cache, unknown)


def source_warnings(r, cache, unknown, dataset=None):
    start = len(r['warnings'])
    r['warnings'].append({'code': 'static_snapshot', 'message': 'Catalog is a published static snapshot with CDN caching and deployment delay.'})
    if cache['stale']:
        r['warnings'].append({'code': 'stale_snapshot', 'message': 'Explicit offline history; does not represent current data.'})
    if unknown:
        r['warnings'].append({'code': 'unknown_fields', 'fields': unknown})
    if dataset:
        for warning in r['warnings'][start:]:
            warning['dataset'] = dataset


def execute(args, task, r):
    if args.snapshot is not None:
        C.require(bool(args.snapshot), 'Snapshot ID must not be empty.', 'invalid_arguments', 1)
    if args.scope_vendor is not None:
        C.vendor_value(args.scope_vendor)
        C.require(args.command != 'models' or args.vendor is None or args.vendor == args.scope_vendor,
                  'Vendor filter conflicts with explicit scope.', 'invalid_arguments', 1)
    if args.command == 'stats':
        counts, sources = {}, []
        for dataset in ['models', 'providers']:
            try:
                obj, meta, cache, unknown = load(task, dataset)
            except C.Failure as exc:
                if not counts:
                    raise
                C.mark_partial(r, exc.code, exc); break
            sources.append({'dataset': dataset, **meta, 'cache': cache})
            source_warnings(r, cache, unknown, dataset)
            counts[dataset] = obj['count']
            for field in (['vendor', 'kind'] if dataset == 'models' else ['vendor_key']):
                dist = Counter(row[field] for row in obj['items'])
                r['items'].append({'dataset': dataset, 'field': field,
                                   'values': dict(sorted(dist.items())), 'count': obj['count']})
        r['source'].update(kind='catalog', snapshots=sources)
        r['cache'] = {'hit': bool(sources) and all(s['cache']['hit'] for s in sources),
                      'stale': any(s['cache']['stale'] for s in sources),
                      'age_seconds': max((s['cache']['age_seconds'] for s in sources), default=None)}
        r['coverage'].update(scope='models.all+providers.all', consistency='multiple_responses', fetched_count=sum(counts.values()))
        r['observed_hits'] = len(r['items'])
        if r['status'] != 'partial':
            r['total_hits'] = len(r['items'])
        return
    dataset, vendor = 'models', ''
    if args.command == 'fetch':
        C.require(args.dataset == 'models-by-vendor' or args.vendor is None,
                  'Vendor positional argument only applies to grouped fetch.', 'invalid_arguments', 1)
        dataset, vendor = args.dataset, args.vendor or ''
    elif args.command in ['providers', 'show-provider']:
        dataset = 'providers'
    elif args.scope_vendor is not None:
        dataset, vendor = 'models-by-vendor', C.vendor_value(args.scope_vendor)
    elif args.command == 'models' and args.vendor is not None:
        # Reuse a task-local group only when the query explicitly limits the vendor.
        gv = args.vendor
        if re.fullmatch(r'[A-Za-z0-9_-]{1,128}', gv) and identity('models', '') not in task.state['snapshots'] and identity('models-by-vendor', gv) in task.state['snapshots']:
            dataset, vendor = 'models-by-vendor', gv
    full = task.state['snapshots'].get(identity('models'))
    grouped = dataset == 'models-by-vendor'
    # An explicit matching group ID selects the actual grouped response. Otherwise
    # a full snapshot is the authoritative reusable source for a scoped view.
    group_meta = task.state['snapshots'].get(identity(dataset, vendor))
    selected_group = args.snapshot is not None and isinstance(group_meta, dict) and group_meta.get('snapshot_id') == args.snapshot
    if grouped and full is not None and not selected_group:
        data, meta, cache, unknown = load(task, 'models', snapshot=args.snapshot)
        rows = [row for row in data['items'] if row['vendor'] == vendor]
        data = {**data, 'items': rows, 'count': len(rows)}
        meta = {**meta, 'derived_scope': 'models.vendor:' + vendor}
    else:
        data, meta, cache, unknown = load(task, dataset, vendor, args.snapshot)
    report_source(r, data, meta, cache, unknown)
    if args.command == 'vendors':
        values = sorted({row['vendor'] for row in data['items']})
        r['items'] = [{'vendor': x} for x in values]
    else:
        conditions = {}
        if args.command == 'models':
            conditions = {k: v for k, v in [('id', args.id), ('vendor', args.vendor), ('kind', args.kind)] if v is not None}
        elif args.command == 'providers':
            conditions = {k: v for k, v in [('name', args.name), ('vendor_key', args.vendor_key)] if v is not None}
        elif args.command == 'show':
            conditions = {'id': args.id}
        elif args.command == 'show-provider':
            conditions = {'name': args.name}
        r['filter'] = conditions
        hits = [row for row in data['items'] if all(row.get(k) == v for k, v in conditions.items())]
        typ = 'providers' if dataset == 'providers' else 'models'
        if args.raw:
            r['items'] = hits
        else:
            fields = args.fields.split(',') if args.fields else DEFAULT_FIELDS[typ]
            C.require(all(bool(x) and x.strip() == x for x in fields), 'Invalid projection fields.', 'invalid_arguments', 1)
            C.require(len(fields) <= 50 and len(set(fields)) == len(fields), 'Invalid projection field count.', 'invalid_arguments', 1)
            r['items'], r['missing_fields'] = project(hits, fields)
        if any('pricing' in row for row in r['items']):
            r['warnings'].append({'code': 'pricing_semantics_unverified', 'message': 'Prices are verbatim; unconfirmed billing units, tiers, schedules and currency conversions must not be inferred.'})
        if (conditions or grouped) and not hits:
            r['status'] = 'not_found'
    r['total_hits'] = r['observed_hits'] = len(r['items'])


def build_parser():
    p = C.Parser(description='OctaFuse directory; stdout is one JSON object.')
    C.common_args(p)
    parent = C.Parser(add_help=False); C.common_args(parent, True)
    sub = p.add_subparsers(dest='command')
    for name in ['fetch', 'vendors', 'models', 'providers', 'show', 'show-provider', 'stats']:
        s = sub.add_parser(name, parents=[parent])
        s.set_defaults(scope_vendor=None, snapshot=None, raw=False, fields='')
        if name != 'stats':
            s.add_argument('--snapshot', help='Require the existing snapshot ID used for this query; non-empty.')
        if name == 'fetch':
            s.add_argument('dataset', choices=PATHS)
            s.add_argument('vendor', nargs='?')
        if name == 'models':
            for arg in ['vendor', 'kind', 'id']:
                s.add_argument('--' + arg)
        if name == 'providers':
            s.add_argument('--name'); s.add_argument('--vendor-key')
        if name in ['models', 'show']:
            s.add_argument('--scope-vendor', help='Explicitly restrict query to a vendor snapshot.')
        if name == 'show':
            s.add_argument('id')
        if name == 'show-provider':
            s.add_argument('name')
        if name not in ['vendors', 'stats']:
            s.add_argument('--fields', default='')
            s.add_argument('--raw', action='store_true')
    return p


def main(argv=None):
    return C.run(build_parser, execute, argv)


if __name__ == '__main__':
    C.bootstrap_streams(); sys.exit(main())
