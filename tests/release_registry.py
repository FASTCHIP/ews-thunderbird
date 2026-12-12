"""Release baselines: one verified source of truth for xpi_live.py."""
import hashlib
import json
import pathlib
import zipfile

class BaselineError(ValueError):
    pass

DATA_PATH = pathlib.Path(__file__).with_name('baselines.json')
ROOT = pathlib.Path(__file__).resolve().parents[1]


def load(path=None):
    if isinstance(path, dict):
        data = path
    else:
        source = pathlib.Path(path) if path else DATA_PATH
        try:
            data = json.loads(source.read_text(encoding='utf8'))
        except (OSError, ValueError):
            raise BaselineError('baselines file unreadable: %s' % source.name)
    if not isinstance(data, dict) or data.get('schema') != 1 or not isinstance(data.get('releases'), dict) or not isinstance(data.get('addonId'), str):
        raise BaselineError('baselines schema invalid')
    return data


def entries(path=None):
    return load(path)['releases']


def fixtures(path=None):
    return load(path).get('fixtures') or {}


def _entry(data, tag):
    for section in ('releases', 'fixtures'):
        found = (data.get(section) or {}).get(tag)
        if found:
            return found
    return None


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 16), b''):
            digest.update(chunk)
    return digest.hexdigest()


def archive_for(tag, baselines=None, dist=None):
    release = _entry(load(baselines), tag)
    if not release:
        raise BaselineError('unknown baseline: %s' % tag)
    path = pathlib.Path(release['file'])
    if path.is_absolute():
        return path
    if dist is not None:
        if path.parts[0] == 'dist':
            path = pathlib.Path(*path.parts[1:])
        return pathlib.Path(dist) / path
    return ROOT / path


def _tuple(value):
    out = []
    for part in str(value or '').split('.'):
        if not part.isdigit():
            break
        out.append(int(part))
    return tuple(out)


def _manifest(path, problem):
    try:
        with zipfile.ZipFile(path) as archive:
            return json.loads(archive.read('manifest.json').decode('utf8'))
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        raise BaselineError(problem)


def _gecko(manifest):
    for key in ('applications', 'browser_specific_settings'):
        app = (manifest.get(key) or {}).get('gecko') if isinstance(manifest.get(key), dict) else None
        if isinstance(app, dict):
            return app
    return None


def _compatible(tag, expect_tb, minimum, maximum):
    version = _tuple(expect_tb)
    if not version:
        raise BaselineError('baseline incompatible with Thunderbird %s: %s' % (expect_tb, tag))
    if minimum and version < _tuple(minimum):
        raise BaselineError('baseline incompatible with Thunderbird %s: %s' % (expect_tb, tag))
    if maximum:
        if str(maximum).endswith('.*'):
            if version[0] > _tuple(maximum)[0]:
                raise BaselineError('baseline incompatible with Thunderbird %s: %s' % (expect_tb, tag))
        elif version > _tuple(maximum):
            raise BaselineError('baseline incompatible with Thunderbird %s: %s' % (expect_tb, tag))


def verify(tag, *, expect_tb=None, baselines=None, check_hash=True, dist=None):
    data = load(baselines)
    release = _entry(data, tag)
    if not release:
        raise BaselineError('unknown baseline: %s' % tag)
    path = archive_for(tag, baselines=data, dist=dist)
    if not path.exists():
        raise BaselineError('baseline file missing: %s' % path)
    if path.stat().st_size < 1024:
        raise BaselineError('baseline archive too small: %s' % tag)
    digest = sha256_file(path)
    if check_hash and release.get('sha256') and digest != release['sha256']:
        raise BaselineError('baseline hash mismatch: %s' % tag)
    manifest = _manifest(path, 'baseline manifest invalid: %s' % tag)
    app = _gecko(manifest)
    if not app:
        raise BaselineError('baseline manifest invalid: %s' % tag)
    if app.get('id', '') != data['addonId']:
        raise BaselineError('baseline addon id mismatch: %s' % tag)
    version = str(manifest.get('version') or app.get('version') or '')
    if release.get('version') and version != release['version']:
        raise BaselineError('baseline version mismatch: %s: %s' % (tag, version))
    minimum, maximum = app.get('strict_min_version'), app.get('strict_max_version')
    if expect_tb:
        _compatible(tag, expect_tb, minimum, maximum)
    return {'tag': tag, 'path': str(path), 'sha256': digest, 'id': app.get('id'), 'version': version, 'min': minimum, 'max': maximum}


def capabilities(tag, baselines=None):
    release = entries(baselines).get(tag)
    if not release:
        raise BaselineError('unknown baseline: %s' % tag)
    return set(release.get('capabilities') or [])


def require(tag, workflow, baselines=None):
    if workflow not in capabilities(tag, baselines):
        raise BaselineError('workflow %s not supported by %s' % (workflow, tag))


def has_variant(tag, suffix='-tb158', baselines=None):
    return (tag + suffix) in entries(baselines)


def entry_flag(tag, name, baselines=None):
    release = entries(baselines).get(tag)
    if not release:
        raise BaselineError('unknown baseline: %s' % tag)
    return bool(release.get(name))


def supports(tag, major, baselines=None):
    data = load(baselines)
    line = (data.get('lines') or {}).get(str(major))
    if not line:
        raise BaselineError('unknown Thunderbird line: %s' % major)
    release = data['releases'].get(tag)
    if not release:
        raise BaselineError('unknown baseline: %s' % tag)
    return _tuple(release['version']) >= _tuple(line.get('min') or '0')


def successors(tag, baselines=None):
    release = entries(baselines).get(tag)
    if not release:
        raise BaselineError('unknown baseline: %s' % tag)
    return list(release.get('successors') or [])


def validate_upgrade(previous, target, *, candidate=None, expect_tb=None, baselines=None):
    data = load(baselines)
    if previous not in data['releases']:
        raise BaselineError('unknown baseline: %s' % previous)
    allowed = target in successors(previous, baselines=data) or (previous == '0.6.7' and target == 'candidate')
    if not allowed:
        raise BaselineError('upgrade path not allowed: %s -> %s' % (previous, target))
    if target == 'candidate':
        if not candidate:
            raise BaselineError('candidate archive required: %s -> candidate' % previous)
        path = pathlib.Path(candidate)
        if not path.is_file():
            raise BaselineError('candidate archive required: %s -> candidate' % previous)
        manifest = _manifest(path, 'candidate manifest invalid')
        app = _gecko(manifest)
        if not app:
            raise BaselineError('candidate manifest invalid')
        if app.get('id', '') != data['addonId']:
            raise BaselineError('candidate addon id mismatch')
        return
    verify(target, expect_tb=expect_tb, baselines=data)


def check_fixtures(*, baselines=None, dist=None):
    data = load(baselines)
    checked, problems = [], []
    if not isinstance(data.get('fixtures'), dict) or not data['fixtures']:
        problems.append('fixtures section missing or empty')
    for tag in (data.get('fixtures') or {}):
        try:
            checked.append(verify(tag, baselines=data, dist=dist))
        except BaselineError as error:
            problems.append('%s: %s' % (tag, error))
    return {'ok': not problems, 'checked': checked, 'problems': problems}


def check_all(*, expect_tb=None, baselines=None, dist=None):
    data = load(baselines)
    checked, problems, skipped = [], [], []
    for tag, release in data['releases'].items():
        line = str(release.get('tb') or '')
        if expect_tb and line and not str(expect_tb).startswith(line + '.'):
            skipped.append(tag)
            continue
        try:
            result = verify(tag, expect_tb=expect_tb, baselines=data, dist=dist)
        except BaselineError as error:
            problems.append('%s: %s' % (tag, error))
        else:
            checked.append({key: result[key] for key in ('tag', 'path', 'sha256', 'id', 'version')})
    if expect_tb and not checked:
        problems.append('no baseline for Thunderbird %s' % expect_tb)
    return {'ok': not problems, 'checked': checked, 'skipped': skipped, 'problems': problems}