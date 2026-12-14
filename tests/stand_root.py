"""Безопасная очистка одноразовых стендов Thunderbird.

Модуль без побочных эффектов при импорте: только решения, кто владеет каталогом
и что можно удалять. Ничего не удаляет, пока не вызван cleanup(dry_run=False),
remove_stand(dry_run=False) или sanitize_stand(dry_run=False).

Публичный контракт: MARKER, PREFIXES, PROJECT, marker_payload, write_marker,
read_marker, is_stand_root, check_root, plan_cleanup, cleanup, forbidden_roots,
active_profile_locks, probe_windows_profile_lock, remove_stand, sanitize_stand, expired_stands,
pending_cleanup_note.
"""
from __future__ import annotations

import datetime as dt
import json
import ntpath
import os
import shutil
import stat
from pathlib import Path, PureWindowsPath

MARKER = '.ews-stand.json'
PREFIXES = ('xpi-e2e-', 'compat-')
PROJECT = 'ews_thunderbird'
LOCK_NAMES = ('parent.lock', '.parentlock')
SECRET_MARKERS = ('authorization:', 'password', 'ews_fix_alice', 'ews_fix_bob')
SECRET_SCAN_BYTES = 4_194_304
PAYLOAD_NAMES = ('app', 'seed-app', 'profile', 'profiles', 'site.json',
                 'key4.db', 'key3.db', 'cert9.db', 'logins.json')
PAYLOAD_PREFIXES = ('env-',)
PAYLOAD_SUFFIXES = ('.key', '.pem', '.p12', '.pfx')


def _is_reparse(p: Path) -> bool:
    """True если p — symlink/junction/reparse point (не разыменовывая)."""
    try:
        st = os.lstat(str(p))
    except OSError:
        return False
    attrs = getattr(st, 'st_file_attributes', 0)
    if attrs & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0):
        return True
    return stat.S_ISLNK(st.st_mode)


def _ancestry_has_reparse(p: Path) -> bool:
    """True если p или любой его предок — symlink/junction.

    Идём по фактическим предкам (p.parent), а не по частям пути: часть пути
    вроде 'E:' или '\\' сама по себе не описывает каталог.
    """
    current = Path(os.path.abspath(str(p)))
    while True:
        if _is_reparse(current):
            return True
        parent = current.parent
        if parent == current:
            return False
        current = parent


def forbidden_roots() -> tuple[list[Path], list[Path]]:
    """(точные запреты, запреты по вложенности).

    Функция-хук: тесты подменяют её результат. Точные запреты — сам домашний
    каталог (иначе нельзя ставить стенды во временном каталоге внутри профиля
    пользователя); по вложенности — каталоги профилей Thunderbird (Windows,
    Linux, snap, macOS), Program Files, корень проекта и корень диска.
    """
    home = Path.home()
    exact = [home]
    inside: list[Path] = [home / '.thunderbird', home / 'Library' / 'Thunderbird', home / 'snap' / 'thunderbird']
    for env, suffix in (('APPDATA', 'Thunderbird'), ('LOCALAPPDATA', 'Thunderbird')):
        base = os.environ.get(env)
        if base:
            inside.append(Path(base) / suffix)
    for env in ('ProgramFiles', 'ProgramFiles(x86)'):
        base = os.environ.get(env)
        if base:
            inside.append(Path(base))
    inside.append(Path(__file__).resolve().parent.parent)
    return exact, inside


def _resolve(p: Path) -> Path | None:
    try:
        return p.resolve()
    except (OSError, ValueError):
        return None


def marker_payload(session: str, created: str, project: str = PROJECT) -> dict:
    return {'session': session, 'created': created, 'project': project}


def write_marker(root, session: str, created: str, project: str = PROJECT) -> Path:
    """Создать MARKER внутри root. Отказывает, если root не подходит."""
    root = Path(root)
    reasons = check_root(root, require_app=False, require_marker=False)
    if reasons:
        raise ValueError('root не подходит: ' + '; '.join(reasons))
    path = root / MARKER
    path.write_text(json.dumps(marker_payload(session, created, project)), encoding='utf-8')
    return path


def read_marker(root) -> dict | None:
    """Маркер или None: нет файла, битый JSON, чужой project."""
    path = Path(root) / MARKER
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get('project') != PROJECT:
        return None
    if not isinstance(data.get('session'), str) or not data.get('session'):
        return None
    return data


def is_stand_root(root) -> bool:
    root = Path(root)
    return (not check_root(root, require_app=False))


def check_root(root, require_app: bool = True, require_marker: bool = True) -> list[str]:
    """Список причин отказа; пустой список — стенд можно использовать."""
    root = Path(root)
    if not root.exists() or not root.is_dir():
        return ['root не существует или не каталог']
    reasons: list[str] = []
    if not any(root.name.startswith(p) for p in PREFIXES):
        reasons.append('имя каталога не начинается с ' + '/'.join(PREFIXES))
    try:
        marker = read_marker(root)
    except OSError:
        marker = None
    if require_marker and (not isinstance(marker, dict) or marker.get('project') != PROJECT or not marker.get('session')):
        reasons.append('нет пригодного маркера стенда (или чужой project)')
    resolved = _resolve(root)
    if resolved is None:
        reasons.append('путь не разрешается')
        return reasons
    if _ancestry_has_reparse(root):
        reasons.append('root или его предок — symlink/junction')
    exact, inside = forbidden_roots()
    for forb in exact:
        r = _resolve(forb)
        if r is not None and resolved == r:
            reasons.append(f'root совпадает с запретным каталогом {forb}')
    for forb in inside:
        r = _resolve(forb)
        if r is None:
            continue
        if resolved == r or _is_below(resolved, r):
            reasons.append(f'root внутри запретного каталога {forb}')
    if resolved.parent == resolved:
        reasons.append('root — корень диска')
    if require_app and not (root / 'application.ini').is_file():
        reasons.append('в root нет application.ini (не распакованный клиент)')
    return reasons


def _is_below(child: Path, parent: Path) -> bool:
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def plan_cleanup(root, candidates) -> dict:
    """Что можно удалить. Кандидат обязан лежать внутри root и не быть ссылкой.

    Относительный кандидат разрешается от root (не от текущего каталога процесса),
    и в 'delete' попадает абсолютный путь — удаление не зависит от CWD.
    """
    root_res = _resolve(Path(root))
    delete: list[str] = []
    refused: list[dict] = []
    if root_res is None:
        return {'delete': [], 'refused': [{'path': str(c), 'reason': 'root не разрешается'} for c in candidates]}
    for cand in candidates:
        path = Path(cand)
        if not path.is_absolute():
            path = root_res / path
        resolved = _resolve(path)
        if resolved is None:
            refused.append({'path': str(cand), 'reason': 'путь не разрешается'})
            continue
        if resolved == root_res:
            refused.append({'path': str(cand), 'reason': 'кандидат совпадает с root'})
            continue
        if not _is_below(resolved, root_res):
            refused.append({'path': str(cand), 'reason': 'вне root'})
            continue
        if _is_reparse(path):
            refused.append({'path': str(cand), 'reason': 'symlink/junction'})
            continue
        if not path.exists():
            refused.append({'path': str(cand), 'reason': 'нет такого пути'})
            continue
        delete.append(str(path))
    return {'delete': delete, 'refused': refused}


def cleanup(root, candidates, dry_run: bool = True) -> dict:
    """Удалить только принадлежащее стенду. dry_run=True — только план."""
    root = Path(root)
    reasons = check_root(root, require_app=False)
    if reasons:
        refused = [{'path': str(c), 'reason': 'root не стенд: ' + '; '.join(reasons)} for c in candidates]
        return {'deleted': [], 'refused': refused, 'dry_run': bool(dry_run), 'root_refused': reasons}
    plan = plan_cleanup(root, candidates)
    if dry_run:
        return {'deleted': [], 'refused': plan['refused'], 'dry_run': True, 'planned': plan['delete']}
    root_res = _resolve(root)
    deleted: list[str] = []
    for item in plan['delete']:
        path = Path(item)
        if not path.is_absolute():
            # Путь из плана всегда абсолютный; это страховка от зависимости от CWD.
            path = (root_res or root) / path
        resolved = _resolve(path)
        # Повторная проверка перед удалением: путь всё ещё внутри стенда и не ссылка.
        if resolved is None or root_res is None or not _is_below(resolved, root_res) or _is_reparse(path):
            # Молча пропускать нельзя: изменившийся между планом и удалением путь иначе исчезнет из отчёта.
            plan['refused'].append({'path': str(path), 'reason': 'повторная проверка не пройдена'})
            continue
        try:
            if resolved.is_dir():
                shutil.rmtree(str(resolved))
            else:
                resolved.unlink()
            deleted.append(str(path))
        except OSError as exc:
            # Ошибка удаления не должна исчезать из отчёта: иначе путь остаётся на диске
            # и раннер считает очистку успешной.
            plan['refused'].append({'path': str(path), 'reason': f'удаление не удалось: {type(exc).__name__}'})
    return {'deleted': deleted, 'refused': plan['refused'], 'dry_run': False}


def active_profile_locks(root, max_depth: int = 3) -> list[str]:
    """Относительные пути parent.lock/.parentlock внутри стенда (глубина до max_depth).

    Признак занятого профиля: удалять стенд с работающим клиентом нельзя.
    Ссылки не разыменовываются, ошибки доступа игнорируются.
    """
    root = Path(root)
    locks: list[str] = []
    if not root.is_dir():
        return locks

    def scan(directory: Path, depth: int) -> None:
        if depth > max_depth:
            return
        try:
            entries = sorted(directory.iterdir())
        except OSError:
            return
        for entry in entries:
            try:
                st = entry.lstat()
            except OSError:
                continue
            if _is_reparse(entry) or stat.S_ISLNK(st.st_mode):
                continue
            if stat.S_ISREG(st.st_mode):
                if entry.name in LOCK_NAMES:
                    try:
                        locks.append(str(entry.relative_to(root)))
                    except ValueError:
                        continue
            elif stat.S_ISDIR(st.st_mode):
                scan(entry, depth + 1)

    scan(root, 0)
    return locks


def _own_stand(root, session) -> tuple[dict | None, list[str]]:
    """Причины отказа для операций над своим стендом и сам маркер."""
    root = Path(root)
    reasons = check_root(root, require_app=False)
    if reasons:
        return None, reasons
    marker = read_marker(root)
    if not isinstance(marker, dict):
        return None, ['нет пригодного маркера']
    if not isinstance(session, str) or not session or marker.get('session') != session:
        return None, ['маркер принадлежит другой сессии']
    return marker, []


def _lock_probe_root(root) -> Path:
    root = Path(root)

    def validate(path: Path) -> None:
        if path.anchor and not (path.is_absolute() and (
                path.anchor == '/' or (len(path.drive) == 2 and path.drive[0].isascii()
                                       and path.drive[0].isalpha() and path.drive[1] == ':'))):
            raise ValueError('нужен локальный путь без UNC или префикса устройства')
        is_reserved = getattr(ntpath, 'isreserved', lambda part: PureWindowsPath(part).is_reserved())
        if any(part.endswith(('.', ' ')) or is_reserved(part)
               or any(ord(c) < 32 or c in '<>:"/\\|?*' for c in part)
               for part in path.parts[bool(path.anchor):]):
            raise ValueError('небезопасное имя в пути к стенду')

    validate(root)  # До преобразования в абсолютный путь, которое может свернуть '..'.
    absolute = root.absolute()
    validate(absolute)
    return absolute


def _lock_probe_stat(path: Path, *, directory: bool = False) -> os.stat_result:
    st = path.lstat()
    if (getattr(st, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not (stat.S_ISDIR if directory else stat.S_ISREG)(st.st_mode)
            or (not directory and st.st_nlink > 1)):
        raise ValueError(f'{path.name}: неподходящий тип, symlink/junction или hardlink')
    return st


def _lock_probe_version(st: os.stat_result) -> tuple:
    return st.st_dev, st.st_ino, st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def _lock_probe_exact(parent: Path, name: str) -> Path:
    with os.scandir(parent) as entries:
        if not any(entry.name == name for entry in entries):
            raise ValueError(f'не найдено точное имя {name}')
    return parent / name


def _lock_probe_marker(root: Path, session: str) -> tuple:
    path = _lock_probe_exact(root, MARKER)
    before = _lock_probe_version(_lock_probe_stat(path))
    data = path.read_bytes()
    if before != _lock_probe_version(_lock_probe_stat(path)):
        raise ValueError('маркер изменился при диагностике')
    marker = json.loads(data.decode('utf-8'))
    if not isinstance(marker, dict) or marker.get('project') != PROJECT or marker.get('session') != session:
        raise ValueError('маркер не принадлежит указанной сессии стенда')
    return before, data


def _windows_exclusive_lock_open(path: Path, expected: os.stat_result) -> bool:
    """True — конфликт совместного доступа, False — открыли и закрыли файл."""
    try:
        from _winapi import CloseHandle, CreateFile
        from msvcrt import open_osfhandle
    except ImportError as exc:
        raise ValueError('проверка совместного доступа Windows недоступна') from exc

    try:
        # GENERIC_READ, share=0, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT.
        handle = CreateFile(str(path), 0x80000000, 0, 0, 3, 0x00200000, 0)
    except OSError as exc:
        if getattr(exc, 'winerror', None) == 32:  # ERROR_SHARING_VIOLATION, не ERROR_ACCESS_DENIED
            return True
        raise
    try:
        fd = open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        CloseHandle(handle)
        raise
    try:
        st = os.fstat(fd)
        if (not stat.S_ISREG(st.st_mode) or st.st_size != 0 or st.st_nlink != 1
                or getattr(st, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or not os.path.samestat(st, expected)):
            raise ValueError('открытый файл не совпадает с проверенным пустым parent.lock')
    finally:
        os.close(fd)  # open_osfhandle передал владение дескриптором Windows.
    return False


def probe_windows_profile_lock(root, session, *, enabled: bool = False) -> dict:
    """Только по явному запросу проверить существующий пустой profile/parent.lock.

    held=True означает конфликт совместного доступа, но не указывает владельца;
    False — эксклюзивное открытие удалось в момент проверки; None — отказ.
    Повторные проверки выявляют наблюдаемые изменения, но не исключают TOCTOU
    (например, подмену с возвратом между проверками). Это не разрешение на очистку:
    перед очисткой нужно независимо подтвердить выход процесса Thunderbird.
    Функция ничего не создаёт, не удаляет и не меняет политику очистки.
    """
    def refused(*reasons: str) -> dict:
        return {'held': None, 'refused': list(reasons)}

    if enabled is not True:
        return refused('диагностика не включена')
    if os.name != 'nt':
        return refused('проверка совместного доступа Windows недоступна')
    if not isinstance(session, str) or not session:
        return refused('нужна непустая сессия стенда')

    try:
        root = _lock_probe_root(root)

        def ancestry() -> tuple:
            # Сверху вниз, чтобы не обращаться внутрь обнаруженной ссылки.
            return tuple((st.st_dev, st.st_ino) for st in (
                _lock_probe_stat(p, directory=True) for p in (*reversed(root.parents), root)))

        parents = ancestry()
        marker = _lock_probe_marker(root, session)
        reasons = check_root(root, require_app=False)
        if reasons:
            return refused(*reasons)
        if ancestry() != parents:
            return refused('каталог изменился при диагностике')
        profile = _lock_probe_exact(root, 'profile')
        profile_stat = _lock_probe_stat(profile, directory=True)
        lock = _lock_probe_exact(profile, 'parent.lock')
        lock_stat = _lock_probe_stat(lock)
        if lock_stat.st_size != 0:
            return refused('parent.lock не пуст')
        if _lock_probe_marker(root, session) != marker:
            return refused('маркер изменился при диагностике')

        held = _windows_exclusive_lock_open(lock, lock_stat)

        if ancestry() != parents or not os.path.samestat(
                profile_stat, _lock_probe_stat(_lock_probe_exact(root, 'profile'), directory=True)):
            return refused('каталог изменился при диагностике')
        if _lock_probe_version(_lock_probe_stat(_lock_probe_exact(profile, 'parent.lock'))) != _lock_probe_version(lock_stat):
            return refused('parent.lock изменился при диагностике')
        if _lock_probe_marker(root, session) != marker:
            return refused('маркер изменился при диагностике')
    except (OSError, RuntimeError, TypeError, ValueError) as exc:
        return refused(f'{type(exc).__name__}: {exc}')
    return {'held': held, 'refused': []}


def remove_stand(root, session, dry_run: bool = True) -> dict:
    """Удалить корень собственного стенда целиком. Только при совпадении сессии.

    Отказывает, если профиль занят (parent.lock/.parentlock), если маркер чужой,
    если каталог не является стендом или его предок — ссылка.
    """
    root = Path(root)
    marker, reasons = _own_stand(root, session)
    locks = active_profile_locks(root) if root.is_dir() else []
    out = {'ok': False, 'removed': False, 'root': str(root), 'refused': list(reasons),
           'dry_run': bool(dry_run), 'locks': locks, 'marker': marker}
    if reasons:
        return out
    if locks:
        out['refused'] = ['профиль занят: ' + ', '.join(locks)]
        return out
    if dry_run:
        out['ok'] = True
        return out
    try:
        shutil.rmtree(str(root))
    except OSError as exc:
        out['refused'] = [f'{type(exc).__name__}: {exc}']
        return out
    out['ok'] = True
    out['removed'] = not root.exists()
    if not out['removed']:
        out['refused'] = ['каталог остался после удаления']
    return out


def _looks_secret(path: Path) -> bool:
    """Есть ли в файле признак секрета.

    Читаем не больше SECRET_SCAN_BYTES (журнал может быть большим, а ключ — рядом)
    и сравниваем без учёта регистра: 'encryptedPassword' тоже секрет.
    """
    try:
        with open(path, 'rb') as handle:
            text = handle.read(SECRET_SCAN_BYTES).decode('utf-8', errors='ignore').lower()
    except OSError:
        return False
    return any(marker in text for marker in SECRET_MARKERS)


def _payload_reason(entry: Path) -> str | None:
    """Причина удалить запись в режиме сохранения, либо None (оставить)."""
    name = entry.name
    if entry.is_dir():
        try:
            has_prefs = (entry / 'prefs.js').is_file()
        except OSError:
            has_prefs = False
        if name in PAYLOAD_NAMES or name.startswith(PAYLOAD_PREFIXES) or has_prefs:
            return 'распакованный клиент/профиль'
        return None
    if name in PAYLOAD_NAMES or name.endswith(PAYLOAD_SUFFIXES):
        return 'ключ, сертификат или файл конфигурации стенда'
    return None


def _sanitize_inside(directory: Path, root: Path, dry_run: bool, out: dict) -> None:
    """Убрать из сохраняемого каталога диагностики ключи, профили и файлы с секретами.

    Верхний уровень проверяется в sanitize_stand; здесь — всё, что глубже:
    иначе ключ или строка авторизации прячется в logs/deep/ и переживает «режим сохранения».
    """
    for dirpath, dirnames, filenames in os.walk(str(directory), followlinks=False):
        current = Path(dirpath)
        for name in list(dirnames):
            child = current / name
            try:
                rel = child.relative_to(root).as_posix()
            except ValueError:
                continue
            if _is_reparse(child):
                out['refused'].append(rel)
                dirnames.remove(name)
                continue
            reason = _payload_reason(child)
            if reason is None:
                continue
            dirnames.remove(name)
            if not dry_run:
                try:
                    shutil.rmtree(str(child))
                except OSError as exc:
                    out['refused'].append(f'{rel}: {type(exc).__name__}')
                    continue
            out['removed'].append(f'{rel} ({reason})')
        for name in filenames:
            child = current / name
            try:
                rel = child.relative_to(root).as_posix()
            except ValueError:
                continue
            if _is_reparse(child):
                out['refused'].append(rel)
                continue
            reason = _payload_reason(child)
            if reason is None and _looks_secret(child):
                reason = 'секрет в файле'
            if reason is None:
                continue
            if not dry_run:
                try:
                    child.unlink()
                except OSError as exc:
                    out['refused'].append(f'{rel}: {type(exc).__name__}')
                    continue
            out['removed'].append(f'{rel} ({reason})')


def sanitize_stand(root, session, dry_run: bool = True) -> dict:
    """Режим сохранения для разбора ошибки: оставить только диагностику.

    Удаляются клиенты, профили, приватные ключи, сертификаты и файлы с секретами;
    остаются журналы и отчёты. Ничего вне root не трогается.
    """
    root = Path(root)
    marker, reasons = _own_stand(root, session)
    out = {'removed': [], 'kept': [], 'refused': [], 'dry_run': bool(dry_run), 'ok': False}
    if reasons:
        out['refused'] = list(reasons)
        return out
    locks = active_profile_locks(root)
    if not dry_run and locks:
        out['refused'] = ['профиль занят: ' + ', '.join(locks)]
        return out
    try:
        entries = sorted(root.iterdir())
    except OSError as exc:
        out['refused'] = [f'{type(exc).__name__}: {exc}']
        return out
    for entry in entries:
        name = entry.name
        if name == MARKER:
            out['kept'].append(name)
            continue
        if _is_reparse(entry):
            out['refused'].append(name)
            continue
        reason = _payload_reason(entry)
        if reason is None and entry.is_file() and _looks_secret(entry):
            reason = 'секрет в файле'
        if reason is None and entry.is_dir():
            # Сохраняемый каталог диагностики: ключи и секреты внутри тоже не остаются.
            _sanitize_inside(entry, root, dry_run, out)
            out['kept'].append(name)
            continue
        if reason is None:
            out['kept'].append(name)
            continue
        if dry_run:
            out['removed'].append(f'{name} ({reason})')
            continue
        try:
            if entry.is_dir():
                shutil.rmtree(str(entry))
            else:
                entry.unlink()
            out['removed'].append(f'{name} ({reason})')
        except OSError as exc:
            out['refused'].append(f'{name}: {type(exc).__name__}')
    out['ok'] = not out['refused']
    return out


def _parse_created(value) -> dt.datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed


def expired_stands(scratch, ttl_hours: float = 24, now: dt.datetime | None = None) -> list[dict]:
    """Стенды в scratch старше ttl_hours. Только отчёт, ничего не удаляет."""
    scratch = Path(scratch)
    out: list[dict] = []
    if not scratch.is_dir():
        return out
    moment = now or dt.datetime.now(dt.timezone.utc)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=dt.timezone.utc)
    try:
        entries = sorted(scratch.iterdir())
    except OSError:
        return out
    for entry in entries:
        if not entry.is_dir() or not entry.name.startswith(PREFIXES):
            continue
        marker = read_marker(entry)
        if not isinstance(marker, dict):
            continue
        created = _parse_created(marker.get('created'))
        if created is None:
            continue
        age = (moment - created).total_seconds() / 3600.0
        item = {'root': str(entry), 'session': marker.get('session'), 'age_hours': round(age, 2)}
        if age > ttl_hours:
            out.append(item)
        elif age < -ttl_hours:
            # Часы стенда впереди: без такой отметки стенд не попал бы в отчёт никогда.
            out.append(dict(item, anomaly='created в будущем'))
    return out


def pending_cleanup_note(root, session, reason: str) -> Path:
    """Отметка рядом со стендом для разбора принудительно завершённого прогона."""
    root = Path(root)
    parent = root.parent
    if not parent.is_dir():
        raise ValueError('родительский каталог стенда не существует')
    note = parent / (root.name + '.cleanup-required.json')
    payload = {'root': str(root), 'session': session, 'reason': reason,
               'created': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')}
    note.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
    return note