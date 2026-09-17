import hashlib
import os
import unittest

from s2_world_store import (
    build_snapshot_records,
    find_latest_complete_snapshot,
    header_map,
    pack_batches,
    records_to_append_json,
    sha256_hex,
)


class ChunkingTests(unittest.TestCase):
    def test_roundtrip_empty(self):
        recs = build_snapshot_records(b'', 'id-empty', 'auto')
        found = find_latest_complete_snapshot(recs)
        self.assertIsNotNone(found)
        sid, payload = found
        self.assertEqual(sid, 'id-empty')
        self.assertEqual(payload, b'')

    def test_roundtrip_multi_chunk(self):
        payload = bytes(range(256)) * 4000  # 1_024_000 bytes → 2 chunks at 900KiB
        recs = build_snapshot_records(payload, 'id-big', 'auto')
        kinds = [header_map(r)['kind'] for r in recs]
        self.assertEqual(kinds[-1], 'manifest')
        self.assertGreaterEqual(len(recs), 3)
        found = find_latest_complete_snapshot(recs)
        self.assertEqual(found[0], 'id-big')
        self.assertEqual(found[1], payload)
        self.assertEqual(sha256_hex(found[1]), hashlib.sha256(payload).hexdigest())

    def test_prefers_latest_complete_manifest(self):
        first = build_snapshot_records(b'aaa', 'old', 'auto')
        second = build_snapshot_records(b'bbb', 'new', 'auto')
        incomplete = build_snapshot_records(b'ccc', 'partial', 'auto')[:-1]  # drop manifest
        found = find_latest_complete_snapshot(first + second + incomplete)
        self.assertEqual(found[0], 'new')
        self.assertEqual(found[1], b'bbb')

    def test_rejects_sha_mismatch(self):
        recs = build_snapshot_records(b'hello', 'x', 'auto')
        recs[0]['body'] = b'HELLO'
        self.assertIsNone(find_latest_complete_snapshot(recs))

    def test_batches_stay_under_cap(self):
        payload = os.urandom(2_000_000)
        recs = build_snapshot_records(payload, 'id', 'milestone')
        batches = pack_batches(recs)
        self.assertGreater(len(batches), 1)
        from s2_world_store import MAX_METERED_BYTES, metered_record_bytes
        for batch in batches:
            total = sum(metered_record_bytes(r['headers'], r['body']) for r in batch)
            self.assertLessEqual(total, MAX_METERED_BYTES)

    def test_append_json_is_base64(self):
        recs = build_snapshot_records(b'hi', 'id', 'auto')
        body = records_to_append_json(recs[:1])
        self.assertIn('records', body)
        self.assertNotEqual(body['records'][0]['body'], 'hi')


if __name__ == '__main__':
    unittest.main()
