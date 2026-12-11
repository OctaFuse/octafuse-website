#!/usr/bin/env python3
"""Health check with the same validators as business commands; separately budgeted task."""
import sys
sys.dont_write_bytecode = True
import _common as C
import catalog


def build_parser():
    p = C.Parser(description='Catalog health check; two normal datasets, optional grouped and unknown-vendor probes.')
    C.common_args(p)
    p.set_defaults(command='selfcheck')
    p.add_argument('--probe-group', action='store_true')
    p.add_argument('--probe-unknown', action='store_true')
    return p


def execute(args, task, r):
    r['source'].update(kind='catalog', snapshots=[])
    vendors = []
    for dataset in ['models', 'providers']:
        try:
            data, meta, cache, unknown = catalog.load(task, dataset)
            r['source']['snapshots'].append({**meta, 'cache': cache})
            catalog.source_warnings(r, cache, unknown, dataset)
            r['items'].append({'check': dataset, 'status': 'pass', 'count': data['count'], 'unknown_fields': unknown})
            if dataset == 'models':
                vendors = sorted({i['vendor'] for i in data['items']})
        except C.Failure as exc:
            r['items'].append({'check': dataset, 'status': 'fail', 'reason': exc.code})
            C.mark_partial(r, 'health_check_failed', exc)
    if args.probe_group and vendors:
        try:
            data, meta, cache, unknown = catalog.load(task, 'models-by-vendor', vendors[0])
            r['source']['snapshots'].append({**meta, 'cache': cache})
            catalog.source_warnings(r, cache, unknown, 'models-by-vendor')
            r['items'].append({'check': 'group', 'status': 'pass', 'count': data['count']})
        except C.Failure as exc:
            r['items'].append({'check': 'group', 'status': 'fail', 'reason': exc.code})
            C.mark_partial(r, 'health_check_failed', exc)
    if args.probe_unknown:
        try:
            task.request(C.CATALOG + '/api/catalog/models-by-vendor/__selfcheck_not_a_vendor__')
            r['items'].append({'check': 'unknown_vendor', 'status': 'fail', 'reason': 'unexpected_200'})
            C.mark_partial(r, 'health_check_failed')
        except C.Failure as exc:
            if exc.exit_code == 2 and exc.code == 'resource_not_found':
                r['items'].append({'check': 'unknown_vendor', 'status': 'pass'})
            else:
                r['items'].append({'check': 'unknown_vendor', 'status': 'fail', 'reason': exc.code})
                C.mark_partial(r, 'health_check_failed', exc)
    r['observed_hits'] = len(r['items'])
    snapshots = r['source']['snapshots']
    r['cache'] = {'hit': bool(snapshots) and all(s['cache']['hit'] for s in snapshots),
                  'stale': any(s['cache']['stale'] for s in snapshots),
                  'age_seconds': max((s['cache']['age_seconds'] for s in snapshots), default=None)}
    r['coverage'].update(scope='catalog.health', fetched_count=len(r['items']))
    if r['status'] != 'partial':
        r['total_hits'] = len(r['items'])


def main(argv=None):
    return C.run(build_parser, execute, argv)


if __name__ == '__main__':
    C.bootstrap_streams(); sys.exit(main())
