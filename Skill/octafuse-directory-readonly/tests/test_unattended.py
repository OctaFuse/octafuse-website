"""Regressions for external-agent use: faults, constraints and provenance."""
import contextlib
import copy
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch
import test_contracts as F

C, K, S = F.C, F.K, F.S


class UnattendedTests(unittest.TestCase):
    setUp = F.ContractTests.setUp
    call = F.ContractTests.call
    corrupt = F.ContractTests.corrupt

    def test_strict_nonfinite_surrogates_and_depth(self):
        for body in [b'{"x":1e309}', b'{"x":-1e309}', b'{"x":"\\ud800"}',
                     b'{"\\udfff":1}', b'[' * 66 + b'0' + b']' * 66]:
            with self.subTest(body=body), self.assertRaises(C.Failure) as failure:
                C.strict_json(body)
            self.assertEqual(failure.exception.exit_code, 3)
        self.assertEqual(C.strict_json(b'{"x":"\\ud83d\\ude00"}')['x'], '\U0001f600')

    def test_real_cli_data_faults_emit_json(self):
        code = '''
import sys
sys.path[:0] = [sys.argv[1], sys.argv[2]]
import test_contracts as F
import _common as C
import catalog as K
body = sys.argv[3].encode('ascii')
C.urllib.request.OpenerDirector.open = lambda *a, **k: F.Response(body=body)
C.bootstrap_streams()
sys.exit(K.main(['--task-dir','work/child','show','ExactModel','--raw']))
'''
        numeric = C.dumps(F.env()).replace('"input_price":0', '"input_price":1e309')
        data = F.env(); data['items'][0]['description'] = 'PLACEHOLDER'
        surrogate = C.dumps(data).replace('PLACEHOLDER', '\\ud800')
        for n, body in enumerate([numeric, surrogate]):
            script = code.replace('work/child', 'work/child' + str(n))
            proc = subprocess.run([sys.executable, '-B', '-c', script, str(F.SKILL/'scripts'),
                                   str(F.SKILL/'tests'), body], capture_output=True, timeout=15)
            self.assertEqual(proc.returncode, 3)
            value = json.loads(proc.stdout.decode('utf-8'))
            F.CAPTURED_OUTPUTS.append(value)
            self.assertEqual(value['status'], 'error')
            self.assertEqual(proc.stderr, b'')
            self.assertTrue(proc.stdout.endswith(b'\n') and not proc.stdout.endswith(b'\r\n'))

    def test_emitter_has_final_serialization_boundary(self):
        for bad in [float('inf'), '\ud800']:
            r = C.result('test'); request_id = r['request_id']; r['items'] = [bad]
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = C.emit(r)
            value = json.loads(out.getvalue()); F.CAPTURED_OUTPUTS.append(value)
            self.assertEqual(code, 5)
            self.assertEqual(value['request_id'], request_id)
            self.assertEqual(value['errors'][0]['code'], 'output_serialization')

    def test_storage_failure_before_dispatch_is_complete_and_not_retried(self):
        persist = C.Task.persist; calls = []
        def fail(task):
            calls.append(True)
            if len(calls) == 2:
                raise OSError('injected')
            return persist(task)
        with patch.object(C.Task, 'persist', fail):
            code, r = self.call(K, ['vendors'])
        self.assertEqual(code, 5)
        self.assertEqual(r['errors'][0]['code'], 'storage_error')
        self.assertEqual(self.mock_open.call_count, 0)
        self.assertEqual(len(r['requests']), 1)
        self.assertFalse(r['requests'][0]['dispatched'])
        self.assertIn('finished_at', r['requests'][0])

    def test_storage_failure_during_download_does_not_retry_http(self):
        persist = C.Task.persist; calls = []
        def fail(task):
            calls.append(True)
            if len(calls) >= 3:
                raise OSError('injected')
            return persist(task)
        with patch.object(C.Task, 'persist', fail):
            code, r = self.call(K, ['vendors'])
        self.assertEqual(code, 5)
        self.assertEqual(r['errors'][0]['code'], 'storage_error')
        self.assertEqual(self.mock_open.call_count, 1)
        self.assertTrue(r['requests'][0]['dispatched'])
        self.assertIn('finished_at', r['requests'][0])

    def test_network_slot_release_failure_keeps_complete_attempt(self):
        @contextlib.contextmanager
        def broken_slot(task):
            yield
            raise OSError('injected slot release failure')
        with patch.object(C, 'network_slot', broken_slot):
            code, r = self.call(K, ['vendors'])
        self.assertEqual(code, 5)
        self.assertEqual(r['errors'][0]['code'], 'storage_error')
        self.assertIn('finished_at', r['requests'][0])
        self.assertEqual(self.mock_open.call_count, 1)

    def test_unused_fetch_vendor_is_rejected_even_when_empty(self):
        for dataset in ['models', 'providers']:
            self.assertEqual(self.call(K, ['fetch', dataset, ''])[0], 1)
        self.assertEqual(self.mock_open.call_count, 0)

    def test_conflicting_scope_fails_before_http(self):
        code, r = self.call(K, ['models', '--scope-vendor', 'alpha', '--vendor', 'beta'])
        self.assertEqual(code, 1); self.assertEqual(self.mock_open.call_count, 0)

    def test_stats_preserves_model_result_when_provider_storage_fails(self):
        replace = C.os.replace
        def fail(source, destination):
            if Path(destination).name == 'snapshot-' + K.identity('providers') + '.json':
                raise OSError('injected provider snapshot failure')
            return replace(source, destination)
        with patch.object(C.os, 'replace', fail):
            code, r = self.call(K, ['stats'])
        self.assertEqual(code, 6); self.assertEqual(r['status'], 'partial')
        self.assertEqual(r['errors'][0]['code'], 'storage_error')
        self.assertEqual(r['items'][0]['dataset'], 'models')
        self.assertIsNone(r['total_hits'])

    def test_full_snapshot_derived_scope_keeps_evidence_and_constraint(self):
        _, full = self.call(K, ['fetch', 'models'])
        snapshot = full['source']['snapshot_id']
        _, scoped = self.call(K, ['show', 'ExactModel', '--scope-vendor', 'alpha', '--snapshot', snapshot])
        self.assertEqual(self.mock_open.call_count, 1)
        for key in ['snapshot_id', 'content_sha256', 'fetched_at', 'original_requests']:
            self.assertEqual(scoped['source'][key], full['source'][key])
        self.assertEqual(scoped['source']['dataset'], 'models')
        self.assertEqual(scoped['source']['derived_scope'], 'models.vendor:alpha')
        self.assertEqual(scoped['coverage']['scope'], 'models.vendor:alpha')
        self.assertEqual(self.call(K, ['show', 'ExactModel', '--scope-vendor', 'alpha', '--snapshot', 'wrong'])[0], 2)
        _, miss = self.call(K, ['show', 'ExactModel', '--scope-vendor', 'beta'])
        self.assertEqual(miss['status'], 'not_found'); self.assertEqual(miss['coverage']['scope'], 'models.vendor:beta')
        self.assertEqual(self.mock_open.call_count, 1)

    def test_explicit_group_id_selects_group_even_with_full_cache(self):
        _, group = self.call(K, ['fetch', 'models-by-vendor', 'alpha'])
        self.call(K, ['fetch', 'models'])
        code, r = self.call(K, ['show', 'ExactModel', '--scope-vendor', 'alpha', '--snapshot', group['source']['snapshot_id']])
        self.assertEqual(code, 0); self.assertEqual(self.mock_open.call_count, 2)
        self.assertEqual(r['source']['dataset'], 'models-by-vendor')
        self.assertEqual(r['source']['snapshot_id'], group['source']['snapshot_id'])

    def test_local_vendor_exact_strings_are_not_route_parameters(self):
        for value in ['alpha ', ' alpha', 'alpha.new', 'alpha/child']:
            code, r = self.call(K, ['models', '--vendor', value])
            self.assertEqual(code, 0); self.assertEqual(r['status'], 'not_found')
            self.assertEqual(r['filter']['vendor'], value)
        self.assertEqual(self.mock_open.call_count, 1)
        self.assertEqual(self.call(K, ['fetch', 'models-by-vendor', 'alpha/child'])[0], 1)

    def test_future_vendor_value_is_preserved_in_global_query(self):
        data = F.env(); data['items'][0]['vendor'] = 'alpha.new'
        self.mock_open.side_effect = lambda *a, **k: F.Response(data)
        code, r = self.call(K, ['models', '--vendor', 'alpha.new'])
        self.assertEqual(code, 0); self.assertEqual(r['items'][0]['vendor'], 'alpha.new')

    def test_live_suggested_provider_mapping_is_preserved(self):
        data = F.env(); mapping = {'provider-a':'model-exact', 'provider-b':'different-name'}
        data['items'][0]['suggested_provider_model_name'] = mapping
        self.mock_open.side_effect = lambda *a, **k: F.Response(data)
        code, r = self.call(K, ['show', 'ExactModel', '--raw'])
        self.assertEqual(code, 0)
        self.assertEqual(r['items'][0]['suggested_provider_model_name'], mapping)

    def test_stats_and_selfcheck_aggregate_history_warnings(self):
        self.call(K, ['stats'])
        self.corrupt('task', lambda state: [meta.update(fetched_at='2000-01-01T00:00:00+00:00') for meta in state['snapshots'].values()])
        for mod, args in [(K, ['stats', '--offline']), (S, ['--offline'])]:
            code, r = self.call(mod, args)
            self.assertEqual(code, 0); self.assertTrue(r['cache']['stale']); self.assertTrue(r['cache']['hit'])
            self.assertEqual({w['dataset'] for w in r['warnings'] if w['code'] == 'stale_snapshot'}, {'models', 'providers'})

    def test_unsupported_and_empty_snapshot_rejected_before_http(self):
        for args in [['stats', '--snapshot', 'anything'], ['show', 'ExactModel', '--snapshot', '']]:
            self.assertEqual(self.call(K, args)[0], 1)
        self.assertEqual(self.mock_open.call_count, 0)

    def test_invalid_source_shapes_are_data_errors(self):
        mutations = [lambda row: row.update(source_path='catalog/../secret'),
                     lambda row: row.update(vendor=' '), lambda row: row.update(description={}),
                     lambda row: row.update(released=[]), lambda row: row.update(modalities={'input':'text'}),
                     lambda row: row.update(pricing={'usd':[]}), lambda row: row.update(pricing={'usd':{'tiers':{}}})]
        for n, mutate in enumerate(mutations):
            data = F.env(); mutate(data['items'][0])
            self.mock_open.side_effect = lambda *a, data=data, **k: F.Response(data)
            self.assertEqual(self.call(K, ['fetch', 'models'], task='bad'+str(n))[0], 3)

    def test_malformed_meta_precedes_snapshot_lookup(self):
        self.call(K, ['vendors'])
        self.corrupt('task', lambda state: state['snapshots'].update({K.identity('models'):[]}))
        self.assertEqual(self.call(K, ['vendors', '--snapshot', 'id'])[0], 3)

    def test_cached_request_evidence_is_checked(self):
        for n, changes in enumerate([{'method':'POST'}, {'url':'https://untrusted.invalid'},
                                     {'content_sha256':'0'*64}, {'content_type':'text/html'},
                                     {'received_bytes':True}, {'finished_at':'invalid'}, {'dispatched':False}]):
            task = 'evidence'+str(n)
            self.call(K, ['vendors'], task=task)
            self.corrupt(task, lambda state: state['snapshots'][K.identity('models')]['request'].update(changes))
            self.assertEqual(self.call(K, ['vendors', '--offline'], task=task)[0], 3)

    def test_byte_cap_includes_newline(self):
        r = C.result('test'); r['items'] = [{'text':'x'}]; r['total_hits'] = r['observed_hits'] = 1
        trial = copy.deepcopy(r); trial['returned_count'] = 1
        r['items'][0]['text'] *= 5000 - len(C.dumps(trial).encode('utf-8')) + 1
        out = io.StringIO()
        with patch.object(C, 'MAX_OUTPUT', 5000), contextlib.redirect_stdout(out):
            C.emit(r)
        self.assertLessEqual(len(out.getvalue().encode('utf-8')), 5000)
        F.CAPTURED_OUTPUTS.append(json.loads(out.getvalue()))


if __name__ == '__main__':
    unittest.main(verbosity=2)
