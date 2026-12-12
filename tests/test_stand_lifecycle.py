"""Жизненный цикл одноразового стенда: относительные кандидаты, замки, удаление.

Дополняет tests/test_stand_root.py и tests/test_stand_cleanup.py, не переписывая их.
Проверяет поведение, которое нужно раннерам tests/xpi_live.py и tests/tb_compat_probe.py:
свой стенд удаляется целиком, чужой — нет; занятый профиль блокирует удаление;
режим сохранения оставляет только диагностику без ключей и секретов.
"""

import datetime as dt
import json
import os
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import sys
sys.path.insert(0, str(Path(__file__).parent))
import stand_root as sr


class StandCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / 'xpi-e2e-life'
        self.root.mkdir()
        (self.root / 'application.ini').write_text('[App]\nName=Thunderbird\n', encoding='utf-8')

    def tearDown(self):
        self._tmp.cleanup()

    def mark(self, session='sess-life', created='2025-01-01T00:00:00+00:00'):
        return sr.write_marker(self.root, session, created)


class TestRelativeCandidates(StandCase):
    def test_относительный_кандидат_удаляется_и_путь_абсолютный(self):
        self.mark()
        sub = self.root / 'sub'
        sub.mkdir()
        victim = sub / 'file.txt'
        victim.write_text('x', encoding='utf-8')
        plan = sr.plan_cleanup(self.root, ['sub/file.txt'])
        self.assertEqual(plan['refused'], [])
        self.assertEqual(plan['delete'], [str(victim)])
        res = sr.cleanup(self.root, ['sub/file.txt'], dry_run=False)
        self.assertEqual(res['deleted'], [str(victim)])
        self.assertFalse(victim.exists())

    def test_относительный_кандидат_не_зависит_от_cwd(self):
        self.mark()
        (self.root / 'sub').mkdir()
        victim = self.root / 'sub' / 'file.txt'
        victim.write_text('x', encoding='utf-8')
        import os
        previous = os.getcwd()
        os.chdir(self.tmp)
        try:
            res = sr.cleanup(self.root, ['sub/file.txt'], dry_run=False)
        finally:
            os.chdir(previous)
        self.assertEqual(res['deleted'], [str(victim)], res)
        self.assertFalse(victim.exists())

    def test_traversal_по_прежнему_отклоняется(self):
        self.mark()
        outside = self.tmp / 'outside.txt'
        outside.write_text('x', encoding='utf-8')
        res = sr.cleanup(self.root, ['../outside.txt'], dry_run=False)
        self.assertEqual(len(res['refused']), 1)
        self.assertIn('вне root', res['refused'][0]['reason'])
        self.assertTrue(outside.exists())


class TestForbiddenRoots(StandCase):
    def test_профили_macos_и_snap_запрещены(self):
        _, inside = sr.forbidden_roots()
        names = [str(p).replace('\\', '/').lower() for p in inside]
        self.assertTrue(any(n.endswith('library/thunderbird') for n in names), names)
        self.assertTrue(any(n.endswith('snap/thunderbird') for n in names), names)

    def test_каталог_внутри_snap_профиля_отклоняется(self):
        fake = self.tmp / 'snap' / 'thunderbird' / 'xpi-e2e-inside'
        fake.mkdir(parents=True)
        sr.write_marker(fake, 's', '2025-01-01')
        with unittest.mock.patch.object(sr, 'forbidden_roots', lambda: ([], [self.tmp / 'snap' / 'thunderbird'])):
            reasons = sr.check_root(fake, require_app=False)
        self.assertTrue(any('внутри запретного' in r for r in reasons), reasons)


class TestProfileLocks(StandCase):
    def test_lock_в_профиле_находится(self):
        self.mark()
        profile = self.root / 'profile'
        profile.mkdir()
        (profile / 'parent.lock').write_text('', encoding='utf-8')
        locks = sr.active_profile_locks(self.root)
        self.assertEqual(len(locks), 1)
        self.assertIn('parent.lock', locks[0])

    def test_пустой_стенд_без_замков(self):
        self.mark()
        self.assertEqual(sr.active_profile_locks(self.root), [])

    def test_глубже_лимита_не_сканируется(self):
        self.mark()
        deep = self.root / 'a' / 'b' / 'c' / 'd' / 'e'
        deep.mkdir(parents=True)
        (deep / 'parent.lock').write_text('', encoding='utf-8')
        self.assertEqual(sr.active_profile_locks(self.root, max_depth=2), [])


class TestRemoveStand(StandCase):
    def test_чужая_сессия_отклоняется(self):
        self.mark('sess-life')
        res = sr.remove_stand(self.root, 'sess-other', dry_run=False)
        self.assertFalse(res['ok'])
        self.assertEqual(res['refused'], ['маркер принадлежит другой сессии'])
        self.assertTrue(self.root.exists())

    def test_без_маркера_отклоняется(self):
        res = sr.remove_stand(self.root, 'sess-life', dry_run=False)
        self.assertFalse(res['ok'])
        self.assertTrue(res['refused'])
        self.assertTrue(self.root.exists())

    def test_занятый_профиль_блокирует_удаление(self):
        self.mark()
        profile = self.root / 'profile'
        profile.mkdir()
        (profile / 'parent.lock').write_text('', encoding='utf-8')
        res = sr.remove_stand(self.root, 'sess-life', dry_run=False)
        self.assertFalse(res['ok'])
        self.assertTrue(any('профиль занят' in r for r in res['refused']), res)
        self.assertTrue(self.root.exists())

    def test_dry_run_ничего_не_удаляет(self):
        self.mark()
        res = sr.remove_stand(self.root, 'sess-life', dry_run=True)
        self.assertTrue(res['ok'])
        self.assertFalse(res['removed'])
        self.assertTrue(self.root.exists())
        self.assertEqual(res['marker']['session'], 'sess-life')

    def test_свой_стенд_удаляется_целиком(self):
        self.mark()
        (self.root / 'junk.bin').write_text('junk', encoding='utf-8')
        res = sr.remove_stand(self.root, 'sess-life', dry_run=False)
        self.assertTrue(res['ok'], res)
        self.assertTrue(res['removed'])
        self.assertFalse(self.root.exists())


class TestSanitize(StandCase):
    def test_ключи_и_профиль_удаляются_журнал_остаётся(self):
        self.mark()
        (self.root / 'good.key').write_text('secret', encoding='utf-8')
        (self.root / 'good.pem').write_text('cert', encoding='utf-8')
        profile = self.root / 'profile'
        profile.mkdir()
        (profile / 'prefs.js').write_text('pref();', encoding='utf-8')
        (self.root / 'seed.log').write_text('phase seed ok', encoding='utf-8')
        (self.root / 'restart-diagnostics.jsonl').write_text('{"ok":true}', encoding='utf-8')
        res = sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        self.assertTrue(res['ok'], res)
        self.assertFalse((self.root / 'good.key').exists())
        self.assertFalse((self.root / 'good.pem').exists())
        self.assertFalse(profile.exists())
        self.assertTrue((self.root / 'seed.log').exists())
        self.assertTrue((self.root / 'restart-diagnostics.jsonl').exists())
        self.assertTrue((self.root / sr.MARKER).exists())
        self.assertIn('seed.log', res['kept'])

    def test_журнал_с_авторизацией_не_сохраняется(self):
        self.mark()
        (self.root / 'ui.log').write_text('Authorization: Basic YWxpY2U6c2VjcmV0\n', encoding='utf-8')
        res = sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        self.assertFalse((self.root / 'ui.log').exists())
        self.assertTrue(any('ui.log' in item and 'секрет' in item for item in res['removed']), res)

    def test_чужая_сессия_ничего_не_трогает(self):
        self.mark('sess-life')
        victim = self.root / 'good.key'
        victim.write_text('secret', encoding='utf-8')
        res = sr.sanitize_stand(self.root, 'other', dry_run=False)
        self.assertFalse(res['ok'])
        self.assertTrue(victim.exists())

    def test_dry_run_перечисляет_но_не_удаляет(self):
        self.mark()
        victim = self.root / 'good.key'
        victim.write_text('secret', encoding='utf-8')
        res = sr.sanitize_stand(self.root, 'sess-life', dry_run=True)
        self.assertTrue(victim.exists())
        self.assertTrue(any('good.key' in item for item in res['removed']), res)


class TestExpired(StandCase):
    def test_старый_стенд_в_отчёте_свежий_нет(self):
        scratch = self.tmp
        old = scratch / 'xpi-e2e-old'
        old.mkdir()
        sr.write_marker(old, 'sess-old', (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=25)).isoformat())
        fresh = scratch / 'xpi-e2e-fresh'
        fresh.mkdir()
        sr.write_marker(fresh, 'sess-fresh', dt.datetime.now(dt.timezone.utc).isoformat())
        report = sr.expired_stands(scratch, ttl_hours=24)
        roots = [item['root'] for item in report]
        self.assertEqual(len(report), 1, report)
        self.assertIn(str(old), roots)
        self.assertEqual(report[0]['session'], 'sess-old')
        self.assertGreater(report[0]['age_hours'], 24)

    def test_битый_маркер_пропускается(self):
        bad = self.tmp / 'xpi-e2e-bad'
        bad.mkdir()
        (bad / sr.MARKER).write_text('{oops', encoding='utf-8')
        self.assertEqual(sr.expired_stands(self.tmp), [])

    def test_нет_каталога_scratch(self):
        self.assertEqual(sr.expired_stands(self.tmp / 'absent'), [])


class TestNote(StandCase):
    def test_отметка_пишется_рядом_со_стендом(self):
        self.mark()
        note = sr.pending_cleanup_note(self.root, 'sess-life', 'timeout')
        self.assertTrue(note.exists())
        self.assertEqual(note.parent, self.root.parent)
        data = json.loads(note.read_text(encoding='utf-8'))
        self.assertEqual(data['session'], 'sess-life')
        self.assertEqual(data['reason'], 'timeout')

    def test_нет_родителя_ошибка(self):
        ghost = self.tmp / 'absent' / 'xpi-e2e-ghost'
        with self.assertRaises(ValueError):
            sr.pending_cleanup_note(ghost, 'sess-life', 'timeout')


class TestQaConfigBoundary(StandCase):
    def test_qa_config_отказывает_без_маркера(self):
        app = self.root / 'app'
        app.mkdir()
        (app / 'application.ini').write_text('[App]\nName=Thunderbird\n', encoding='utf-8')
        from disposable_tb_app import qa_config
        with self.assertRaises(AssertionError):
            qa_config(self.root, app, '// test\n')

    def test_qa_config_работает_в_своём_стенде(self):
        self.mark()
        app = self.root / 'app'
        app.mkdir()
        (app / 'application.ini').write_text('[App]\nName=Thunderbird\n', encoding='utf-8')
        from disposable_tb_app import qa_config
        qa_config(self.root, app, '// isolated test\n')
        pref = app / 'defaults' / 'pref' / 'ews-isolated-qa.js'
        self.assertTrue(pref.is_file())
        self.assertIn('pref("general.config.filename", "ews-live-qa.cfg");', pref.read_text(encoding='utf-8'))
        self.assertTrue((app / 'ews-live-qa.cfg').is_file())


class TestNestedPayload(StandCase):
    """Режим сохранения не должен прятать ключ или секрет во вложенном каталоге диагностики."""

    def test_вложенный_ключ_и_секрет_удаляются(self):
        self.mark()
        deep = self.root / 'logs' / 'deep'
        deep.mkdir(parents=True)
        (deep / 'client.key').write_text('PRIVATE', encoding='utf-8')
        (deep / 'trace.log').write_text('Authorization: Basic dXNlcjpwYXNz\n', encoding='utf-8')
        (self.root / 'logs' / 'keep.log').write_text('phase=ok\n', encoding='utf-8')
        res = sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        self.assertFalse((deep / 'client.key').exists(), 'вложенный ключ сохранён')
        self.assertFalse((deep / 'trace.log').exists(), 'вложенный секрет сохранён')
        self.assertTrue((self.root / 'logs' / 'keep.log').exists())
        self.assertTrue(any('logs/deep/client.key' in item for item in res['removed']), res['removed'])
        self.assertTrue(any('logs/deep/trace.log' in item and 'секрет' in item for item in res['removed']), res['removed'])

    def test_вложенный_профиль_удаляется(self):
        self.mark()
        nested = self.root / 'logs' / 'profile'
        nested.mkdir(parents=True)
        (nested / 'prefs.js').write_text('pref();', encoding='utf-8')
        sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        self.assertFalse(nested.exists())


class TestWiderPayload(StandCase):
    """Ключи контейнеров и хранилища логинов не должны переживать режим сохранения."""

    def test_p12_и_хранилища_логинов_удаляются(self):
        self.mark()
        (self.root / 'client.p12').write_text('bundle', encoding='utf-8')
        (self.root / 'key4.db').write_text('sqlite', encoding='utf-8')
        (self.root / 'logins.json').write_text('{"logins": []}', encoding='utf-8')
        sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        for name in ('client.p12', 'key4.db', 'logins.json'):
            self.assertFalse((self.root / name).exists(), name)

    def test_регистр_маркера_секрета_не_обходит_проверку(self):
        self.mark()
        (self.root / 'run.log').write_text('{"encryptedPassword": "AAAA"}', encoding='utf-8')
        res = sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        self.assertFalse((self.root / 'run.log').exists(), res)
        self.assertTrue(any('run.log' in item for item in res['removed']), res['removed'])


class TestCleanupRecheck(StandCase):
    """Пропуск на повторной проверке обязан быть виден в отчёте, а не исчезать."""

    def test_пропуск_на_повторной_проверке_попадает_в_refused(self):
        self.mark()
        victim = self.root / 'victim.txt'
        victim.write_text('x', encoding='utf-8')
        plan = {'delete': [str(victim)], 'refused': []}
        with unittest.mock.patch.object(sr, 'plan_cleanup', lambda *a, **k: dict(plan)), \
                unittest.mock.patch.object(sr, '_is_reparse', lambda p: Path(p) == victim):
            res = sr.cleanup(self.root, ['victim.txt'], dry_run=False)
        self.assertEqual(res['deleted'], [])
        self.assertTrue(any('повторная проверка' in item['reason'] for item in res['refused']), res['refused'])
        self.assertTrue(victim.exists(), 'пропущенный путь не должен удаляться')

    def test_обычный_путь_по_прежнему_удаляется(self):
        """Положительный контроль: тот же код с настоящей проверкой удаляет файл."""
        self.mark()
        victim = self.root / 'victim.txt'
        victim.write_text('x', encoding='utf-8')
        res = sr.cleanup(self.root, ['victim.txt'], dry_run=False)
        self.assertEqual(res['deleted'], [str(victim)])
        self.assertFalse(victim.exists())


class TestLockReparse(StandCase):
    """Сканер замков не должен заходить в junction/symlink-каталог."""

    def _junction(self, link, target):
        import subprocess
        try:
            subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(target)],
                           capture_output=True, check=False)
        except Exception:
            return False
        return Path(link).exists()

    def test_junction_каталог_не_сканируется(self):
        self.mark()
        outside = self.tmp / 'outside-profile'
        outside.mkdir()
        (outside / 'parent.lock').write_text('', encoding='utf-8')
        link = self.root / 'profile'
        if not self._junction(link, outside):
            self.skipTest('нет прав на junction')
        self.assertEqual(sr.active_profile_locks(self.root), [])

    def test_настоящий_lock_рядом_с_junction_виден(self):
        self.mark()
        profile = self.root / 'profile'
        profile.mkdir()
        (profile / 'parent.lock').write_text('', encoding='utf-8')
        self.assertEqual([Path(p).as_posix() for p in sr.active_profile_locks(self.root)],
                         ['profile/parent.lock'])


class TestFutureCreated(StandCase):
    def test_дата_в_будущем_попадает_в_отчёт_как_аномалия(self):
        now = dt.datetime(2026, 12, 12, 12, 0, tzinfo=dt.timezone.utc)
        ahead = self.tmp / 'xpi-e2e-ahead'
        ahead.mkdir()
        sr.write_marker(ahead, 'sess-ahead', (now + dt.timedelta(hours=48)).isoformat())
        report = sr.expired_stands(self.tmp, ttl_hours=24, now=now)
        self.assertEqual(len(report), 1, report)
        self.assertEqual(report[0]['anomaly'], 'created в будущем')
        self.assertLess(report[0]['age_hours'], 0)


class TestNonPrefixRoot(StandCase):
    def test_корень_без_префикса_не_удаляется(self):
        other = self.tmp / 'not-a-stand'
        other.mkdir()
        (other / sr.MARKER).write_text(json.dumps({'session': 'sess-life', 'created': '2025-01-01T00:00:00+00:00',
                                                   'project': sr.PROJECT}), encoding='utf-8')
        res = sr.remove_stand(other, 'sess-life', dry_run=False)
        self.assertFalse(res['ok'])
        self.assertTrue(other.exists())


class TestCleanupErrors(StandCase):
    """Сбой удаления обязан быть виден в refused, а не проглатываться."""

    def test_ошибка_удаления_файла_попадает_в_refused(self):
        self.mark()
        victim = self.root / 'victim.txt'
        victim.write_text('x', encoding='utf-8')
        with unittest.mock.patch.object(Path, 'unlink', side_effect=PermissionError('locked')):
            res = sr.cleanup(self.root, ['victim.txt'], dry_run=False)
        self.assertEqual(res['deleted'], [])
        self.assertTrue(any('удаление не удалось' in item['reason'] for item in res['refused']), res['refused'])
        self.assertTrue(victim.exists())

    def test_ошибка_удаления_каталога_попадает_в_refused(self):
        self.mark()
        sub = self.root / 'sub'
        sub.mkdir()
        (sub / 'a.txt').write_text('x', encoding='utf-8')
        with unittest.mock.patch.object(sr.shutil, 'rmtree', side_effect=OSError('busy')):
            res = sr.cleanup(self.root, ['sub'], dry_run=False)
        self.assertEqual(res['deleted'], [])
        self.assertTrue(any('удаление не удалось' in item['reason'] for item in res['refused']), res['refused'])
        self.assertTrue(sub.exists())

    def test_положительный_контроль_без_сбоя_удаляет(self):
        self.mark()
        victim = self.root / 'victim.txt'
        victim.write_text('x', encoding='utf-8')
        res = sr.cleanup(self.root, ['victim.txt'], dry_run=False)
        self.assertEqual(res['deleted'], [str(victim)])
        self.assertEqual(res['refused'], [])


class TestSanitizeTraversal(StandCase):
    """Ссылка внутри каталога диагностики не должна выводить удаление за пределы стенда."""

    def _link(self, link, target):
        """Настоящая ссылка на каталог: junction на Windows, symlink на прочих ОС.

        Голый skipTest на Linux CI оставлял бы разыменование ссылок непроверенным,
        поэтому пробуем оба способа и пропускаем, только если не вышел ни один.
        """
        import subprocess
        try:
            subprocess.run(['cmd', '/c', 'mklink', '/J', str(link), str(target)],
                           capture_output=True, check=False)
        except Exception:
            pass
        if Path(link).exists():
            return True
        try:
            os.symlink(str(target), str(link), target_is_directory=True)
        except (OSError, NotImplementedError):
            return False
        return Path(link).exists()

    def _prepare(self):
        self.mark()
        outside = self.tmp / 'secret-outside'
        outside.mkdir()
        (outside / 'client.key').write_text('PRIVATE', encoding='utf-8')
        logs = self.root / 'logs'
        logs.mkdir()
        (logs / 'keep.log').write_text('phase=ok\n', encoding='utf-8')
        return outside, logs

    def test_junction_наружу_не_разыменовывается(self):
        outside, logs = self._prepare()
        link = logs / 'outside'
        if not self._link(link, outside):
            self.skipTest('нет прав на junction и symlink')
        res = sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        self.assertTrue((outside / 'client.key').exists(), 'содержимое вне стенда удалено')
        self.assertTrue(any('logs/outside' in item for item in res['refused']), res['refused'])
        self.assertTrue((logs / 'keep.log').exists())

    def test_ссылка_на_каталог_распознаётся_и_без_junction(self):
        """Тот же путь без прав на junction: подмена _is_reparse на конкретный каталог."""
        outside, logs = self._prepare()
        fake_link = logs / 'outside'
        fake_link.mkdir()
        (fake_link / 'client.key').write_text('PRIVATE', encoding='utf-8')
        real = sr._is_reparse
        with unittest.mock.patch.object(sr, '_is_reparse',
                                        lambda p: True if Path(p) == fake_link else real(p)):
            res = sr.sanitize_stand(self.root, 'sess-life', dry_run=False)
        self.assertTrue((fake_link / 'client.key').exists())
        self.assertTrue(any('logs/outside' in item for item in res['refused']), res['refused'])


class TestLockReparseMock(StandCase):
    """Проверка пропуска reparse-каталога в сканере замков без прав на junction."""

    def test_reparse_каталог_пропускается(self):
        self.mark()
        profile = self.root / 'profile'
        profile.mkdir()
        (profile / 'parent.lock').write_text('', encoding='utf-8')
        real = sr._is_reparse
        with unittest.mock.patch.object(sr, '_is_reparse',
                                        lambda p: True if Path(p) == profile else real(p)):
            self.assertEqual(sr.active_profile_locks(self.root), [])
        self.assertEqual([Path(p).as_posix() for p in sr.active_profile_locks(self.root)],
                         ['profile/parent.lock'])


class TestNonPrefixBoundaries(StandCase):
    def _manual_marker(self, root, session='sess-old', created='2020-01-01T00:00:00+00:00'):
        (root / sr.MARKER).write_text(json.dumps({'session': session, 'created': created,
                                                  'project': sr.PROJECT}), encoding='utf-8')

    def test_expired_stands_игнорирует_каталог_без_префикса(self):
        other = self.tmp / 'not-a-stand'
        other.mkdir()
        self._manual_marker(other)
        self.assertEqual(sr.expired_stands(self.tmp, ttl_hours=24), [])

    def test_положительный_контроль_стенд_с_префиксом_в_отчёте(self):
        """Тот же набор данных, но с префиксом: отчёт обязан его видеть."""
        old = self.tmp / 'xpi-e2e-old'
        old.mkdir()
        self._manual_marker(old)
        report = sr.expired_stands(self.tmp, ttl_hours=24)
        self.assertEqual([item['root'] for item in report], [str(old)], report)

    def test_sanitize_отказывает_корню_без_префикса(self):
        other = self.tmp / 'not-a-stand'
        other.mkdir()
        self._manual_marker(other, session='sess-life', created='2025-01-01T00:00:00+00:00')
        victim = other / 'client.key'
        victim.write_text('PRIVATE', encoding='utf-8')
        res = sr.sanitize_stand(other, 'sess-life', dry_run=False)
        self.assertFalse(res['ok'])
        self.assertTrue(victim.exists())


class TestCreatedParsing(StandCase):
    def test_нестроковая_дата_не_ломает_отчёт(self):
        bad = self.tmp / 'xpi-e2e-numdate'
        bad.mkdir()
        (bad / sr.MARKER).write_text(json.dumps({'session': 's', 'created': 1700000000,
                                                 'project': sr.PROJECT}), encoding='utf-8')
        self.assertEqual(sr.expired_stands(self.tmp), [])
        self.assertIsNone(sr._parse_created(1700000000))
        self.assertIsNone(sr._parse_created(''))
        self.assertIsNone(sr._parse_created(None))


if __name__ == '__main__':
    unittest.main()