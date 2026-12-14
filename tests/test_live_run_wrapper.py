"""Offline checks for live_run.py. No Thunderbird, real archives, or network."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


RUNNER = Path(__file__).resolve().parents[1] / 'scripts' / 'live_run.py'


def load_runner():
    spec = importlib.util.spec_from_file_location('offline_live_run', RUNNER)
    if spec is None or spec.loader is None:
        raise ImportError(f'Cannot load live test runner: {RUNNER}')
    loader = spec.loader
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


class TestLiveWrapper(unittest.TestCase):
    def setUp(self):
        self.m = load_runner()
        self.tmp = tempfile.TemporaryDirectory(prefix='ews-runner-')
        self.addCleanup(self.tmp.cleanup)
        self.enterContext(contextlib.chdir(self.tmp.name))
        self.child = self.enterContext(patch.object(
            self.m.subprocess, 'run', side_effect=AssertionError('no child processes')))
        for name in ['scripts', 'dist', 'tests', 'tools/tb158', 'audit/live-g97']:
            Path(name).mkdir(parents=True, exist_ok=True)
        for name in ['scripts/live_run.py', 'tests/xpi_live.py', 'tools/tb140-installer.exe',
                     'tools/7z.exe', 'tools/tb158/thunderbird.exe' if os.name == 'nt'
                     else 'tools/tb158/thunderbird']:
            Path(name).touch()
        Path('tools/tb158/application.ini').write_text(
            '[App]\nName=Thunderbird\nVersion=158.0\n', encoding='utf8')
        self.candidate = Path('candidate.xpi')
        self.candidate.write_bytes(b'isolated candidate')
        self.dist = self.m.DIST
        self.dist.write_bytes(b'isolated baseline')
        self.sha = hashlib.sha256(self.dist.read_bytes()).hexdigest()
        self.register(self.sha)
        self.audit = Path('audit/live-g97')
        self.argv = ['live_run.py', '--label', 'g97', '--candidate', str(self.candidate),
                     '--case', 'organizer158']

    def register(self, digest):
        value = {'releases': {self.m.RELEASE: {'sha256': digest, 'file': self.dist.as_posix()}}}
        Path('tests/baselines.json').write_text(json.dumps(value), encoding='utf8')

    def call(self, *extra):
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(sys, 'argv', self.argv + list(extra)), \
             contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            try:
                code = self.m.main()
            except SystemExit as exc:
                code = exc.code
        self.child.assert_not_called()
        self.assertEqual(self.dist.read_bytes(), b'isolated baseline')
        self.assertEqual(self.candidate.read_bytes(), b'isolated candidate')
        return code, stdout.getvalue(), stderr.getvalue()

    def refusal(self, fragment, *extra):
        code, _, err = self.call(*extra)
        self.assertEqual(code, 2, err)
        self.assertIn(fragment, err)
        self.assertFalse((self.audit / 'summary.json').exists())

    def test_help(self):
        code, text, _ = self.call('--help')
        self.assertEqual(code, 0)
        self.assertIn('--candidate', text)

    def test_argument_validation(self):
        for flag, value in [('--label', '../g11'), ('--label', 'g9'), ('--label', 'g99a'),
                            ('--cases', 'missing'), ('--cases', 'organizer158'),
                            ('--cases', 'reader158,reader158')]:
            with self.subTest(value=value):
                self.refusal(flag, flag, value)

    def test_plan_six_unique_cases_no_files_created(self):
        before = set(Path('.').rglob('*'))
        cases = ['organizer158', 'planner140', 'planner158', 'meetings158', 'reader158', 'roster158']
        code, text, err = self.call('--cases', ','.join(cases[1:]), '--dry-run')
        self.assertEqual(code, 0, err)
        plan = json.loads(text)
        self.assertTrue(plan['dryRun'])
        self.assertEqual(plan['EWS_FIX_QA_DIR'], Path('tests').resolve().as_uri() + '/')
        self.assertEqual(list(plan['commands']), cases)
        for name, cmd in plan['commands'].items():
            self.assertEqual(cmd[cmd.index('--expect-tb') + 1], '140.15.0' if name.endswith('140') else '158.0')
            self.assertEqual(Path(cmd[cmd.index('--result') + 1]), self.audit / (name + '.json'))
            self.assertEqual('--seed-installer' in cmd, name not in ('planner140', 'reader158'))
        self.assertEqual(set(Path('.').rglob('*')), before)

    def test_local_rejects_escape_or_missing_file(self):
        for name in [Path('candidate.xpi').resolve(), Path('tests/../candidate.xpi')]:
            with self.assertRaises(ValueError):
                self.m.local(name)
        with self.assertRaisesRegex(ValueError, 'файл не найден'):
            self.m.existing_file(Path('missing.xpi'), 'test')

    def test_link_target_rejected_even_without_link_privileges(self):
        # Exercise the canonical-path check even on Windows without SeCreateSymbolicLink.
        with patch.object(Path, 'resolve', return_value=Path.cwd() / 'different.xpi'):
            with self.assertRaisesRegex(ValueError, 'ссылку'):
                self.m.local(self.candidate)
        alias = Path('alias.xpi')
        try:
            alias.symlink_to(self.candidate)
        except (NotImplementedError, OSError):
            return
        self.refusal('ссылку', '--candidate', str(alias))

    def test_preflight_validates_archive_and_refuses_mismatch(self):
        with patch.object(sys, 'argv', self.argv):
            args, names = self.m.arguments()
        self.assertEqual(self.m.preflight(args, names, self.audit, self.m.sha256(self.candidate)), self.sha)
        self.register('0' * 64)
        self.refusal('SHA-256')

    def test_stale_stage_and_busy_lock_not_overwritten(self):
        for path, error in [(self.m.STAGE, 'временный файл'), (self.m.LOCK, 'Другой запуск')]:
            with self.subTest(path=path):
                path.write_bytes(b'other session')
                self.refusal(error)
                self.assertEqual(path.read_bytes(), b'other session')
                path.unlink()

    def test_rejects_existing_output_and_corrupt_backup(self):
        for name, error in [('organizer158.json', 'Артефакт'), ('organizer158.log', 'Артефакт'),
                            (f'dist-{self.m.RELEASE}.backup.xpi', 'резервная копия'), ('candidate.txt', 'SHA-256')]:
            with self.subTest(name=name):
                path = self.audit / name
                path.write_bytes(b'previous')
                self.refusal(error)
                self.assertEqual(path.read_bytes(), b'previous')
                self.assertFalse(self.m.LOCK.exists())
                path.unlink()


if __name__ == '__main__':
    unittest.main()
