#!/usr/bin/env python3
"""Local dev server for the eval-world game.

Replaces plain `python -m http.server`: that server sends no cache-control
headers at all, so Chrome falls back to heuristic caching and will happily
keep serving a stale copy of a file we just edited (hit repeatedly during
dev — one file staying stale while its neighbors refresh is what broke
slide drawing after the IndexedDB switchover). This server just adds
`Cache-Control: no-store` to every response so that can't happen again.

Also meant as the starting point for a real dev backend later — add routes
by giving DevRequestHandler more do_GET/do_POST logic, or add middleware-ish
behavior on DevServer.

World backup: the browser POSTs/GETs /api/world/sqlite. Snapshots live in a
local SQLite file (see SQLITE_WORLD_PATH). IndexedDB is still the working copy.
"""
import hashlib
import http.server
import json
import os
import sys
import traceback
from urllib.parse import parse_qs, urlparse

from sqlite_world_store import SqliteWorldStore, sanitize_kind

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8004

_HERE = os.path.dirname(os.path.abspath(__file__))
_DB_PATH = os.environ.get('SQLITE_WORLD_PATH') or os.path.join(_HERE, 'data', 'evalworld.sqlite')
_store = SqliteWorldStore(_DB_PATH)


def _kind_from_query(query: str) -> str:
    qs = parse_qs(query)
    return sanitize_kind((qs.get('kind') or ['auto'])[0])


class DevRequestHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith('/api/world/'):
            self._handle_world_api('GET', parsed)
            return
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith('/api/world/'):
            self._handle_world_api('POST', parsed)
            return
        self.send_error(404, 'Not found')

    def do_DELETE(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith('/api/world/'):
            self._handle_world_api('DELETE', parsed)
            return
        self.send_error(404, 'Not found')

    def _read_body(self) -> bytes:
        n = int(self.headers.get('Content-Length') or 0)
        return self.rfile.read(n) if n else b''

    def _send_json(self, code: int, payload: dict):
        raw = json.dumps(payload).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _send_bytes(self, code, payload, content_type, extra=None):
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(payload)))
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(payload)

    def _handle_world_api(self, method: str, parsed):
        path = parsed.path
        # Keep /api/world/s2 as an alias so older clients still hit sqlite.
        is_backup = path in ('/api/world/sqlite', '/api/world/s2')
        is_status = path in ('/api/world/sqlite/status', '/api/world/s2/status')
        try:
            if is_status and method == 'GET':
                self._send_json(200, _store.status())
                return
            if is_backup and method == 'GET':
                kind = _kind_from_query(parsed.query)
                snapshot_id, payload = _store.read_latest(kind)
                self._send_bytes(200, payload, 'application/gzip', {
                    'X-Eval-World-Id': snapshot_id,
                    'X-Eval-World-Sha256': hashlib.sha256(payload).hexdigest(),
                    'X-Eval-World-Kind': kind,
                    'X-Eval-World-Backend': 'sqlite',
                })
                return
            if is_backup and method == 'POST':
                kind = _kind_from_query(parsed.query)
                body = self._read_body()
                if not body:
                    self._send_json(400, {'error': 'empty body'})
                    return
                result = _store.append_snapshot(body, kind)
                self._send_json(200, result)
                return
            if is_backup and method == 'DELETE':
                kind = _kind_from_query(parsed.query)
                deleted = _store.delete_kind(kind)
                self._send_json(200, {'deleted': deleted, 'kind': kind})
                return
            self._send_json(404, {'error': 'unknown /api/world route'})
        except ValueError as e:
            self._send_json(400, {'error': str(e)})
        except FileNotFoundError as e:
            self._send_json(404, {'error': str(e)})
        except Exception as e:
            traceback.print_exc()
            self._send_json(502, {'error': str(e)})


class DevServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True


def main():
    with DevServer(('', PORT), DevRequestHandler) as httpd:
        print(f'Serving {os.getcwd()} on http://localhost:{PORT} (caching disabled; sqlite {_DB_PATH})')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\nShutting down.')


if __name__ == '__main__':
    main()
