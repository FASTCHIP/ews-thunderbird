import ast
import base64
import datetime as dt
import hmac
import unittest
from http.server import BaseHTTPRequestHandler
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree as ET


S = 'http://schemas.xmlsoap.org/soap/envelope/'
M = 'http://schemas.microsoft.com/exchange/services/2006/messages'
T = 'http://schemas.microsoft.com/exchange/services/2006/types'
NS = {'s': S, 'm': M, 't': T}


class TestLiveFixtureScope(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Load only the handler and its helpers, without the live runner or TLS dependencies.
        source = Path(__file__).with_name('xpi_live.py')
        tree = ast.parse(source.read_text(encoding='utf8'))
        tree.body = [node for node in tree.body if
                     getattr(node, 'name', None) in {'Handler', 'check', 'tag'}
                     or (isinstance(node, ast.Assign)
                         and getattr(node.targets[0], 'id', None) == 'READ_OPS')]
        scope = dict(globals())
        exec(compile(tree, str(source), 'exec'), scope)
        cls.handler = scope['Handler']

    def post(self, op, authenticated=False, folder='folder-alice'):
        body = f'''<s:Envelope xmlns:s="{S}" xmlns:m="{M}" xmlns:t="{T}">
          <s:Header>
            <t:RequestServerVersion Version="Exchange2010_SP2"/>
            <t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext>
          </s:Header>
          <s:Body><m:{op}><m:SyncFolderId><t:FolderId Id="{folder}"/>
          </m:SyncFolderId></m:{op}></s:Body>
        </s:Envelope>'''.encode()
        trace, replies = [], []
        request = self.handler.__new__(self.handler)
        request.server = SimpleNamespace(fixture={
            'phase': 'ui', 'trace': trace, 'passwords': {'alice': 'synthetic'},
            'day': dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc),
        })
        request.path = '/EWS/Exchange.asmx'
        request.headers = {'Content-Length': str(len(body)), 'SOAPAction': f'"{M}/{op}"'}
        if authenticated:
            request.headers['Authorization'] = 'Basic ' + base64.b64encode(b'alice@dept.invalid:synthetic').decode()
        request.rfile = BytesIO(body)
        request.answer = lambda status, body=b'', **headers: replies.append((status, body))
        request.do_POST()
        self.assertEqual(len(replies), 1)
        self.assertEqual(len(trace), 1)
        self.assertEqual(trace[0]['op'], op)
        return replies[0], trace[0]

    def test_allowed_operations_reach_authentication(self):
        for op in ('GetFolder', 'FindItem', 'GetItem', 'SyncFolderItems'):
            with self.subTest(op=op):
                (status, _), obs = self.post(op)
                self.assertNotIn('fixtureError', obs)
                self.assertEqual(status, 401)

    def test_operations_outside_allowlist_are_rejected(self):
        for op in ('CreateItem', 'UpdateItem', 'DeleteItem', 'FindFolder', 'UnknownOperation'):
            with self.subTest(op=op):
                (status, _), obs = self.post(op, authenticated=True)
                self.assertEqual(status, 500)
                self.assertEqual(obs['fixtureError'], 'unexpected write operation')
                self.assertIsNone(obs['who'])

    def test_sync_response_allows_window_read_fallback(self):
        (status, body), obs = self.post('SyncFolderItems', authenticated=True)
        self.assertNotIn('fixtureError', obs)
        self.assertEqual(status, 200)
        self.assertEqual(obs['who'], 'alice')
        code = ET.fromstring(body).findtext(
            's:Body/m:SyncFolderItemsResponse/m:ResponseMessages/'
            'm:SyncFolderItemsResponseMessage/m:ResponseCode', namespaces=NS)
        self.assertEqual(code, 'ErrorInvalidOperation')

    def test_sync_cannot_read_another_mailbox(self):
        (status, _), obs = self.post('SyncFolderItems', authenticated=True, folder='folder-bob')
        self.assertEqual(status, 500)
        self.assertEqual(obs['fixtureError'], 'folder mismatch')


if __name__ == '__main__':
    unittest.main()
