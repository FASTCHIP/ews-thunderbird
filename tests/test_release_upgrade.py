"""Capabilities, upgrade chains and the baseline CLI gate."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests'))
from release_registry import (BaselineError, capabilities, check_all, check_fixtures, entries,  # noqa: E402
                              entry_flag, has_variant, require, successors, supports, validate_upgrade)

BL = json.loads((ROOT / 'tests' / 'baselines.json').read_text(encoding='utf8'))
AID = BL['addonId']
TMP = os.environ.get('TMPDIR') or os.environ.get('TEMP') or tempfile.gettempdir()


def _zip(tmp, aid=AID, ver='0.6.8'):
    p = Path(tmp) / 'cand.xpi'
    manifest = {'manifest_version': 2, 'name': 'x', 'version': ver,
                'applications': {'gecko': {'id': aid, 'strict_min_version': '140.15.0', 'strict_max_version': '163.*'}}}
    with zipfile.ZipFile(p, 'w') as archive:
        archive.writestr('manifest.json', json.dumps(manifest))
        archive.writestr('blob', os.urandom(1500))
    return str(p)


class TestCapabilities(unittest.TestCase):
    def test_040_caps(self):
        self.assertEqual(capabilities('0.4.0'), {'reader', 'meetings', 'planner', 'preset'})

    def test_require_organizer_fails(self):
        with self.assertRaises(BaselineError) as ctx:
            require('0.4.0', 'organizer')
        self.assertTrue(str(ctx.exception).startswith('workflow organizer not supported by 0.4.0'))

    def test_require_roster_ok(self):
        require('0.6.7', 'roster')

    def test_unknown_baseline(self):
        with self.assertRaises(BaselineError) as ctx:
            capabilities('nope')
        self.assertTrue(str(ctx.exception).startswith('unknown baseline: '))


class TestSuccessors(unittest.TestCase):
    def test_065_successors(self):
        chain = successors('0.6.5')
        self.assertIn('0.6.6', chain)
        self.assertIn('0.6.7', chain)

    def test_067_successor_candidate(self):
        self.assertEqual(successors('0.6.7'), ['0.6.8', 'candidate'])

    def test_068_successor_candidate(self):
        self.assertEqual(successors('0.6.8'), ['0.6.9', 'candidate'])
        require('0.6.8', 'roster')

    def test_069_successor_candidate(self):
        self.assertEqual(successors('0.6.9'), ['0.7.0', 'candidate'])
        require('0.6.9', 'roster')

    def test_070_successor_candidate(self):
        self.assertEqual(successors('0.7.0'), ['0.7.1', 'candidate'])
        require('0.7.0', 'roster')

    def test_071_successor_candidate(self):
        self.assertEqual(successors('0.7.1'), ['0.8.2', 'candidate'])
        require('0.7.1', 'roster')

    def test_082_successor_candidate(self):
        self.assertEqual(successors('0.8.2'), ['candidate'])
        require('0.8.2', 'roster')

    def test_tb158_no_successors(self):
        self.assertEqual(successors('0.6.3-tb158'), [])


class TestLines(unittest.TestCase):
    def test_supports(self):
        self.assertTrue(supports('0.2.0', 140))
        self.assertFalse(supports('0.6.0', 158))
        self.assertTrue(supports('0.6.1', 158))
        with self.assertRaises(BaselineError):
            supports('0.6.7', 999)

    def test_variants_and_flags(self):
        self.assertTrue(has_variant('0.6.3'))
        self.assertFalse(has_variant('0.6.7'))
        self.assertTrue(entry_flag('0.6.0', 'presetPatch'))
        self.assertFalse(entry_flag('0.6.7', 'presetPatch'))


class TestValidateUpgrade(unittest.TestCase):
    def test_valid_paths(self):
        validate_upgrade('0.6.5', '0.6.7')
        validate_upgrade('0.6.6', '0.6.7')
        validate_upgrade('0.6.7', '0.6.8')
        validate_upgrade('0.6.8', '0.6.9')
        validate_upgrade('0.6.9', '0.7.0')
        validate_upgrade('0.7.0', '0.7.1')
        validate_upgrade('0.7.1', '0.8.2')
        with self.assertRaises(BaselineError):
            validate_upgrade('0.7.0', '0.8.2')
        with self.assertRaises(BaselineError):
            validate_upgrade('0.6.9', '0.7.1')

    def test_candidate_required(self):
        with self.assertRaises(BaselineError) as ctx:
            validate_upgrade('0.6.7', 'candidate')
        self.assertTrue(str(ctx.exception).startswith('candidate archive required: '))

    def test_backward_blocked(self):
        with self.assertRaises(BaselineError) as ctx:
            validate_upgrade('0.6.6', '0.6.5')
        self.assertTrue(str(ctx.exception).startswith('upgrade path not allowed: '))

    def test_skip_not_allowed(self):
        with self.assertRaises(BaselineError) as ctx:
            validate_upgrade('0.6.4', '0.6.6')
        self.assertTrue(str(ctx.exception).startswith('upgrade path not allowed: '))


class TestCandidate(unittest.TestCase):
    def test_candidate_ok(self):
        with tempfile.TemporaryDirectory(dir=TMP) as tmp:
            validate_upgrade('0.6.7', 'candidate', candidate=_zip(tmp))

    def test_id_mismatch(self):
        with tempfile.TemporaryDirectory(dir=TMP) as tmp:
            with self.assertRaises(BaselineError) as ctx:
                validate_upgrade('0.6.7', 'candidate', candidate=_zip(tmp, aid='other@x.io'))
            self.assertIn('candidate addon id mismatch', str(ctx.exception))

    def test_missing_file(self):
        with self.assertRaises(BaselineError) as ctx:
            validate_upgrade('0.6.7', 'candidate', candidate=str(Path(TMP) / 'no-such-file.xpi'))
        self.assertTrue(str(ctx.exception).startswith('candidate archive required: '))


class TestFixtures(unittest.TestCase):
    def test_audited_fixture_verified(self):
        result = check_fixtures()
        self.assertTrue(result['ok'], result['problems'])
        tags = [entry['tag'] for entry in result['checked']]
        self.assertEqual(tags, ['audited-0.1.0'])
        self.assertTrue(result['checked'][0]['sha256'].startswith('9b451c61'))

    def test_tampered_fixture_fails(self):
        data = json.loads(json.dumps(BL))
        data['fixtures']['audited-0.1.0']['sha256'] = '0' * 64
        result = check_fixtures(baselines=data)
        self.assertFalse(result['ok'])
        self.assertTrue(result['problems'][0].startswith('audited-0.1.0: baseline hash mismatch'))

    def test_fixture_missing_archive_fails(self):
        data = json.loads(json.dumps(BL))
        data['fixtures']['audited-0.1.0']['file'] = 'dist/no-such-fixture.xpi'
        result = check_fixtures(baselines=data)
        self.assertFalse(result['ok'])
        self.assertTrue(result['problems'][0].startswith('audited-0.1.0: '))

    def test_missing_section_fails_closed(self):
        data = json.loads(json.dumps(BL))
        del data['fixtures']
        result = check_fixtures(baselines=data)
        self.assertFalse(result['ok'])
        self.assertEqual(result['checked'], [])
        self.assertEqual(result['problems'], ['fixtures section missing or empty'])

    def test_empty_section_fails_closed(self):
        data = json.loads(json.dumps(BL))
        data['fixtures'] = {}
        result = check_fixtures(baselines=data)
        self.assertFalse(result['ok'])
        self.assertEqual(result['problems'], ['fixtures section missing or empty'])

    def test_fixture_is_not_a_release_baseline(self):
        self.assertNotIn('audited-0.1.0', entries())
        tags = [entry['tag'] for entry in check_all()['checked']]
        self.assertNotIn('audited-0.1.0', tags)
        self.assertEqual(len(tags) + len(check_all()['skipped']), len(entries()))


class TestCheckAll(unittest.TestCase):
    def test_default(self):
        result = check_all()
        self.assertTrue(result['ok'])
        self.assertEqual(result['problems'], [])
        self.assertEqual(len(result['checked']) + len(result['skipped']), len(entries()))
        for entry in result['checked']:
            self.assertTrue(entry.get('tag') and entry.get('version') and entry.get('sha256') and entry.get('path'))

    def test_expect_tb_skip(self):
        result = check_all(expect_tb='140.15.0')
        self.assertTrue(result['ok'])
        self.assertEqual(result['problems'], [])
        checked = {entry['tag'] for entry in result['checked']}
        skipped = set(result['skipped'])
        self.assertIn('0.6.3-tb158', skipped)
        self.assertNotIn('0.6.3-tb158', checked)
        self.assertIn('0.6.7', checked)

    def test_expect_tb_unknown_line_fails_closed(self):
        result = check_all(expect_tb="139.0.0")
        self.assertFalse(result["ok"])
        self.assertEqual(result["checked"], [])
        self.assertTrue(any("no baseline for Thunderbird 139.0.0" in problem for problem in result["problems"]))

    def test_bad_sha(self):
        data = json.loads(json.dumps(BL))
        tag = next(iter(data['releases']))
        data['releases'][tag]['sha256'] = '0' * 64
        result = check_all(baselines=data)
        self.assertFalse(result['ok'])
        self.assertTrue(any(problem.startswith(tag + ':') for problem in result['problems']))
        self.assertGreater(len(result['checked']), 1)


class TestCLI(unittest.TestCase):
    def test_082_roster_previous_cli(self):
        cli = [sys.executable, '-B', str(ROOT/'tests/xpi_live.py'), '--roster', '--previous-release']
        for previous, expected in [('0.7.0', 0), ('0.7.1', 0), ('0.8.2', 2), ('0.5.0', 2), ('0.6.3-tb158', 2)]:
            with self.subTest(previous=previous):
                result = subprocess.run(cli + [previous, '--help'], cwd=ROOT, capture_output=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                if expected:
                    self.assertIn(b'--previous-release', result.stderr)

    SCRIPT = str(ROOT / 'tests' / 'check_baselines.py')

    def test_json_ok(self):
        run = subprocess.run([sys.executable, self.SCRIPT, '--json'], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertTrue(json.loads(run.stdout)['ok'])

    def test_json_bad(self):
        data = json.loads(json.dumps(BL))
        tag = next(iter(data['releases']))
        data['releases'][tag]['sha256'] = '0' * 64
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, dir=TMP, encoding='utf8') as handle:
            json.dump(data, handle)
            path = handle.name
        try:
            run = subprocess.run([sys.executable, self.SCRIPT, '--baselines', path, '--json'], capture_output=True, text=True)
            self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
            self.assertFalse(json.loads(run.stdout)['ok'])
        finally:
            os.unlink(path)

    def test_text_output(self):
        run = subprocess.run([sys.executable, self.SCRIPT], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('RESULT: OK', run.stdout)
        self.assertIn('checked=', run.stdout)


class TestSourceRegression(unittest.TestCase):
    def test_no_hardcoded_release_table(self):
        import ast
        source = (ROOT / 'tests' / 'xpi_live.py').read_text(encoding='utf8')
        tree = ast.parse(source)
        hexish = __import__('re').compile(r'^[0-9a-f]{64}$')
        tagish = __import__('re').compile(r'^0\.\d+\.\d+(-tb158)?$')
        for node in ast.walk(tree):
            if isinstance(node, ast.Dict):
                keys = [k.value for k in node.keys if isinstance(k, ast.Constant) and isinstance(k.value, str)]
                values = [v.value for v in node.values if isinstance(v, ast.Constant) and isinstance(v.value, str)]
                self.assertFalse(any(tagish.match(k) for k in keys) and any(hexish.match(v) for v in values),
                                 'hardcoded tag->sha256 table at line %d' % node.lineno)
            if isinstance(node, (ast.List, ast.Tuple)):
                items = [e.value for e in node.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
                self.assertLess(sum(1 for item in items if tagish.match(item)), 3,
                                'hardcoded release list at line %d' % node.lineno)


if __name__ == '__main__':
    unittest.main()