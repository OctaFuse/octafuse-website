"""Shared, standard-library-only execution boundary for OctaFuse directory queries."""
from __future__ import annotations

import argparse
import contextlib
import copy
from datetime import datetime, timezone
import email.utils
import hashlib
import json
import math
import os
from pathlib import Path
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

VERSION = '1.1.0'
CATALOG = 'https://octafuse.dev'
MAX_ATTEMPTS = 20
MAX_SECONDS = 120
MAX_BODY = 10 * 1024 * 1024
MAX_TOTAL = 50 * 1024 * 1024
MAX_OUTPUT = 65536
MAX_DISK = 100 * 1024 * 1024
PACKAGE = Path(__file__).resolve().parent.parent


class Failure(Exception):
    def __init__(self, exit_code, code, message, **details):
        super().__init__(message)
        self.exit_code, self.code, self.message, self.details = exit_code, code, message, details


def require(condition, message, code='invalid_data', exit_code=3):
    if not condition:
        raise Failure(exit_code, code, message)


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def dumps(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def strict_json(body):
    def pairs(entries):
        out = {}
        for k, v in entries:
            require(k not in out, 'Duplicate JSON object key.')
            out[k] = v
        return out
    try:
        text = body.decode('utf-8') if isinstance(body, bytes) else body
        value = json.loads(text, object_pairs_hook=pairs,
                           parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite')))
        validate_json_value(value)
        return value
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise Failure(3, 'invalid_json', 'Invalid JSON or UTF-8.') from exc


def validate_json_value(value, depth=0):
    # Escaped lone surrogates and exponent overflow are legal to json.loads,
    # but cannot be safely passed through a strict UTF-8 / finite JSON boundary.
    if depth > 64:
        raise ValueError('JSON nesting exceeds 64 levels')
    if isinstance(value, str):
        value.encode('utf-8', 'strict')
    elif isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError('nonfinite')
    elif isinstance(value, dict):
        for key, item in value.items():
            validate_json_value(key, depth + 1)
            validate_json_value(item, depth + 1)
    elif isinstance(value, list):
        for item in value:
            validate_json_value(item, depth + 1)


def digest(body):
    return hashlib.sha256(body).hexdigest()




class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Failure(1, 'invalid_arguments', message)


def common_args(parser, suppress=False):
    def default(value):
        return argparse.SUPPRESS if suppress else value
    parser.add_argument('--task-dir', default=default(None), help='One task directory under cwd/work; reuse only within the same task.')
    parser.add_argument('--offline', action='store_true', default=default(False), help='Read this task snapshot only; never make HTTP requests.')
    parser.add_argument('--limit', type=int, default=default(50), help='Maximum displayed items, 0 means no row cap; byte cap still applies.')
    parser.add_argument('--quiet', action='store_true', default=default(False), help='Suppress diagnostic logs; JSON result is unchanged.')
    parser.add_argument('--format', choices=['json'], default=default('json'))


def safe_path(path, root):
    """Reject links/junctions before resolving, then enforce containment."""
    path, root = Path(os.path.abspath(path)), Path(os.path.abspath(root))
    for candidate in [path, *path.parents, root, *root.parents]:
        try:
            reparse = bool(getattr(candidate.lstat(), 'st_file_attributes', 0) & 0x400)
        except FileNotFoundError:
            reparse = False
        require(not candidate.is_symlink() and not getattr(candidate, 'is_junction', lambda: False)(),
                'Linked directories are not allowed.', 'unsafe_path', 1)
        require(not reparse, 'Windows reparse points are not allowed.', 'unsafe_path', 1)
    require(path.resolve().is_relative_to(root.resolve()), 'Path must stay within the task workspace.', 'unsafe_path', 1)
    require(not path.resolve().is_relative_to(PACKAGE), 'The installed skill must remain read-only.', 'unsafe_path', 1)
    return path


@contextlib.contextmanager
def file_lock(path, timeout=10):
    f = open(path, 'a+b')
    f.seek(0, 2)
    if f.tell() == 0:
        f.write(b'0'); f.flush()
    end = time.monotonic() + timeout
    locked = False
    try:
        while not locked:
            try:
                f.seek(0)
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
            except OSError:
                if time.monotonic() >= end:
                    raise Failure(5, 'task_busy', 'Another process is using this task. Retry later.')
                time.sleep(.05)
        yield
    finally:
        if locked:
            f.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(f.fileno(), fcntl.LOCK_UN)
        f.close()


@contextlib.contextmanager
def network_slot(task):
    root = safe_path(Path.cwd() / 'work' / '.octafuse-network', Path.cwd() / 'work')
    root.mkdir(parents=True, exist_ok=True)
    while True:
        task.check_time()
        for n in range(5):
            manager = file_lock(safe_path(root / f'slot-{n}.lock', root), timeout=0)
            try:
                manager.__enter__()
            except Failure as exc:
                if exc.code != 'task_busy':
                    raise
                continue
            try:
                yield
            finally:
                manager.__exit__(None, None, None)
            return
        time.sleep(.05)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def validate_url(url):
    p = urllib.parse.urlsplit(url)
    require(len(url) <= 4096 and not p.fragment and not p.username and not p.password,
            'Invalid request URL.', 'unsafe_url', 1)
    origin = f'{p.scheme}://{p.netloc}'
    if origin == CATALOG:
        require(not p.query and (p.path in ['/api/catalog/models', '/api/catalog/providers']
                or bool(re.fullmatch(r'/api/catalog/models-by-vendor/[A-Za-z0-9_-]+', p.path))),
                'Unsupported catalog path.', 'unsafe_url', 1)
    else:
        raise Failure(1, 'untrusted_origin', 'Only the fixed OctaFuse catalog origin is allowed.')
    require(not any(ord(x) < 32 for x in url), 'Control characters in URL.', 'unsafe_url', 1)
    return origin


def catalog_path(value, allow_root=True):
    require(isinstance(value, str) and len(value) <= 512 and '\\' not in value and '%' not in value
            and not any(ord(x) < 32 for x in value), 'Invalid catalog file path.', 'unsafe_path', 1)
    parts = value.split('/')
    require(parts[0] == 'catalog' and all(x not in ['', '.', '..'] for x in parts)
            and (allow_root or len(parts) > 1), 'Only catalog paths are allowed.', 'unsafe_path', 1)
    return '/'.join(urllib.parse.quote(x, safe='') for x in parts)


def vendor_value(value):
    require(isinstance(value, str) and bool(re.fullmatch(r'[A-Za-z0-9_-]{1,128}', value)),
            'Vendor must be one unchanged path segment.', 'invalid_vendor', 1)
    return value




def override_check():
    require('OCTAFUSE_BASE_URL' not in os.environ or os.environ['OCTAFUSE_BASE_URL'].rstrip('/') == CATALOG,
            'Source overrides are not supported in production.', 'untrusted_configuration', 1)


def result(operation):
    return {'output_schema_version': 1, 'request_id': uuid.uuid4().hex, 'status': 'ok',
            'operation': operation, 'served_at': now(), 'source': {},
            'coverage': {'scope': operation, 'complete': True, 'reason': None,
                         'expected_count': None, 'fetched_count': 0, 'consistency': 'single_response'},
            'cache': {'hit': False, 'stale': False, 'age_seconds': None}, 'requests': [],
            'filter': {}, 'total_hits': 0, 'observed_hits': 0, 'returned_count': 0,
            'display_truncated': False, 'items': [], 'missing_fields': [], 'warnings': [], 'errors': []}


def mark_partial(r, reason, error=None):
    r['status'] = 'partial'
    r['coverage'].update(complete=False, reason=reason)
    r['total_hits'] = None
    if error:
        r['errors'].append({'code': error.code, 'message': error.message, **error.details})


def _emit(r, limit=50):
    r = copy.deepcopy(r)
    if limit > 0 and len(r['items']) > limit:
        r['items'] = r['items'][:limit]; r['display_truncated'] = True
    r['returned_count'] = len(r['items'])
    text = dumps(r)
    while len(text.encode('utf-8')) + 1 > MAX_OUTPUT and r['items']:
        r['items'].pop(); r['display_truncated'] = True
        r['returned_count'] = len(r['items']); text = dumps(r)
    if len(text.encode('utf-8')) + 1 > MAX_OUTPUT:
        fallback = result(r['operation'])
        fallback['request_id'] = r['request_id']
        fallback.update(status='error', total_hits=None, errors=[{'code': 'output_limit', 'message': 'Metadata exceeds output limit.'}])
        fallback['coverage'].update(complete=False, reason='output_limit')
        r, text = fallback, dumps(fallback)
    sys.stdout.write(text + '\n')
    return 6 if r['status'] == 'partial' else 5 if r['status'] == 'error' and any(e['code'] == 'output_limit' for e in r['errors']) else 0


def emit(r, limit=50):
    try:
        validate_json_value(r)
        return _emit(r, limit)
    except (ValueError, UnicodeError, TypeError, RecursionError):
        fallback = result('output')
        if isinstance(r, dict) and re.fullmatch('[0-9a-f]{32}', str(r.get('request_id', ''))):
            fallback['request_id'] = r['request_id']
        fallback.update(status='error', total_hits=None,
                        errors=[{'code': 'output_serialization', 'message': 'Result cannot be serialized as strict UTF-8 JSON.'}])
        fallback['coverage'].update(complete=False, reason='output_serialization')
        _emit(fallback)
        return 5


class Task:
    def __init__(self, args):
        root = Path.cwd() / 'work'
        name = args.task_dir or str(root / ('octafuse-' + uuid.uuid4().hex))
        self.path = safe_path(name, root)
        self.offline = args.offline
        self.requests = []
        self.state = None
        self._lock = None
        self.start_monotonic = time.monotonic()
        self.deadline = self.start_monotonic + MAX_SECONDS
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def __enter__(self):
        if self.offline:
            require(self.path.is_dir(), 'Offline task snapshot does not exist.', 'snapshot_missing', 2)
        self.path.mkdir(parents=True, exist_ok=True)
        self._lock = file_lock(safe_path(self.path / '.lock', self.path))
        self._lock.__enter__()
        try:
            path = self.file('task.json')
            if path.exists():
                self.state = strict_json(self.read_file(path))
                require(isinstance(self.state, dict) and self.state.get('state_version') == 1
                        and self.state.get('sources') == [CATALOG] and isinstance(self.state.get('snapshots'), dict)
                        and isinstance(self.state.get('requests'), list)
                        and len(self.state['requests']) <= MAX_ATTEMPTS
                        and isinstance(self.state.get('task_id'), str)
                        and bool(re.fullmatch('[0-9a-f]{32}', self.state['task_id']))
                        and type(self.state.get('attempts')) is int and 0 <= self.state['attempts'] <= MAX_ATTEMPTS
                        and type(self.state.get('bytes')) is int and 0 <= self.state['bytes'] <= MAX_TOTAL
                        and type(self.state.get('created_epoch')) in (int, float)
                        and math.isfinite(self.state['created_epoch'])
                        and self.state['created_epoch'] <= time.time() + 5,
                        'Invalid task state.')
            else:
                require(not self.offline, 'Offline task state is missing.', 'snapshot_missing', 2)
                self.state = {'state_version': 1, 'sources': [CATALOG], 'task_id': uuid.uuid4().hex,
                              'created_epoch': time.time(), 'attempts': 0, 'bytes': 0, 'snapshots': {}, 'requests': []}
                self.save()
            self.deadline = min(self.deadline, self.start_monotonic + MAX_SECONDS - (time.time() - self.state['created_epoch']))
            return self
        except BaseException:
            self._lock.__exit__(*sys.exc_info()); self._lock = None
            raise

    def __exit__(self, *exc):
        if self._lock:
            self._lock.__exit__(*exc)

    def file(self, name):
        require(bool(re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', name)) and name not in ['.', '..'],
                'A simple task-local filename is required.', 'unsafe_path', 1)
        return safe_path(self.path / name, self.path)

    def read_file(self, path):
        try:
            require(path.stat().st_size <= MAX_BODY + 256 * 1024, 'Local snapshot exceeds size limit.', 'resource_limit', 5)
            return path.read_bytes()
        except OSError as exc:
            raise Failure(5, 'storage_error', 'Task snapshot could not be read.') from exc

    def atomic(self, path, body):
        try:
            self._atomic(path, body)
        except OSError as exc:
            raise Failure(5, 'storage_error', 'Task snapshot could not be persisted.') from exc

    def _atomic(self, path, body):
        require(sum(p.stat().st_size for p in self.path.iterdir() if p.is_file()) + len(body) <= MAX_DISK,
                'Task disk quota exceeded.', 'resource_limit', 5)
        temp = self.file('.tmp-' + uuid.uuid4().hex)
        try:
            with open(temp, 'xb') as f:
                f.write(body); f.flush(); os.fsync(f.fileno())
            os.replace(temp, path)
        finally:
            if temp.exists():
                temp.unlink()

    def persist(self):
        self.atomic(self.file('task.json'), dumps(self.state).encode('utf-8'))

    def save(self):
        try:
            self.persist()
        except OSError as exc:
            raise Failure(5, 'storage_error', 'Task state could not be persisted.') from exc

    def check_time(self):
        if time.monotonic() >= self.deadline:
            raise Failure(5, 'deadline_exceeded', 'Task deadline reached; start a new task only for a new user request.')

    def request(self, url):
        origin = validate_url(url)
        require(not self.offline, 'Offline mode cannot make requests.', 'offline_miss', 2)
        for attempt in range(1, 5):
            self.check_time()
            require(self.state['attempts'] < MAX_ATTEMPTS, 'HTTP attempt budget exhausted.', 'request_budget', 5)
            headers = {'Accept': 'application/json', 'User-Agent': 'octafuse-directory-readonly/' + VERSION,
                       'Accept-Encoding': 'identity'}
            entry = {'url': url, 'method': 'GET', 'started_at': now(), 'status': None, 'content_type': None,
                     'received_bytes': 0, 'attempt': attempt, 'dispatched': False}
            self.requests.append(entry); self.state['requests'].append(entry)
            self.state['attempts'] += 1
            retry_delay = None
            slot = network_slot(self)
            slot_entered = False
            try:
                self.save()
                try:
                    slot.__enter__(); slot_entered = True
                except OSError as exc:
                    raise Failure(5, 'storage_error', 'Network slot storage unavailable.') from exc
                self.check_time()
                try:
                    entry['dispatched'] = True
                    response = self.opener.open(urllib.request.Request(url, headers=headers, method='GET'),
                                                timeout=max(.01, min(30, self.deadline - time.monotonic())))
                except urllib.error.HTTPError as exc:
                    response = exc
                with response:
                    status, h = response.code, response.headers
                    ctype = h.get('Content-Type', '')
                    entry.update(status=status, content_type=ctype[:200])
                    for name in ['X-RateLimit-Remaining', 'X-RateLimit-Limit', 'X-RateLimit-Reset', 'Retry-After', 'Cache-Control']:
                        if h.get(name) is not None:
                            entry[name.lower()] = h.get(name)[:4096]
                    limited = status == 429 or status == 403 and (h.get('X-RateLimit-Remaining') == '0' or h.get('Retry-After') is not None)
                    if status != 200:
                        if status == 404:
                            raise Failure(2, 'resource_not_found', 'Remote resource returned HTTP 404.')
                        if status == 422:
                            raise Failure(1, 'invalid_remote_arguments', 'Remote resource rejected the parameters.')
                        if limited:
                            retry_delay = retry_after(h)
                            raise Failure(4, 'rate_limited', 'Remote rate limit reached.', retry_at=h.get('X-RateLimit-Reset'), retry_after=h.get('Retry-After'))
                        if status in [401, 403]:
                            raise Failure(5, 'permission_denied', 'Authentication or permission denied.')
                        if status in [500, 502, 503, 504]:
                            retry_delay = min(2 ** attempt, 8)
                        raise Failure(5, 'unexpected_http_status', 'Unexpected HTTP status.', http_status=status)
                    require(h.get('Content-Encoding', 'identity').lower() in ['', 'identity'],
                            'Compressed responses are not accepted.', 'invalid_content_type')
                    mime = ctype.split(';')[0].strip().lower()
                    require(mime == 'application/json', 'Response Content-Type does not match operation.', 'invalid_content_type')
                    length = h.get('Content-Length')
                    if length is not None:
                        require(length.isdigit() and int(length) <= MAX_BODY, 'Response exceeds download limit.', 'resource_limit', 5)
                    chunks, size = [], 0
                    while True:
                        self.check_time()
                        # Refresh socket timeout per chunk, preventing a slow stream from extending the deadline.
                        try:
                            response.fp.raw._sock.settimeout(max(.01, min(30, self.deadline - time.monotonic())))
                        except AttributeError:
                            pass
                        chunk = response.read1(min(65536, MAX_BODY - size + 1)) if hasattr(response, 'read1') else response.read(min(65536, MAX_BODY - size + 1))
                        if not chunk:
                            break
                        size += len(chunk); self.state['bytes'] += len(chunk); entry['received_bytes'] = size
                        self.save()
                        require(size <= MAX_BODY and self.state['bytes'] <= MAX_TOTAL, 'Download budget exceeded.', 'resource_limit', 5)
                        chunks.append(chunk)
                    if length is not None:
                        require(size == int(length), 'Content-Length mismatch.', 'invalid_data')
                    body = b''.join(chunks)
                    try:
                        text = body.decode('utf-8')
                    except UnicodeError as exc:
                        raise Failure(3, 'invalid_encoding', 'Invalid UTF-8 response.') from exc
                    strict_json(text)
                    entry['content_sha256'] = digest(body)
                    return body, entry
            except Failure as exc:
                entry['error'] = exc.code
                if attempt == 4 or retry_delay is None:
                    raise
                if retry_delay > max(0, self.deadline - time.monotonic()):
                    raise
                time.sleep(max(0, retry_delay))
            except (OSError, urllib.error.URLError, socket.timeout) as exc:
                entry['error'] = 'network_error'
                if attempt == 4:
                    raise Failure(5, 'network_error', 'Network or TLS request failed.') from exc
                delay = min(2 ** attempt, 8)
                if delay >= max(0, self.deadline - time.monotonic()):
                    raise Failure(5, 'network_error', 'Network request failed within task budget.') from exc
                time.sleep(delay)
            finally:
                entry['finished_at'] = now()
                try:
                    if slot_entered:
                        slot.__exit__(None, None, None)
                except OSError as exc:
                    entry['error'] = 'storage_error'
                    raise Failure(5, 'storage_error', 'Network slot could not be released.') from exc
                finally:
                    try:
                        self.save()
                    except Failure as exc:
                        entry['error'] = exc.code
                        raise



def retry_after(headers):
    value = headers.get('Retry-After')
    if value:
        try:
            if value.isdigit():
                return int(value)
            return max(0, email.utils.parsedate_to_datetime(value).timestamp() - time.time())
        except (ValueError, TypeError, OverflowError):
            return 60
    reset = headers.get('X-RateLimit-Reset')
    if reset and reset.isdigit():
        return max(0, int(reset) - time.time())
    return 60


def run(build_parser, execute, argv=None):
    r = result('arguments')
    task, args, exit_code = None, None, 0
    try:
        args = build_parser().parse_args(argv)
        require(args.limit >= 0, 'limit must be non-negative.', 'invalid_arguments', 1)
        require(getattr(args, 'command', None), 'A subcommand is required.', 'invalid_arguments', 1)
        override_check()
        r['operation'] = args.command
        r['coverage']['scope'] = args.command
        task = Task(args)
        with task:
            r['source'].update(task_id=task.state['task_id'], task_dir=str(task.path))
            execute(args, task, r)
    except Failure as exc:
        r['status'] = 'error'; r['items'] = []; r['total_hits'] = None
        r['coverage'].update(complete=False, reason=exc.code)
        r['errors'].append({'code': exc.code, 'message': exc.message, **exc.details})
        exit_code = exc.exit_code
    except KeyboardInterrupt:
        r.update(status='error', items=[], total_hits=None, errors=[{'code': 'interrupted', 'message': 'Execution interrupted.'}])
        r['coverage'].update(complete=False, reason='interrupted'); exit_code = 5
    except OSError:
        r.update(status='error', items=[], total_hits=None,
                 errors=[{'code': 'storage_error', 'message': 'Local task storage unavailable.'}])
        r['coverage'].update(complete=False, reason='storage_error'); exit_code = 5
    except Exception:
        r.update(status='error', items=[], total_hits=None, errors=[{'code': 'internal_error', 'message': 'Unexpected execution failure; inspect request_id.'}])
        r['coverage'].update(complete=False, reason='internal_error'); exit_code = 5
    if task:
        r['requests'] = task.requests
    code = emit(r, args.limit if args else 50)
    return exit_code or code


def bootstrap_streams():
    for stream in [sys.stdout, sys.stderr]:
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8', errors='strict', newline='\n')
