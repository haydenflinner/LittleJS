import os
import tempfile
import unittest

from sqlite_world_store import SqliteWorldStore, sanitize_kind, sha256_hex


class SqliteWorldStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'world.sqlite')
        self.store = SqliteWorldStore(self.path)

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_roundtrip(self):
        payload = b'\x1f\x8b' + os.urandom(200)
        result = self.store.append_snapshot(payload, 'auto')
        self.assertFalse(result['skipped'])
        sid, got = self.store.read_latest('auto')
        self.assertEqual(got, payload)
        self.assertEqual(result['sha256'], sha256_hex(payload))
        self.assertEqual(sid, result['id'])

    def test_skip_duplicate(self):
        payload = b'hello-world'
        a = self.store.append_snapshot(payload, 'auto')
        b = self.store.append_snapshot(payload, 'auto')
        self.assertFalse(a['skipped'])
        self.assertTrue(b['skipped'])
        self.assertEqual(self.store.last_sha('auto'), sha256_hex(payload))

    def test_kinds_are_separate(self):
        self.store.append_snapshot(b'aaa', 'auto')
        self.store.append_snapshot(b'bbb', 'e2e')
        _, auto = self.store.read_latest('auto')
        _, e2e = self.store.read_latest('e2e')
        self.assertEqual(auto, b'aaa')
        self.assertEqual(e2e, b'bbb')

    def test_latest_wins(self):
        self.store.append_snapshot(b'one', 'auto')
        self.store.append_snapshot(b'two', 'auto')
        _, got = self.store.read_latest('auto')
        self.assertEqual(got, b'two')

    def test_empty_read(self):
        with self.assertRaises(FileNotFoundError):
            self.store.read_latest('missing')

    def test_delete_kind(self):
        self.store.append_snapshot(b'x', 'e2e')
        self.assertEqual(self.store.delete_kind('e2e'), 1)
        with self.assertRaises(FileNotFoundError):
            self.store.read_latest('e2e')

    def test_rejects_bad_kind(self):
        with self.assertRaises(ValueError):
            sanitize_kind('../etc')
        with self.assertRaises(ValueError):
            self.store.append_snapshot(b'x', 'no spaces')


if __name__ == '__main__':
    unittest.main()
