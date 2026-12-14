"""Повторяемая живая приёмка XPI на одноразовых стендах Thunderbird."""

import argparse
import configparser
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path


RELEASE = '0.6.9'
DIST = Path(f'dist/ews-calendar-{RELEASE}.xpi')
TESTS = Path('tests')
AUDIT = Path('audit')
LOCK = AUDIT / '.live-run.lock'
STAGE = DIST.with_suffix('.live-run.tmp')
ESR = '140.15.0'
CASES = {
    'organizer158': ('organizer', '158.0'),
    'planner140': ('planner', ESR),
    'planner158': ('planner', '158.0'),
    'meetings158': ('meetings', '158.0'),
    'reader158': (None, '158.0'),
    'roster158': ('roster', '158.0'),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def local(path):
    path = Path(path)
    require(not path.anchor and '..' not in path.parts, f'Нужен локальный относительный путь: {path}')
    root = Path.cwd()
    require(path.resolve() == root / path, f'Путь через ссылку или точку подключения: {path}')
    return path


def existing_file(path, description):
    require(local(path).is_file(), f'{description}: файл не найден: {path}')
    return path


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def arguments():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--case', choices=CASES, required=True)
    parser.add_argument('--cases', help='Дополнительные случаи через запятую')
    parser.add_argument('--candidate', type=Path, required=True, help='Локальный XPI кандидата')
    parser.add_argument('--label', required=True, help='Метка gNN (две цифры)')
    parser.add_argument('--installer', type=Path, default=Path('tools/tb140-installer.exe'),
                        help='Локальный установщик 140.15.0 ESR, также для миграции на 158')
    parser.add_argument('--app-copy', type=Path, default=Path('tools/tb158'),
                        help='Локальная чистая копия каталога Thunderbird 158.0')
    parser.add_argument('--sevenzip', type=Path, default=Path('tools/7z.exe'),
                        help='Локальный распаковщик ESR (не запускает установщик)')
    parser.add_argument('--dry-run', action='store_true', help='Только вывести план, не проверяя наличие входов')
    args = parser.parse_args()
    names = [args.case] + (args.cases.split(',') if args.cases is not None else [])
    if not re.fullmatch(r'g[0-9]{2}', args.label):
        parser.error('--label: ожидается gNN')
    if any(name not in CASES for name in names) or len(set(names)) != len(names):
        parser.error('--cases: неизвестный или повторный случай')
    return args, names


def command(args, name, audit):
    mode, version = CASES[name]
    cmd = [sys.executable, '-B', '-u', str(TESTS / 'xpi_live.py'), '--release', RELEASE,
           '--expect-tb', version, '--scratch', str(audit / 'scratch'),
           '--result', str(audit / f'{name}.json')]
    if version == ESR:
        cmd += ['--installer', str(args.installer)]
    else:
        cmd += ['--app-copy', str(args.app_copy)]
        if mode:
            cmd += ['--seed-installer', str(args.installer)]
    if version == ESR or mode:
        cmd += ['--sevenzip', str(args.sevenzip)]
    if mode:
        cmd += [f'--{mode}']
    if name == 'roster158':
        cmd += ['--previous-release', '0.6.8']
    return cmd


def preflight(args, names, audit, digest):
    frozen = audit / 'candidate.txt'
    if frozen.exists():
        require(frozen.read_text(encoding='ascii').strip() == digest,
                f'SHA-256 кандидата не совпадает с замороженным: {frozen}; нужна новая метка')
    if any(CASES[name][1] == ESR or CASES[name][0] for name in names):
        existing_file(args.installer, 'Установщик Thunderbird ESR')
        existing_file(args.sevenzip, 'Распаковщик 7-Zip')
    if any(CASES[name][1] != ESR for name in names):
        require(local(args.app_copy).is_dir(), f'Нет копии Thunderbird 158.0: {args.app_copy}')
        ini = configparser.ConfigParser(interpolation=None)
        ini.read(existing_file(args.app_copy / 'application.ini', 'Метаданные Thunderbird'), encoding='utf8')
        require(ini.get('App', 'Name', fallback=None) == 'Thunderbird'
                and ini.get('App', 'Version', fallback=None) == '158.0',
                f'Копия не является Thunderbird 158.0: {args.app_copy}')
        existing_file(args.app_copy / ('thunderbird.exe' if os.name == 'nt' else 'thunderbird'),
                      'Исполняемый файл Thunderbird 158.0')
    baselines = json.loads(existing_file(TESTS / 'baselines.json', 'Реестр эталонов').read_text(encoding='utf8'))
    baseline = baselines['releases'][RELEASE]
    expected = baseline['sha256']
    require(baseline['file'] == DIST.as_posix() and re.fullmatch(r'[a-f0-9]{64}', expected),
            'Некорректный эталон dist в tests/baselines.json')
    require(sha256(existing_file(DIST, 'Исходный dist')) == expected,
            f'Исходный SHA-256 не совпадает с эталоном: {DIST}')
    require(not STAGE.exists(), f'Остался временный файл: {STAGE}; проверьте состояние dist')
    summary_stage = local(audit / 'summary.json.tmp')
    require(not summary_stage.exists(), f'Остался временный файл: {summary_stage}; нужна новая метка')
    backup = audit / f'dist-{RELEASE}.backup.xpi'
    if backup.exists():
        require(sha256(backup) == expected, f'Повреждена резервная копия: {backup}')
    for name in names:
        for suffix in ('json', 'log'):
            artifact = local(audit / f'{name}.{suffix}')
            require(not artifact.exists(), f'Артефакт уже существует: {artifact}; нужна новая метка')
    return expected


def exclusive_copy(source, destination):
    with source.open('rb') as src, destination.open('xb') as dst:
        shutil.copyfileobj(src, dst)
    shutil.copystat(source, destination)


def describe_case(name, result, log, code, digest, failure=None):
    version = CASES[name][1]
    record = {'case': name, 'exitCode': code, 'expectedThunderbird': version,
              'thunderbird': None, 'addonVersion': None, 'passedPhases': [], 'firstFailure': failure,
              'artifacts': {'result': result.as_posix() if result.is_file() else None, 'log': log.as_posix()}}
    text = log.read_text(encoding='utf8', errors='replace')
    if code == 0:
        try:
            report = json.loads(result.read_text(encoding='utf8'))
            require(report['ok'] is True and report['xpiSha256'] == digest
                    and report['thunderbird'] == version, 'Отчёт не подтверждает запуск замороженного кандидата')
            phases = report['phases']
            require(phases and all(p['ok'] is True for p in phases.values()), 'Не все фазы прошли')
            require({p['addonVersion'] for key, p in phases.items() if key != 'seed' and 'addonVersion' in p}
                    == {RELEASE}, 'В отчёте нет подтверждения версии дополнения')
            record.update(thunderbird=report['thunderbird'], addonVersion=RELEASE, passedPhases=list(phases))
            return record
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as err:
            record['firstFailure'] = {'phase': None, 'message': str(err)}
    # xpi_live печатает результат фазы до проверки версии/build; при отказе
    # такой отчёт включён в ValueError и не считается пройденной фазой.
    detail = next((line for line in reversed(text.splitlines()) if line.strip()), '')
    phase = None
    if detail.startswith('ValueError: {'):
        payload = detail.removeprefix('ValueError: ')
        match = re.search(r'"phase"\s*:\s*"([a-z0-9-]+)"', payload)
        phase = match[1] if match else None
        if phase not in (None, 'seed'):
            # Runner обрезает JSON ошибки, поэтому читаем только отдельные поля.
            for key, field in (('version', 'thunderbird'), ('addonVersion', 'addonVersion')):
                match = re.search(rf'"{key}"\s*:\s*"([0-9.]+)"', payload)
                if match:
                    record[field] = match[1]
    if phase is None:
        match = re.search(r'missing report or nonzero exit: ([a-z0-9-]+) exit=', detail)
        phase = match[1] if match else None
    for line in text.splitlines():
        match = re.fullmatch(r'([a-z][a-z0-9-]*) (True|False)(?: (.*))?', line)
        if not match:
            continue
        if match[1] == phase or match[2] == 'False':
            phase = match[1]
            break
        record['passedPhases'].append(match[1])
    if any(p != 'seed' for p in record['passedPhases']):
        record['thunderbird'] = record['thunderbird'] or version
        record['addonVersion'] = record['addonVersion'] or RELEASE
    if record['firstFailure'] is None:
        record['firstFailure'] = {'phase': phase, 'message': detail or f'Код выхода: {code}'}
    return record


def run_live(args, names, audit, commands, env):
    candidate = existing_file(args.candidate, 'Кандидат XPI')
    require(candidate.suffix.lower() == '.xpi', f'Кандидат должен иметь расширение .xpi: {candidate}')
    content = candidate.read_bytes()
    digest = hashlib.sha256(content).hexdigest()
    frozen = local(audit / 'candidate.txt')
    backup = local(audit / f'dist-{RELEASE}.backup.xpi')
    summary_path = local(audit / 'summary.json')
    local(audit / 'scratch')
    local(DIST)
    local(STAGE)
    local(LOCK)
    require(not LOCK.exists(), f'Другой запуск или незавершённое восстановление: {LOCK}')
    preflight(args, names, audit, digest)
    AUDIT.mkdir(exist_ok=True)
    with LOCK.open('x', encoding='ascii') as marker:
        marker.write(args.label + '\n')
    restore_error = None
    try:
        expected = preflight(args, names, audit, digest)
        audit.mkdir(exist_ok=True)
        if not frozen.exists():
            with frozen.open('x', encoding='ascii', newline='\n') as stream:
                stream.write(digest + '\n')
        if not backup.exists():
            exclusive_copy(DIST, backup)
        require(sha256(backup) == expected, f'Не удалось проверить резервную копию: {backup}')
        previous = json.loads(summary_path.read_text(encoding='utf8')) if summary_path.exists() else {}
        require(not previous or previous.get('label') == args.label and previous.get('candidateSha256') == digest,
                f'Сводка не соответствует замороженному кандидату: {summary_path}')
        records = previous.get('cases', [])
        require(isinstance(records, list), f'Некорректный список случаев: {summary_path}')
        start = len(records)
        restored = None
        run_error = None
        stage_owned = False
        must_restore = False
        try:
            with STAGE.open('xb') as stream:
                stage_owned = True
                stream.write(content)
            require(sha256(STAGE) == digest, 'SHA-256 подготовленного кандидата не совпадает')
            must_restore = True
            STAGE.replace(DIST)
            stage_owned = False
            for name in names:
                result = audit / f'{name}.json'
                log = audit / f'{name}.log'
                code = None
                failure = None
                try:
                    with log.open('xb') as output:
                        code = subprocess.run(commands[name], env=env, stdin=subprocess.DEVNULL,
                                              stdout=output, stderr=subprocess.STDOUT).returncode
                except (OSError, KeyboardInterrupt) as err:
                    failure = {'phase': None, 'message': str(err) or 'Прервано оператором'}
                    if log.is_file():
                        records.append(describe_case(name, result, log, code, digest, failure))
                    raise
                records.append(describe_case(name, result, log, code, digest))
                print(f'{name}: {"PASS" if records[-1]["firstFailure"] is None else "FAIL"} — {log.as_posix()}')
        except (OSError, ValueError, KeyboardInterrupt) as err:
            run_error = str(err) or 'Прервано оператором'
        finally:
            try:
                if stage_owned:
                    STAGE.unlink(missing_ok=True)
                if must_restore:
                    exclusive_copy(backup, STAGE)
                    STAGE.replace(DIST)
                restored = sha256(DIST)
                require(restored == expected, f'SHA-256 восстановленного dist не совпадает: {restored}')
            except (OSError, ValueError, KeyboardInterrupt) as err:
                restore_error = str(err) or 'Восстановление прервано оператором'
                print(f'ОШИБКА ВОССТАНОВЛЕНИЯ: {restore_error}; резерв: {backup}', file=sys.stderr)
            attempted = {r['case'] for r in records[start:]}
            summary = {'label': args.label, 'candidateSha256': digest, 'cases': records,
                       'notRun': [name for name in names if name not in attempted],
                       'expectedDistSha256': expected, 'restoredDistSha256': restored,
                       'restoreError': restore_error, 'runError': run_error,
                       'artifacts': {'candidate': frozen.as_posix(), 'backup': backup.as_posix(),
                                     'summary': summary_path.as_posix(), 'scratch': (audit / 'scratch').as_posix()}}
            # Не перезаписываем существующий inode (например, жёсткую ссылку).
            summary_stage = local(audit / 'summary.json.tmp')
            with summary_stage.open('x', encoding='utf8', newline='\n') as stream:
                stream.write(json.dumps(summary, ensure_ascii=False, indent=2) + '\n')
            summary_stage.replace(summary_path)
        if restore_error:
            return 3
        print(f'SHA-256 восстановленного dist: {restored} (совпадает с эталоном)')
        if run_error:
            print(f'Ошибка запуска: {run_error}', file=sys.stderr)
        return int(bool(run_error or any(r['firstFailure'] is not None for r in records[start:])))
    finally:
        if restore_error is None:
            LOCK.unlink()


def main():
    args, names = arguments()
    try:
        require(Path('scripts/live_run.py').is_file() and (TESTS / 'xpi_live.py').is_file(),
                'Запускайте из корня проекта')
        for path in (args.candidate, args.installer, args.app_copy, args.sevenzip, TESTS):
            local(path)
        audit = local(AUDIT / f'live-{args.label}')
        commands = {name: command(args, name, audit) for name in names}
        qa = TESTS.resolve().as_uri() + '/'
        if args.dry_run:
            print(json.dumps({'dryRun': True, 'candidate': args.candidate.as_posix(), 'dist': DIST.as_posix(),
                              'audit': audit.as_posix(), 'EWS_FIX_QA_DIR': qa, 'commands': commands},
                             ensure_ascii=False, indent=2))
            return 0
        env = {**os.environ, 'EWS_FIX_QA_DIR': qa, 'PYTHONIOENCODING': 'utf-8'}
        return run_live(args, names, audit, commands, env)
    except (OSError, ValueError, KeyError, configparser.Error) as err:
        print(f'Ошибка: {err}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
