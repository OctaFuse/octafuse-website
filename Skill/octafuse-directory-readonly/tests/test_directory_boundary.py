"""Removal and retained-directory boundary regression tests."""
import contextlib
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch
import urllib.parse

from test_contracts import ContractTests, Response, env, route, C, K, S, SKILL


class DirectoryBoundaryTests(ContractTests):
    # Only collect these new methods in this subclass; the parent is tested separately.
    def test_directory_source_is_only_allowed_origin(self):
        for url in ['https://api.example.com/metadata','https://example.com/api/catalog/models',
                    C.CATALOG+'/api/catalog/models?ids=a',C.CATALOG+'/api/catalog/model/a',
                    C.CATALOG+'/api/catalog/providers-by-vendor/alpha',C.CATALOG+'/api/catalog/models-by-kind/llm',
                    C.CATALOG+'/api/catalog/models#fragment',C.CATALOG+'/api/catalog/models-by-vendor/../providers']:
            with self.subTest(url=url),self.assertRaises(C.Failure):C.validate_url(url)
        self.assertEqual(self.mock_open.call_count,0)

    def test_unrelated_environment_does_not_change_source_or_headers(self):
        original=os.environ.get
        accessed=[]
        def get(key,*args):
            accessed.append(key)
            return original(key,*args)
        with patch.dict(os.environ,{'UNRELATED_AUTH':'SYNTHETIC_UNUSED_CREDENTIAL',
                                   'UNRELATED_API_BASE':'https://example.invalid'}),\
             patch.object(os.environ,'get',side_effect=get):
            code,value=self.call(K,['fetch','models'])
        self.assertEqual(code,0)
        self.assertFalse(any(k.startswith('UNRELATED_') for k in accessed))
        req=self.mock_open.call_args.args[0]
        self.assertEqual(req.get_method(),'GET')
        self.assertIsNone(req.get_header('Authorization'))
        self.assertEqual(urllib.parse.urlsplit(req.full_url).netloc,'octafuse.dev')

    def test_task_sources_only_catalog(self):
        self.call(K,['vendors'])
        state=json.loads(Path('work/task/task.json').read_text())
        self.assertEqual(state['sources'],[C.CATALOG])
        self.assertTrue(all(r['url'].startswith(C.CATALOG+'/api/catalog/') for r in state['requests']))

    def test_override_rejected_and_vendor_injection_blocked(self):
        with patch.dict(os.environ,{'OCTAFUSE_BASE_URL':'https://example.invalid'}):
            code,r=self.call(K,['vendors']);self.assertEqual(code,1)
        for vendor in ['alpha?x=1','../providers','alpha#x','a/b',' a','a%2f..','a\\b','']:
            with self.subTest(vendor=vendor):
                code,r=self.call(K,['fetch','models-by-vendor',vendor]);self.assertEqual(code,1)
        self.assertEqual(self.mock_open.call_count,0)

    def test_network_failure_redirect_and_shared_budget(self):
        self.mock_open.side_effect=OSError('mock failure')
        code,r=self.call(K,['vendors'],task='network');self.assertEqual(code,5);self.assertEqual(len(r['requests']),4)
        self.mock_open.side_effect=lambda *a,**k:Response(status=302,body=b'',headers={'Location':'https://example.invalid'})
        code,r=self.call(K,['vendors'],task='redirect');self.assertEqual(code,5);self.assertEqual(len(r['requests']),1)
        self.assertIsNone(C.NoRedirect().redirect_request(None,None,302,'',{},'https://example.invalid'))
        self.mock_open.side_effect=route
        self.call(K,['vendors'],task='budget')
        self.corrupt('budget',lambda s:s.update(attempts=20))
        code,r=self.call(K,['fetch','providers'],task='budget');self.assertEqual(code,5)
        self.assertEqual(r['errors'][0]['code'],'request_budget')

    def test_output_contract_all_directory_commands(self):
        schema=json.loads((SKILL/'schemas/output.schema.json').read_text(encoding='utf-8'))
        self.assertEqual(set(schema['properties']),set(schema['required']))
        for args in [['vendors'],['models'],['providers'],['show','missing'],['show-provider','missing'],['stats'],['bad-command']]:
            with self.subTest(args=args):
                code,r=self.call(K,args)
                self.assertEqual(set(r),set(schema['required']))
                self.assertEqual(r['status'] in ['error','partial'],not r['coverage']['complete'])

    def test_data_with_unrelated_environment_is_unchanged(self):
        value=env();value['items'][0]['description']='this is ordinary source data'
        self.mock_open.side_effect=lambda *a,**k:Response(value)
        with patch.dict(os.environ,{'UNRELATED_AUTH':'ordinary'}):
            code,r=self.call(K,['show','ExactModel','--fields','id,description'])
        self.assertEqual(code,0)
        self.assertEqual(r['items'][0]['description'],value['items'][0]['description'])


def load_tests(loader,tests,pattern):
    # Do not duplicate inherited regression methods in discovery.
    return unittest.TestSuite(DirectoryBoundaryTests(name) for name in DirectoryBoundaryTests.__dict__ if name.startswith('test_'))


if __name__=='__main__':unittest.main(verbosity=2)
