
import unittest, tempfile, json
from pathlib import Path
from unittest.mock import patch
import sys; sys.path.insert(0, str(Path(__file__).parent))
import stand_root as sr


class TestStandRoot(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def _mk(self, name='xpi-e2e-test'):
        d = self.tmp / name; d.mkdir(); return d

    def test_marker_payload_три_ключа_и_проект(self):
        p = sr.marker_payload('s1', '2025-01-01')
        self.assertEqual(set(p), {'session', 'created', 'project'})
        self.assertEqual(p['project'], sr.PROJECT)

    def test_write_read_marker_основной_цикл(self):
        d = self._mk()
        path = sr.write_marker(d, 'sess1', '2025-06-01')
        self.assertTrue(path.name == sr.MARKER and path.exists())
        m = sr.read_marker(d)
        self.assertEqual(m['session'], 'sess1')
        self.assertEqual(m['created'], '2025-06-01')

    def test_read_marker_битый_json(self):
        d = self._mk(); (d / sr.MARKER).write_text('{bad', encoding='utf-8')
        self.assertIsNone(sr.read_marker(d))

    def test_read_marker_чужой_проект(self):
        d = self._mk()
        (d / sr.MARKER).write_text(json.dumps({'session': 's', 'created': 'c', 'project': 'other'}), encoding='utf-8')
        self.assertIsNone(sr.read_marker(d))

    def test_read_marker_пустой_session(self):
        d = self._mk()
        (d / sr.MARKER).write_text(json.dumps({'session': '', 'created': 'c', 'project': sr.PROJECT}), encoding='utf-8')
        self.assertIsNone(sr.read_marker(d))

    def test_read_marker_нет_файла(self):
        self.assertIsNone(sr.read_marker(self._mk()))

    def test_write_marker_valueerror_без_префикса(self):
        d = self.tmp / 'plain-dir'; d.mkdir()
        with self.assertRaises(ValueError):
            sr.write_marker(d, 's', 'c')

    def test_check_root_несуществующий_путь(self):
        self.assertTrue(sr.check_root(self.tmp / 'no-such'))

    def test_check_root_без_маркера(self):
        d = self._mk(); (d / 'application.ini').touch()
        reasons = sr.check_root(d, require_marker=True)
        self.assertTrue(any('маркер' in r.lower() or 'marker' in r.lower() for r in reasons))

    def test_check_root_после_write_marker_нет_application_ini(self):
        d = self._mk(); sr.write_marker(d, 's', 'c')
        reasons = sr.check_root(d, require_app=True)
        self.assertTrue(any('application.ini' in r for r in reasons))

    def test_check_root_полный_стенд_пустой_список(self):
        d = self._mk(); sr.write_marker(d, 's', 'c'); (d / 'application.ini').touch()
        self.assertEqual(sr.check_root(d), [])

    def test_check_root_require_marker_false(self):
        d = self._mk(); (d / 'application.ini').touch()
        self.assertEqual(sr.check_root(d, require_app=True, require_marker=False), [])

    def test_check_root_внутри_запретного(self):
        parent = self.tmp / 'forbidden'; parent.mkdir()
        d = parent / 'xpi-e2e-test'; d.mkdir()
        sr.write_marker(d, 's', 'c'); (d / 'application.ini').touch()
        with patch.object(sr, 'forbidden_roots', lambda: ([], [parent])):
            reasons = sr.check_root(d)
        self.assertTrue(any('внутри запретного' in r for r in reasons))

    def test_check_root_совпадает_с_запретным(self):
        d = self._mk(); sr.write_marker(d, 's', 'c'); (d / 'application.ini').touch()
        with patch.object(sr, 'forbidden_roots', lambda: ([d], [])):
            reasons = sr.check_root(d)
        self.assertTrue(any('совпадает' in r for r in reasons))

    def test_is_stand_root_истина_после_подготовки(self):
        d = self._mk(); sr.write_marker(d, 's', 'c'); (d / 'application.ini').touch()
        self.assertTrue(sr.is_stand_root(d))

    def test_is_stand_root_ложь_без_маркера(self):
        d = self._mk(); sr.write_marker(d, 's', 'c')
        (d / sr.MARKER).unlink()
        self.assertFalse(sr.is_stand_root(d))

    def test_check_root_reparse_в_предках(self):
        d = self._mk(); sr.write_marker(d, 's', 'c'); (d / 'application.ini').touch()
        with patch.object(sr, '_is_reparse', lambda p: True):
            reasons = sr.check_root(d)
        self.assertTrue(any('symlink/junction' in r for r in reasons), reasons)


if __name__ == '__main__':
    unittest.main()