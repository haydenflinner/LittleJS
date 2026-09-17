"""Local SQLite snapshot log for eval-world.

IndexedDB stays the working copy. This file is the durable on-disk log the
dev server exposes at /api/world/sqlite — no cloud, no tokens.
"""
from __future__ import annotations

import hashlib
import os
import sqlite3
import threading
import time
from typing import Any

KIND_RE_OK = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-'


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sanitize_kind(kind: str | None) -> str:
    raw = (kind or 'auto').strip() or 'auto'
    if not raw or len(raw) > 64 or any(c not in KIND_RE_OK for c in raw):
        raise ValueError(f'invalid snapshot kind: {kind!r}')
    return raw


class SqliteWorldStore:
    def __init__(self, path: str):
        self.path = os.path.abspath(path)
        parent = os.path.dirname(self.path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.execute(
            '''CREATE TABLE IF NOT EXISTS snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                payload BLOB NOT NULL
            )'''
        )
        self._conn.execute(
            'CREATE INDEX IF NOT EXISTS idx_snapshots_kind_id ON snapshots(kind, id)'
        )
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def status(self) -> dict[str, Any]:
        return {
            'configured': True,
            'backend': 'sqlite',
            'path': self.path,
        }

    def last_sha(self, kind: str) -> str | None:
        kind = sanitize_kind(kind)
        with self._lock:
            row = self._conn.execute(
                'SELECT sha256 FROM snapshots WHERE kind = ? ORDER BY id DESC LIMIT 1',
                (kind,),
            ).fetchone()
        return row[0] if row else None

    def append_snapshot(self, payload: bytes, kind: str = 'auto') -> dict[str, Any]:
        kind = sanitize_kind(kind)
        digest = sha256_hex(payload)
        last = self.last_sha(kind)
        if last == digest:
            return {'skipped': True, 'sha256': digest, 'kind': kind, 'backend': 'sqlite'}
        snapshot_id = f'{kind}-{digest[:16]}'
        now = int(time.time() * 1000)
        with self._lock:
            self._conn.execute(
                'INSERT INTO snapshots (kind, sha256, created_at, payload) VALUES (?, ?, ?, ?)',
                (kind, digest, now, payload),
            )
            self._conn.commit()
        return {
            'skipped': False,
            'sha256': digest,
            'id': snapshot_id,
            'kind': kind,
            'backend': 'sqlite',
        }

    def read_latest(self, kind: str = 'auto') -> tuple[str, bytes]:
        kind = sanitize_kind(kind)
        with self._lock:
            row = self._conn.execute(
                'SELECT id, sha256, payload FROM snapshots WHERE kind = ? ORDER BY id DESC LIMIT 1',
                (kind,),
            ).fetchone()
        if not row:
            raise FileNotFoundError(f'No sqlite snapshot for kind={kind}')
        sid, digest, payload = row
        if isinstance(payload, memoryview):
            payload = payload.tobytes()
        if not isinstance(payload, (bytes, bytearray)):
            payload = bytes(payload)
        return f'{kind}-{digest[:16]}', bytes(payload)

    def delete_kind(self, kind: str) -> int:
        kind = sanitize_kind(kind)
        with self._lock:
            cur = self._conn.execute('DELETE FROM snapshots WHERE kind = ?', (kind,))
            self._conn.commit()
            return cur.rowcount
