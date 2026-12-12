"""ExtensionAPI schema must declare every function the code exposes and the pages call.

An undeclared function is not callable in a real Thunderbird: the call throws
"TypeError: api.<name> is not a function" or is rejected by the schema validator,
while stub-based page tests keep passing.
"""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
XPI = ROOT / 'xpi'
PAGES = ['options.js', 'meetings.js', 'planner-ui.js', 'organizer-ui.js', 'roster-ui.js']


IDENT = re.compile(r'[A-Za-z_$][\w$]*')


def schema_namespace():
    data = json.loads((XPI / 'schema.json').read_text(encoding='utf8'))
    return {entry['namespace']: entry for entry in data}


def schema_functions():
    return {name: {fn['name'] for fn in entry.get('functions', [])}
            for name, entry in schema_namespace().items()}


def schema_events():
    return {name: {ev['name'] for ev in entry.get('events', [])}
            for name, entry in schema_namespace().items()}


def _skip_string(js, i):
    """Return the index just past the string literal that starts at js[i]."""
    quote, i, n = js[i], i + 1, len(js)
    while i < n:
        ch = js[i]
        if ch == '\\':
            i += 2
            continue
        if ch == quote:
            return i + 1
        i += 1
    return n


def _skip_regex(js, i):
    """Return the index just past the regex literal that starts at js[i] ('/')."""
    i, n, in_class = i + 1, len(js), False
    while i < n:
        ch = js[i]
        if ch == '\\':
            i += 2
            continue
        if ch == '[':
            in_class = True
        elif ch == ']':
            in_class = False
        elif ch == '/' and not in_class:
            i += 1
            while i < n and js[i].isalpha():
                i += 1
            return i
        i += 1
    return n


def top_level_keys(js):
    """Member names declared at brace depth 0 inside an object literal body.

    Nested object literals (event-manager options, returned records) are not
    members of the exposed API object and must not be reported as such.
    """
    keys, depth, i, n = [], 0, 0, len(js)
    prev = '{'
    while i < n:
        ch = js[i]
        if ch in '"\'':
            i = _skip_string(js, i)
            prev = 'v'
            continue
        if ch == '`':
            i = _skip_string(js, i)
            prev = 'v'
            continue
        if ch == '/' and prev in '{(,=:[!&|?;' and i + 1 < n and js[i + 1] not in '/*':
            i = _skip_regex(js, i)
            prev = 'v'
            continue
        if ch in '{[(':
            depth += 1
            prev = ch
            i += 1
            continue
        if ch in '}])':
            depth -= 1
            prev = ch
            i += 1
            continue
        if depth == 0 and (ch.isalpha() or ch in '_$'):
            match = IDENT.match(js, i)
            word, look = match.group(0), match.end()
            while look < n and js[look] in ' \t\r\n':
                look += 1
            if look < n and js[look] == ':' and not js.startswith('::', look) and prev in '{,':
                keys.append(word)
            prev = 'v'
            i += len(word)
            continue
        if not ch.isspace():
            prev = ch
        i += 1
    return keys


def getapi_block():
    source = (XPI / 'api.js').read_text(encoding='utf8')
    start = source.index('getAPI(context){')
    end = source.index('nativeBookSelected(key,id,q){', start)
    block = source[start:end]
    return block[block.index('ewsReader:{') + len('ewsReader:{'):]


def exposed_by_getapi():
    return set(top_level_keys(getapi_block()))


def exposed_events():
    return set(re.findall(r"name\s*:\s*'ewsReader\.([A-Za-z_$][\w$]*)'", getapi_block()))


def called_by_pages():
    used = set()
    for name in PAGES:
        path = XPI / name
        if not path.exists():
            continue
        used |= set(re.findall(r'\bapi\.([A-Za-z_$][\w$]*)\s*\(', path.read_text(encoding='utf8')))
    return used


class ApiSchemaCoverage(unittest.TestCase):
    def test_every_called_function_is_declared(self):
        declared = schema_functions()['ewsReader']
        missing = sorted(called_by_pages() - declared)
        self.assertEqual(missing, [], 'функции вызываются со страниц, но не объявлены в schema.json: %s' % missing)

    def test_every_exposed_function_is_declared(self):
        declared = schema_functions()['ewsReader'] | schema_events()['ewsReader']
        missing = sorted(exposed_by_getapi() - declared)
        self.assertEqual(missing, [], 'функции отдаются через getAPI, но не объявлены в schema.json: %s' % missing)

    def test_every_declared_function_is_exposed(self):
        declared = schema_functions()['ewsReader'] | schema_events()['ewsReader']
        extra = sorted(declared - exposed_by_getapi())
        self.assertEqual(extra, [], 'функции объявлены в schema.json, но не отдаются через getAPI: %s' % extra)

    def test_every_exposed_event_is_declared(self):
        declared = schema_events()['ewsReader']
        self.assertEqual(sorted(exposed_events() - declared), [],
                         'события отдаются через getAPI, но не объявлены в schema.json')

    def test_scanner_ignores_nested_members(self):
        # The event manager declares context/name/register inside its options
        # object; these are not API members, and a depth-blind scan reported them.
        sample = ("onX:new EventManager({context,name:'ewsReader.onX',"
                  "register:fire=>{}}).api(),real:k=>this.call(k)")
        self.assertEqual(top_level_keys(sample), ['onX', 'real'])

    def test_scanner_sees_top_level_and_skips_lookalikes(self):
        sample = ("a:1,b:async k=>f('x:y',{z:1}),c:async(...p)=>{if(q){return r}},"
                  "d:/a:b/.test(s)")
        self.assertEqual(top_level_keys(sample), ['a', 'b', 'c', 'd'])

    def test_new_storage_functions_present(self):
        declared = schema_functions()['ewsReader']
        for name in ('clearCache', 'localInventory', 'forgetLocal'):
            self.assertIn(name, declared)

    def test_negative_control_detects_undeclared(self):
        # Guard against a vacuous test: the same pipeline must flag a name that
        # is deliberately not in schema.json.
        declared = schema_functions()['ewsReader']
        self.assertNotIn('clearCacheMissingForTest', declared)
        fake_used = called_by_pages() | {'clearCacheMissingForTest'}
        self.assertEqual(sorted(fake_used - declared), ['clearCacheMissingForTest'])

    def test_negative_control_on_real_files_flags_missing_declaration(self):
        # Reproduce the original defect on copies: drop one function from
        # schema.json and require the gate to report exactly that name.
        import shutil
        import tempfile
        global XPI
        saved = XPI
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            shutil.copy(saved / 'api.js', tmp / 'api.js')
            data = json.loads((saved / 'schema.json').read_text(encoding='utf8'))
            for entry in data:
                entry['functions'] = [f for f in entry['functions'] if f['name'] != 'localInventory']
            (tmp / 'schema.json').write_text(json.dumps(data), encoding='utf8')
            try:
                XPI = tmp
                missing = sorted(exposed_by_getapi() - schema_functions()['ewsReader']
                                 - schema_events()['ewsReader'])
                self.assertEqual(missing, ['localInventory'])
            finally:
                XPI = saved


if __name__ == '__main__':
    unittest.main()