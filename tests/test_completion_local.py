"""Offline EWS qualification. Run explicitly, not from unittest discovery.

python -B tests/test_completion_local.py --out PATH --scratch PATH --chromium EXE --sha-lib SHA256_MIN_JS

No downloads; the host shim uses a pinned local SHA-256 implementation.
The receipt distinguishes the browser path from optional unit regressions.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OLD = ROOT / 'dist' / 'ews-calendar-0.7.1.xpi'
DRIVER = ROOT / 'tests' / 'test_native_screen.cjs'
OLD_SHA = '3b4db0ce74e538fa11bf0e6e3cec9e57bf2df0c4ccc49a4b5b992310575f09a2'
LIB_SHA = 'ba93f4e2e21d8908a1306d49c0d90056f43d2b1f5eb45ec0a1d0371ea849a050'
REQUIRED = (
    '0.7.1 lost reply from location editor',
    '0.7.1 to candidate original journal',
    'shorten remaining including selected',
    'extend remaining including selected',
    'unchanged length',
    'remaining count changed after preview',
    'series discard',
    'series audience changed',
    'series cancelled',
    'series end from third',
    'unknown exceptions',
    'retract cancellation',
    'unverified exception audience',
    'cannot truncate before first',
    'series reply lost',
    'series journal after restart',
    'series narrow screen',
    'leap year preview',
    'personal leap year create readback',
    'personal leap year changed month',
    'read selected duplicate',
    'discard',
    'changed order',
    'changed bytes',
    'delete second',
    'add',
    'text',
    'native format veto',
    'rights revoked',
    'reply lost',
    'reopen reconcile',
    'read fingerprint drift before review',
    'read without modify',
    'retract link',
    'no trusted directory',
    'no operations authority',
    'expired read grant',
    'retract approved action',
    'review cancelled by edit',
    'lost body response',
    'recover through original journal list',
    'conflict after restart',
    'files narrow screen',
    'restricted channel',
    'single',
    'pair',
    'no access',
    'partial',
    'revoked',
    'unconfirmed owner',
    'date change during comparison',
    'second calendar denied',
    'retract visible result',
    'only current managed profile',
    'ambiguous profiles',
    'HTML CID preserve on delete',
    'HTML edit escaped text with CID',
    'RTF preserve on add',
    'before commit inline bytes',
    'before commit inline binding',
    'before commit body bytes',
    'HTML drift before preview',
    'lost preservation inline',
    'lost preservation html',
    'lost preservation rtf',
    'unbound inline',
    'HTML reply lost',
    'HTML recover independently',
    'competing pages one journal entry',
    'other page read-only verification',
    'split plan cancel narrow',
    'split draft invalidated',
    'split no post audience',
    'split no post zone',
    'split no post moved end',
    'split no post exception recipients',
    'split refuses attachments',
    'split refuses unknown skips',
    'split refuses duplicate slot',
    'split attempt before effect',
    'split no retry without proof',
    'split create only reply lost',
    'split ambiguous new master',
    'split recover creation review only',
    'split copy moved by original date',
    'split copy skipped with confirmation',
    'split changed second master protects first',
    'split missing earlier move unverified',
    'split final write lost response',
    'split verified both after restart',
    'split regular no automatic second write',
    'split regular completed',
    'HTML refuses ambiguous style change',
    'HTML two styles preserve neighbor',
    'HTML review revoked',
    'HTML preserve on add',
    'RTF preserve on delete',
    'split lost skip',
    'split verify skip postpone trim',
    'split revoke before trim',
    'split changed future body',
    'split explicit non UTC zone',
    'split edit restored during review',
    'split navigation retains draft',
    'split clean draft permits refresh',
    'managed default folder identity',
    'managed compare both owners',
    'managed revoke clears displayed pair',
    'managed without approval',
    'managed wrong generation',
    'managed unlocked permission',
    'managed foreign owner',
    'managed ambiguous profile',
    'managed expired approval',
    'managed SSO mismatch',
    'managed owner mismatch',
    'managed noncalendar',
    'managed denied',
    'managed wrong owner after read',
    'managed reader revoked',
    'managed partial page',
    'managed left revoked during right',
    'managed ABA before CalendarView',
    'managed read does not grant content access',
    'managed restricted client',
    'HTML edit first and last with CID',
    'HTML segment review invalidation',
    'HTML segment refuses replaced CID bytes',
    'HTML parts reply lost',
    'HTML parts recovered',
    'RTF native edit MELA',
    'RTF native edit LZFu',
    'RTF lost acknowledgement',
    'RTF restart without retry',
    'RTF bad compressed check',
    'RTF unsupported embedded object',
    'RTF distinct styles',
    'RTF changed after ack',
    'ongoing create copies files',
    'ongoing custom metadata lost reply',
    'ongoing custom metadata reconcile',
    'ongoing skip after move',
    'ongoing finite left unrestricted right',
    'ongoing refuses exception text',
    'ongoing refuses role drift',
    'ongoing refuses file bytes',
    'ongoing refuses end introduced',
    'ongoing file changed before create',
    'ongoing refuses different addresses',
    'ongoing wrong attachment parent',
    'ongoing plain split',
    'ongoing old exception changed before copy',
    'ongoing inline file refused',
    'fragment reset clears review',
    'fragment restored during read',
    'managed lost catalog on postcheck',
    'managed repeat after revoked rights',
    'ongoing distant exception outside first window',
    'segmented only exception no common range',
    'segmented never give new common title to private guests',
    'segmented authorization withdrawn',
    'segmented missing peer cannot proceed',
    'linked no notice marker no replay',
    'linked order matters on restart',
    'linked file exception staged without notification',
    'linked removes inherited only on occurrence lost reply',
    'linked first file same name different bytes',
    'linked second file lost ack',
    'linked scoped notification after byte check',
    'linked changed files preserved inside series',
    'linked inherited changed before removal',
    'linked file attempt no effect',
    'linked unproven deletion no automatic retry',
    'linked file discrepancy blocks notice',
    'linked explicit empty file set',
    'linked HTML exception with common file',
    'linked RTF exception with common file',
    'linked HTML restored and trimmed',
    'linked RTF restored and trimmed',
    'linked exception style edit after review',
    'segmented common route stays closed',
    'segmented explicit preview and cancel',
    'segmented invalidated review',
    'segmented first common range excludes private slots',
    'segmented private review only and pause',
    'segmented private HTML files and CID lost reply',
    'segmented reconcile then target RTF only',
    'segmented private RTF removes inherited files',
    'segmented last common range',
    'segmented final trim response lost',
    'segmented verifies all parts after restart',
    'segmented failed earlier half remains pending',
    'segmented altered CID cannot continue',
    'segmented loss before effect',
    'segmented unknown attempt no replay',
    'segmented ongoing first range',
    'segmented ongoing full disjoint ranges',
    'segmented refuse audience',
    'segmented refuse original bytes',
    'segmented refuse child version',
    'segmented refuse child id',
    'segmented refuse changed formatting',
    'segmented refuse trim prior output',
    'segmented refuse trim changed role',
    'segmented refuse trim duplicate',
    'segmented refuse trim late RTF',
    'segmented refuse trim zone',
    'segmented invalid wrong parent',
    'segmented invalid duplicate address',
    'segmented invalid bad cid',
    'segmented invalid active markup',
    'segmented invalid hidden RTF payload',
    'HTML multiblock styles with line and CID',
    'HTML paragraph review invalidated',
    'HTML paragraph structural newline veto',
    'HTML paragraph refuses injected style',
    'HTML paragraph malformed nesting refused',
    'HTML paragraph mismatched projection refused',
    'HTML paragraph CID drift before confirm',
    'HTML paragraph single field edit',
    'HTML paragraph loss',
    'HTML paragraph recover no resend',
    'RTF multiblock color font unicode and tab',
    'RTF second paragraph only',
    'RTF paragraph invalid table',
    'RTF paragraph unexpected object',
    'RTF paragraph drift after ack',
    'RTF structural tab cannot move',
)


# Exhaustive list: an operation observed in any other scenario, including
# after restarting the parent, is a failure even if the UI looks correct.
WRITES = {
    'segmented only exception no common range': ['CreateItem', 'UpdateItem'],
    'linked file exception staged without notification': ['CreateItem', 'UpdateItem'],
    'linked removes inherited only on occurrence lost reply': ['DeleteAttachment'],
    'linked first file same name different bytes': ['CreateAttachment'],
    'linked second file lost ack': ['CreateAttachment'],
    'linked scoped notification after byte check': ['UpdateItem'],
    'linked changed files preserved inside series': ['UpdateItem'],
    'linked file attempt no effect': ['DeleteAttachment'],
    'linked explicit empty file set': ['CreateItem', 'UpdateItem', 'DeleteAttachment', 'UpdateItem', 'UpdateItem'],
    'linked HTML exception with common file': ['CreateItem', 'UpdateItem'],
    'linked RTF exception with common file': ['CreateItem', 'UpdateItem'],
    'linked HTML restored and trimmed': ['UpdateItem'],
    'linked RTF restored and trimmed': ['UpdateItem'],
    'linked exception style edit after review': ['CreateItem'],
    'segmented first common range excludes private slots': ['CreateItem'],
    'segmented private HTML files and CID lost reply': ['CreateItem'],
    'segmented private RTF removes inherited files': ['CreateItem'],
    'segmented last common range': ['CreateItem'],
    'segmented final trim response lost': ['UpdateItem'],
    'segmented loss before effect': ['CreateItem'],
    'segmented ongoing first range': ['CreateItem'],
    'segmented ongoing full disjoint ranges': ['CreateItem', 'CreateItem', 'CreateItem', 'UpdateItem'],
    'HTML multiblock styles with line and CID': ['UpdateItem'],
    'HTML paragraph single field edit': ['UpdateItem'],
    'HTML paragraph loss': ['UpdateItem'],
    'RTF multiblock color font unicode and tab': ['UpdateItem'],
    'RTF second paragraph only': ['UpdateItem'],
    'RTF paragraph drift after ack': ['UpdateItem'],
    'ongoing distant exception outside first window': ['CreateItem', 'DeleteItem', 'UpdateItem'],
    'ongoing old exception changed before copy': ['CreateItem'],
    'ongoing create copies files': ['CreateItem'],
    'ongoing custom metadata lost reply': ['UpdateItem'],
    'ongoing skip after move': ['DeleteItem'],
    'ongoing finite left unrestricted right': ['UpdateItem'],
    'ongoing plain split': ['CreateItem', 'UpdateItem'],
    'HTML edit first and last with CID': ['UpdateItem'],
    'HTML parts reply lost': ['UpdateItem'],
    'RTF native edit MELA': ['UpdateItem'],
    'RTF native edit LZFu': ['UpdateItem'],
    'RTF lost acknowledgement': ['UpdateItem'],
    'RTF distinct styles': ['UpdateItem'],
    'RTF changed after ack': ['UpdateItem'],
    '0.7.1 lost reply from location editor': ['UpdateItem'],
    'shorten remaining including selected': ['UpdateItem'],
    'extend remaining including selected': ['UpdateItem'],
    'series cancelled': ['CreateItem'],
    'series end from third': ['UpdateItem'],
    'series reply lost': ['UpdateItem'],
    'personal leap year create readback': ['CreateItem'],
    'personal leap year changed month': ['CreateItem'],
    'delete second': ['DeleteAttachment'],
    'add': ['CreateAttachment'],
    'text': ['UpdateItem'],
    'reply lost': ['DeleteAttachment'],
    'lost body response': ['UpdateItem'],
    'HTML CID preserve on delete': ['DeleteAttachment'],
    'HTML edit escaped text with CID': ['UpdateItem'],
    'RTF preserve on add': ['CreateAttachment'],
    'HTML two styles preserve neighbor': ['UpdateItem'],
    'HTML preserve on add': ['CreateAttachment'],
    'RTF preserve on delete': ['DeleteAttachment'],
    'lost preservation inline': ['DeleteAttachment'],
    'lost preservation html': ['DeleteAttachment'],
    'lost preservation rtf': ['DeleteAttachment'],
    'HTML reply lost': ['DeleteAttachment'],
    'competing pages one journal entry': ['UpdateItem'],
    'split attempt before effect': ['CreateItem'],
    'split create only reply lost': ['CreateItem'],
    'split copy moved by original date': ['UpdateItem'],
    'split copy skipped with confirmation': ['DeleteItem'],
    'split lost skip': ['DeleteItem'],
    'split missing earlier move unverified': ['UpdateItem'],
    'split final write lost response': ['UpdateItem'],
    'split regular no automatic second write': ['CreateItem'],
    'split regular completed': ['UpdateItem'],
    'split explicit non UTC zone': ['CreateItem', 'UpdateItem'],
}


def verify_operations(records):
    steps = [e['step'] for e in records]
    require(len(steps) == len(set(steps)) == len(REQUIRED) and set(steps) == set(REQUIRED), 'incomplete browser matrix')
    require(WRITES.keys() <= set(steps), 'unknown mutation scenario')
    reads = {'GetItem', 'GetFolder', 'FindItem', 'GetAttachment'}
    for record in records:
        name, ops = record['step'], record['ops']
        writes = [op for op in ops if op not in reads and op != 'journal']
        require(writes == WRITES.get(name, []), 'unexpected SOAP mutation: ' + name)
        reserved = False
        for op in ops:
            if op == 'journal':
                reserved = True
            elif op not in reads:
                require(reserved, 'write before reservation: ' + name)
                reserved = False
    return len(steps)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(ok, label):
    if not ok:
        raise ValueError(label)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--out', type=Path, required=True, help='new evidence directory')
    p.add_argument('--scratch', type=Path, required=True, help='existing scratch directory')
    p.add_argument('--chromium', type=Path, required=True, help='local headless shell')
    p.add_argument('--sha-lib', type=Path, required=True, help='pinned fast-sha256/sha256.min.js')
    p.add_argument('--with-units', action='store_true', help='also run separate JS/Python development suites')
    args = p.parse_args()
    out, scratch, shell, lib = (a.resolve() for a in (args.out, args.scratch, args.chromium, args.sha_lib))
    require(scratch.is_dir() and shell.is_file(), 'scratch or headless shell absent')
    require(digest(OLD) == OLD_SHA and digest(lib) == LIB_SHA, 'previous release or SHA-256 host library mismatch')
    for sub in ('xpi', 'scripts', 'dist', 'tests', '.git'):
        require(not out.is_relative_to(ROOT / sub) and not scratch.is_relative_to(ROOT / sub), 'unsafe working directory')
    out.mkdir(parents=True, exist_ok=False)
    result = {'fixture': digest(DRIVER), 'previous': OLD_SHA, 'scope': 'local-only', 'client': 'headless shell, synthetic Thunderbird services and SOAP', 'integration': False}
    py = [sys.executable, '-B']
    with tempfile.TemporaryDirectory(prefix='ews-verify-', dir=scratch) as root:
        env = dict(os.environ, TMPDIR=root, PYTHONIOENCODING='utf8', NO_COLOR='1')
        def execute(key, command):
            job = sp.run(list(map(str, command)), cwd=ROOT, env=env, stdout=sp.PIPE,
                         stderr=sp.STDOUT, timeout=225)
            (out / (key + '.log')).write_bytes(job.stdout)
            require(job.returncode == 0, 'nonzero exit: ' + key)
            return job.stdout.decode('utf8', 'replace')

        xpi = out / 'candidate.xpi'
        control = Path(root) / 'second.xpi'
        for name, dest in (('build', xpi), ('repeat', control)):
            execute(name, py + ['scripts/build_xpi.py', '--out', dest])
        require(xpi.read_bytes() == control.read_bytes(), 'irreproducible XPI')
        result.update(sha256=digest(xpi), bytes=xpi.stat().st_size)
        execute('baseline', py + ['tests/check_baselines.py'])
        execute('native', ['node', DRIVER, xpi, result['sha256'], out / 'native.json', shell, lib, OLD])
        report = json.loads((out / 'native.json').read_bytes())
        require(report['sha'] == result['sha256'] == digest(xpi) and report['previous'] == digest(OLD) == OLD_SHA, 'input changed')
        require(result['fixture'] == digest(DRIVER), 'fixture changed')
        for name, target in (('previous', OLD), ('candidate', xpi)):
            with zipfile.ZipFile(target) as z:
                expected = {f: hashlib.sha256(z.read(f)).hexdigest() for f in z.namelist() if f.endswith(('.js','.html','.css','.json'))}
                require(z.testzip() is None and expected == dict(report['members'])[name], 'unpacked inputs changed')
                require({'meetings.html','meetings.js','api.js','schema.json','organizer-ui.js'} <= expected.keys(), 'missing UI inputs')
        cases = verify_operations(report['records'])
        result.update(integration=True, cases=cases, previousVersionJournal=True, realExchange=False, realThunderbird=False)
        if args.with_units:
            # Never include unit or adapter-based tests in the browser count.
            files = sorted(n.relative_to(ROOT) for n in (ROOT / 'tests').glob('*.test.cjs'))
            js = execute('unit-js', ['node','--test',*files])
            counts = {k:int(v) for k,v in re.findall(r'(?:ℹ|#) (tests|pass|fail|skipped|todo|cancelled) (\d+)', js)}
            require(counts.get('pass',0)>0 and counts.get('tests') == counts['pass'], 'incomplete JS units')
            pu = execute('unit-python', py + ['-m','unittest','discover','-s','tests','-p','test_*.py'])
            require('skipped=' not in pu and 'expected failures=' not in pu and 'unexpected successes=' not in pu, 'incomplete Python units')
            result['separateUnitTests']={'js':counts,'python':int(re.search(r'Ran (\d+) tests',pu).group(1))}
    receipt = json.dumps(result, ensure_ascii=False, indent=2)
    (out / 'result.json').write_text(receipt + '\n', encoding='utf8')
    print(receipt)


if __name__ == '__main__':
    main()
