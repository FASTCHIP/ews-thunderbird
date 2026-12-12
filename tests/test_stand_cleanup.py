
import unittest, tempfile, os, subprocess
from pathlib import Path
import sys; sys.path.insert(0, str(Path(__file__).parent))
from stand_root import plan_cleanup, cleanup, write_marker

class TestStandCleanup(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / 'xpi-e2e-clean'
        self.root.mkdir()
        (self.root / 'application.ini').write_text('[App]\n', encoding='utf-8')
        write_marker(str(self.root), 's', '2026-12-12T10:00:00+03:00')

    def tearDown(self):
        self._tmp.cleanup()

    def _mkfile(self, name='f.txt'):
        p = self.root / name; p.write_text('x', encoding='utf-8'); return p

    def test_обычный_файл_внутри_delete(self):
        f = self._mkfile()
        r = plan_cleanup(str(self.root), [str(f)])
        self.assertIn(str(f), r['delete']); self.assertEqual(r['refused'], [])

    def test_вложенный_каталог_delete(self):
        d = self.root / 'sub'; d.mkdir(); (d / 'a.txt').write_text('x', encoding='utf-8')
        r = plan_cleanup(str(self.root), [str(d)])
        self.assertIn(str(d), r['delete'])

    def test_вне_root_refused(self):
        ext = Path(self._tmp.name) / 'outside.txt'; ext.write_text('x', encoding='utf-8')
        r = plan_cleanup(str(self.root), ['../outside.txt', str(ext)])
        self.assertEqual(len(r['refused']), 2)
        for item in r['refused']:
            self.assertIn('вне root', item['reason'])
        self.assertTrue(ext.exists())

    def test_root_как_кандидат_refused(self):
        r = plan_cleanup(str(self.root), [str(self.root)])
        self.assertEqual(len(r['refused']), 1)
        self.assertIn('совпадает с root', r['refused'][0]['reason'])

    def test_несуществующий_кандидат_refused(self):
        miss = str(self.root / 'no_such')
        r = plan_cleanup(str(self.root), [miss])
        self.assertEqual(len(r['refused']), 1)
        self.assertIn('нет такого пути', r['refused'][0]['reason'])

    def test_dry_run_ничего_не_удаляет(self):
        f = self._mkfile()
        res = cleanup(str(self.root), [str(f)], dry_run=True)
        self.assertEqual(res['deleted'], [])
        self.assertIn(str(f), res['planned'])
        self.assertTrue(f.exists())
        self.assertTrue(res['dry_run'])

    def test_cleanup_удаляет_только_разрешённое(self):
        f = self._mkfile()
        d = self.root / 'sub'; d.mkdir(); (d / 'a.txt').write_text('x', encoding='utf-8')
        ext = Path(self._tmp.name) / 'outside.txt'; ext.write_text('x', encoding='utf-8')
        res = cleanup(str(self.root), [str(f), str(d), '../outside.txt'], dry_run=False)
        self.assertFalse(f.exists()); self.assertFalse(d.exists())
        self.assertEqual(len(res['refused']), 1); self.assertTrue(ext.exists())

    def test_без_маркера_root_refused(self):
        r2 = Path(self._tmp.name) / 'no-marker'; r2.mkdir()
        f = r2 / 'f.txt'; f.write_text('x', encoding='utf-8')
        res = cleanup(str(r2), [str(f)], dry_run=False)
        self.assertEqual(res['deleted'], [])
        self.assertIn('root_refused', res); self.assertTrue(f.exists())

    def test_symlink_junction_refused(self):
        target = self.root / 'target'; target.mkdir()
        link = self.root / 'link'
        try:
            subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(target)], capture_output=True)
        except Exception:
            pass
        if not link.exists():
            try:
                os.symlink(str(target), str(link))
            except OSError:
                self.skipTest('нет прав на ссылки')
        r = plan_cleanup(str(self.root), [str(link)])
        self.assertEqual(len(r['refused']), 1)
        self.assertIn('symlink/junction', r['refused'][0]['reason'])

    def test_naive_plan_не_ловит_вне_root(self):
        ext = Path(self._tmp.name) / 'outside.txt'; ext.write_text('x', encoding='utf-8')
        def naive_plan(root, candidates):
            return {'delete': [str(c) for c in candidates if (Path(c) if Path(c).is_absolute() else Path(root) / c).exists()], 'refused': []}
        self.assertIn('../outside.txt', naive_plan(str(self.root), ['../outside.txt'])['delete'])
        r = plan_cleanup(str(self.root), ['../outside.txt'])
        self.assertEqual(len(r['refused']), 1)

if __name__ == '__main__':
    unittest.main()