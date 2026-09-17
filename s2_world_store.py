"""S2-backed eval-world snapshots: chunking, reassembly, and HTTP to s2.dev.

The browser never talks to S2. This module is the only place an access token is used.
IndexedDB stays the working copy; S2 is a throttled snapshot log (auto + milestones).
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import ssl
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

# Stay under S2's 1 MiB metered batch/record cap (8 + headers + body).
MAX_METERED_BYTES = 1024 * 1024
CHUNK_BODY_BYTES = 900 * 1024
ACCOUNT_API = 'https://a.s2.dev/v1'
AUTO_RETENTION_SECS = 28 * 24 * 3600  # free-tier max; keeps rolling autos cheap


def metered_record_bytes(headers: list[list[str]], body: bytes) -> int:
    header_bytes = sum(len(k.encode()) + len(v.encode()) for k, v in headers)
    return 8 + 2 * len(headers) + header_bytes + len(body)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def header_map(record: dict) -> dict[str, str]:
    out = {}
    for pair in record.get('headers') or []:
        if isinstance(pair, (list, tuple)) and len(pair) >= 2:
            out[str(pair[0])] = str(pair[1])
    return out


def decode_body(record: dict) -> bytes:
    body = record.get('body')
    if body is None or body == '':
        return b''
    if isinstance(body, bytes):
        return body
    # S2 `s2-format: base64` round-trips binary as a base64 string in JSON.
    try:
        return base64.b64decode(body, validate=True)
    except Exception:
        return str(body).encode('utf-8')


def build_snapshot_records(payload: bytes, snapshot_id: str, kind: str) -> list[dict]:
    """Gzip (or any) bytes → ordered records: chunks then a manifest."""
    digest = sha256_hex(payload)
    n = max(1, (len(payload) + CHUNK_BODY_BYTES - 1) // CHUNK_BODY_BYTES) if payload else 1
    records = []
    if not payload:
        chunks = [b'']
        n = 1
    else:
        chunks = [payload[i:i + CHUNK_BODY_BYTES] for i in range(0, len(payload), CHUNK_BODY_BYTES)]
        n = len(chunks)
    for i, chunk in enumerate(chunks):
        headers = [
            ['kind', 'chunk'],
            ['id', snapshot_id],
            ['i', str(i)],
            ['n', str(n)],
            ['sha', digest],
            ['stream-kind', kind],
        ]
        records.append({'headers': headers, 'body': chunk})
    manifest = {
        'id': snapshot_id,
        'sha256': digest,
        'bytes': len(payload),
        'chunks': n,
        'kind': kind,
    }
    records.append({
        'headers': [
            ['kind', 'manifest'],
            ['id', snapshot_id],
            ['n', str(n)],
            ['sha', digest],
            ['stream-kind', kind],
        ],
        'body': json.dumps(manifest, separators=(',', ':')).encode('utf-8'),
    })
    return records


def pack_batches(records: list[dict]) -> list[list[dict]]:
    batches: list[list[dict]] = []
    current: list[dict] = []
    used = 0
    for rec in records:
        size = metered_record_bytes(rec['headers'], rec['body'])
        if size > MAX_METERED_BYTES:
            raise ValueError(f'record exceeds S2 1 MiB cap ({size} bytes)')
        if current and used + size > MAX_METERED_BYTES:
            batches.append(current)
            current = []
            used = 0
        current.append(rec)
        used += size
    if current:
        batches.append(current)
    return batches


def records_to_append_json(batch: list[dict]) -> dict:
    out = []
    for rec in batch:
        out.append({
            'headers': rec['headers'],
            'body': base64.b64encode(rec['body']).decode('ascii'),
        })
    return {'records': out}


def find_latest_complete_snapshot(records_oldest_first: list[dict]) -> tuple[str, bytes] | None:
    """Walk newest-first; return (snapshot_id, payload) for the latest complete snapshot."""
    by_id: dict[str, dict[int, bytes]] = {}
    manifests: list[dict] = []
    for rec in records_oldest_first:
        meta = header_map(rec)
        kind = meta.get('kind')
        sid = meta.get('id')
        if not sid:
            continue
        if kind == 'chunk':
            try:
                i = int(meta.get('i', '0'))
            except ValueError:
                continue
            by_id.setdefault(sid, {})[i] = decode_body(rec)
        elif kind == 'manifest':
            manifests.append(meta)
    for meta in reversed(manifests):
        sid = meta['id']
        try:
            n = int(meta.get('n', '0'))
        except ValueError:
            continue
        parts = by_id.get(sid) or {}
        if n <= 0 or any(i not in parts for i in range(n)):
            continue
        payload = b''.join(parts[i] for i in range(n))
        expected = meta.get('sha')
        if expected and sha256_hex(payload) != expected:
            continue
        return sid, payload
    return None


def load_dotenv_files(paths: list[str]) -> None:
    for raw in paths:
        path = os.path.abspath(raw)
        if not os.path.isfile(path):
            continue
        with open(path, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                key, _, val = line.partition('=')
                key = key.strip()
                val = val.strip().strip('"').strip("'")
                if key and key not in os.environ:
                    os.environ[key] = val


class S2NotConfigured(Exception):
    pass


class S2Client:
    def __init__(self, token: str | None = None, basin: str | None = None):
        self.token = (token if token is not None else os.environ.get('S2_ACCESS_TOKEN') or '').strip()
        self.basin = (basin if basin is not None else os.environ.get('S2_BASIN') or '').strip()
        self.stream_auto = (os.environ.get('S2_STREAM_AUTO') or 'evalworld/auto').strip()
        self.stream_milestone = (os.environ.get('S2_STREAM_MILESTONE') or 'evalworld/milestones').strip()
        self._ensured: set[str] = set()

    def configured(self) -> bool:
        return bool(self.token and self.basin)

    def status(self) -> dict[str, Any]:
        return {
            'configured': self.configured(),
            'basin': self.basin if self.configured() else None,
            'streams': {
                'auto': self.stream_auto,
                'milestone': self.stream_milestone,
            },
            'autoRetentionDays': AUTO_RETENTION_SECS / 86400,
        }

    def stream_for(self, kind: str) -> str:
        return self.stream_milestone if kind == 'milestone' else self.stream_auto

    def _basin_url(self, path: str) -> str:
        return f'https://{self.basin}.b.s2.dev/v1{path}'

    def _headers(self, extra: dict | None = None) -> dict[str, str]:
        h = {
            'Authorization': f'Bearer {self.token}',
            'Accept': 'application/json',
        }
        if extra:
            h.update(extra)
        return h

    def _request(self, method: str, url: str, body: bytes | None = None, extra_headers: dict | None = None) -> tuple[int, Any]:
        headers = self._headers(extra_headers)
        if body is not None:
            headers.setdefault('Content-Type', 'application/json')
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        ctx = ssl.create_default_context()
        try:
            with urllib.request.urlopen(req, context=ctx, timeout=120) as resp:
                raw = resp.read()
                if not raw:
                    return resp.status, None
                ctype = resp.headers.get('Content-Type', '')
                if 'json' in ctype or raw[:1] in (b'{', b'['):
                    return resp.status, json.loads(raw.decode('utf-8'))
                return resp.status, raw
        except urllib.error.HTTPError as e:
            err_body = e.read()
            parsed: Any
            try:
                parsed = json.loads(err_body.decode('utf-8'))
            except Exception:
                parsed = {'message': err_body.decode('utf-8', errors='replace')}
            msg = parsed.get('message') if isinstance(parsed, dict) else str(parsed)
            raise RuntimeError(f'S2 {method} {url} → {e.code}: {msg}') from e

    def ensure_ready(self, kind: str) -> None:
        if not self.configured():
            raise S2NotConfigured('Set S2_ACCESS_TOKEN and S2_BASIN (see LittleJS/.env.example)')
        stream = self.stream_for(kind)
        if stream in self._ensured:
            return
        self._ensure_basin()
        self._ensure_stream(stream, kind)
        self._ensured.add(stream)

    def _ensure_basin(self) -> None:
        url = f'{ACCOUNT_API}/basins/{urllib.parse.quote(self.basin, safe="")}'
        try:
            self._request('PUT', url, json.dumps({}).encode('utf-8'))
            return
        except RuntimeError:
            pass
        create_url = f'{ACCOUNT_API}/basins'
        try:
            self._request('POST', create_url, json.dumps({'basin': self.basin}).encode('utf-8'))
        except RuntimeError as e:
            # Already exists is fine; anything else bubbles with a hint.
            if '409' not in str(e) and 'already' not in str(e).lower():
                raise

    def _ensure_stream(self, stream: str, kind: str) -> None:
        if kind == 'milestone':
            retention: dict[str, Any] = {'infinite': {}}
        else:
            retention = {'age': int(os.environ.get('S2_AUTO_RETENTION_SECS') or AUTO_RETENTION_SECS)}
        config = {'storage_class': 'standard', 'retention_policy': retention}
        quoted = urllib.parse.quote(stream, safe='')
        url = self._basin_url(f'/streams/{quoted}')
        try:
            self._request('PUT', url, json.dumps(config).encode('utf-8'))
            return
        except RuntimeError as e:
            if kind == 'milestone' and 'retention' in str(e).lower():
                config['retention_policy'] = {'age': AUTO_RETENTION_SECS}
                self._request('PUT', url, json.dumps(config).encode('utf-8'))
                return
            raise

    def last_manifest_sha(self, kind: str) -> str | None:
        stream = self.stream_for(kind)
        quoted = urllib.parse.quote(stream, safe='')
        url = self._basin_url(f'/streams/{quoted}/records?tail_offset=32&count=32')
        try:
            status, data = self._request('GET', url, extra_headers={'s2-format': 'base64'})
        except RuntimeError as e:
            if '416' in str(e) or '404' in str(e):
                return None
            raise
        recs = (data or {}).get('records') or []
        for rec in reversed(recs):
            meta = header_map(rec)
            if meta.get('kind') == 'manifest':
                return meta.get('sha')
        return None

    def append_snapshot(self, payload: bytes, kind: str = 'auto') -> dict[str, Any]:
        self.ensure_ready(kind)
        digest = sha256_hex(payload)
        last = self.last_manifest_sha(kind)
        if last == digest:
            return {'skipped': True, 'sha256': digest, 'kind': kind}
        snapshot_id = f'{kind}-{digest[:16]}'
        records = build_snapshot_records(payload, snapshot_id, kind)
        acks = []
        quoted = urllib.parse.quote(self.stream_for(kind), safe='')
        url = self._basin_url(f'/streams/{quoted}/records')
        for batch in pack_batches(records):
            body = json.dumps(records_to_append_json(batch)).encode('utf-8')
            _, ack = self._request('POST', url, body, extra_headers={'s2-format': 'base64'})
            acks.append(ack)
        return {'skipped': False, 'sha256': digest, 'id': snapshot_id, 'kind': kind, 'acks': acks}

    def read_latest(self, kind: str = 'auto') -> tuple[str, bytes]:
        self.ensure_ready(kind)
        quoted = urllib.parse.quote(self.stream_for(kind), safe='')
        # Newest complete snapshot is at the tail; 256 records covers ~220 MiB of chunks.
        url = self._basin_url(f'/streams/{quoted}/records?tail_offset=256&count=256')
        try:
            _, data = self._request('GET', url, extra_headers={'s2-format': 'base64'})
        except RuntimeError as e:
            if '416' in str(e):
                raise FileNotFoundError('No S2 snapshots yet') from e
            raise
        recs = (data or {}).get('records') or []
        found = find_latest_complete_snapshot(recs)
        if not found:
            raise FileNotFoundError('No complete S2 snapshot in recent tail')
        return found
