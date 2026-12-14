"""Диагностика parent.lock на синтетическом стенде, без запуска Thunderbird."""

import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import stand_root as sr


class TestWindowsLockProbe(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir='.')
        self.addCleanup(tmp.cleanup)
        self.sandbox = Path(tmp.name).absolute()
        self.root = self.sandbox / 'xpi-e2e-lock'
        self.profile = self.root / 'profile'
        self.profile.mkdir(parents=True)
        self.lock = self.profile / 'parent.lock'
        self.lock.touch()
        # Синтетический стенд создаётся внутри копии проекта; check_root не подменяем.
        self.start_patch(patch.object(sr, 'forbidden_roots', return_value=([], [])))
        self.marker = sr.write_marker(self.root, 'sess-lock', '2025-01-01')

    def start_patch(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def probe(self, session='sess-lock', **opts):
        return sr.probe_windows_profile_lock(self.root, session, **opts)

    def mock_windows(self, **kwargs):
        # Не менять os.name самого pathlib на других платформах.
        self.start_patch(patch.object(sr, 'os', SimpleNamespace(
            name='nt', path=os.path, lstat=os.lstat, scandir=os.scandir, environ=os.environ)))
        return self.start_patch(patch.object(sr, '_windows_exclusive_lock_open', **kwargs))

    def assertRefused(self, result):
        self.assertIsNone(result['held'], result)
        self.assertTrue(result['refused'], result)

    def test_только_явное_включение(self):
        native = self.mock_windows(return_value=False)
        self.assertRefused(self.probe())
        self.assertRefused(self.probe(enabled=1))
        native.assert_not_called()

    def test_другая_платформа(self):
        native = self.mock_windows(return_value=False)
        sr.os.name = 'posix'
        self.assertRefused(self.probe(enabled=True))
        native.assert_not_called()

    def test_открытие_или_конфликт_не_меняют_политику_очистки(self):
        native = self.mock_windows()
        marker = self.marker.read_bytes()
        for held in (False, True):
            with self.subTest(held=held):
                native.reset_mock(return_value=True)
                native.return_value = held
                self.assertEqual(self.probe(enabled=True), {'held': held, 'refused': []})
                native.assert_called_once()
                self.assertEqual(native.call_args.args[0], self.lock)
                self.assertEqual(self.lock.read_bytes(), b'')
                self.assertEqual(self.marker.read_bytes(), marker)
        self.assertFalse(sr.remove_stand(self.root, 'sess-lock')['ok'])
        self.assertFalse(sr.sanitize_stand(self.root, 'sess-lock', dry_run=False)['ok'])
        self.assertTrue(self.lock.exists())

    def test_отказ_проверки_корня_и_чужая_сессия(self):
        native = self.mock_windows(return_value=False)
        self.assertRefused(self.probe(session='other', enabled=True))
        self.assertRefused(self.probe(session='', enabled=True))
        with patch.object(sr, 'forbidden_roots', return_value=([], [self.sandbox])):
            self.assertRefused(self.probe(enabled=True))
        self.marker.unlink()
        self.assertRefused(self.probe(enabled=True))
        native.assert_not_called()

    def test_небезопасные_имена(self):
        native = self.mock_windows(return_value=False)
        for root in (self.root / '..' / self.root.name, str(self.root) + ':stream',
                     str(self.root) + '.', str(self.root) + ' ', self.root / 'NUL.txt',
                     r'\\?\C:\xpi-e2e-lock', r'\\server\share\xpi-e2e-lock'):
            with self.subTest(root=root):
                self.assertRefused(sr.probe_windows_profile_lock(root, 'sess-lock', enabled=True))
        native.assert_not_called()

    def test_только_существующий_пустой_файл_с_точным_именем(self):
        native = self.mock_windows(return_value=False)
        self.lock.write_bytes(b'nonempty')
        self.assertRefused(self.probe(enabled=True))
        self.lock.unlink()
        for name in ('.parentlock', 'Parent.Lock'):
            (self.profile / name).touch()
            self.assertRefused(self.probe(enabled=True))
        (self.profile / 'Parent.Lock').unlink()
        self.lock.mkdir()
        self.assertRefused(self.probe(enabled=True))
        native.assert_not_called()

    def test_symlink_и_junction_в_предках_и_целевых_путях(self):
        native = self.mock_windows(return_value=False)
        real_lstat = Path.lstat
        for path in (self.sandbox, self.root, self.profile, self.marker, self.lock):
            for reparse in (False, True):
                with self.subTest(path=path, reparse=reparse):
                    def lstat(p):
                        st = real_lstat(p)
                        if p != path:
                            return st
                        return SimpleNamespace(
                            st_mode=st.st_mode if reparse else stat.S_IFLNK,
                            st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT if reparse else 0)

                    with patch.object(Path, 'lstat', lstat):
                        self.assertRefused(self.probe(enabled=True))
        native.assert_not_called()

    def test_отказ_проверки_не_считается_занятым_замком(self):
        native = self.mock_windows()
        for error in (PermissionError('denied'), ValueError('проверка недоступна')):
            with self.subTest(error=error):
                native.side_effect = error
                self.assertRefused(self.probe(enabled=True))

    def test_изменение_маркера_отменяет_результат(self):
        original = self.marker.read_bytes()
        native = self.mock_windows()
        for held in (False, True):
            with self.subTest(held=held):
                def change_marker(*_):
                    # Тот же JSON и владелец, но другие байты маркера.
                    self.marker.write_bytes(original + b' ')
                    return held

                native.side_effect = change_marker
                self.assertRefused(self.probe(enabled=True))
                self.marker.write_bytes(original)

    def test_изменение_замка_отменяет_результат(self):
        def change_lock(*_):
            self.lock.write_bytes(b'changed')
            return False

        self.mock_windows(side_effect=change_lock)
        self.assertRefused(self.probe(enabled=True))

    @unittest.skipUnless(os.name == 'nt', 'нужен Windows')
    def test_win32_отсутствие_api_и_отказ_доступа(self):
        with patch.dict(sys.modules, {'_winapi': None}):
            self.assertRefused(self.probe(enabled=True))
        with patch('_winapi.CreateFile', side_effect=OSError(13, 'denied', str(self.lock), 5)):
            self.assertRefused(self.probe(enabled=True))

    @unittest.skipUnless(os.name == 'nt', 'нужен Windows')
    def test_настоящий_win32_на_синтетическом_файле(self):
        from _winapi import CloseHandle, CreateFile

        self.assertEqual(self.probe(enabled=True), {'held': False, 'refused': []})
        handle = CreateFile(str(self.lock), 0xC0000000, 0, 0, 3, 0, 0)
        try:
            self.assertEqual(self.probe(enabled=True), {'held': True, 'refused': []})
        finally:
            CloseHandle(handle)
        self.assertEqual(self.probe(enabled=True), {'held': False, 'refused': []})
        self.assertEqual(self.lock.read_bytes(), b'')


if __name__ == '__main__':
    unittest.main()
