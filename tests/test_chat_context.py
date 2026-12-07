from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from backend import chat_context, store


class ContextTest(unittest.TestCase):
    def test_scope_version_and_chat_boundaries(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'db'
            store.init(path)
            with store.connection(path, True) as db:
                version = store.published(db, 'o1')[0]['version']
                question = '它支撑哪些环节？'
                request = dict(chat='first', scopes=['o1'], question=question)
                turn = {'q': '此前的办理问题', 'ds': 'o1', 'answer': {
                    'versions': {'o1': version}, 'results': [{'labels': ['受理建单', 'CRM 系统']}],
                    'summary': 'CRM 系统'}}
                store.record(db, 'chat', 'first', 0, {'turns': [turn]})
                query, history = chat_context.prepare(db, request, {})
                self.assertEqual(query, 'CRM 系统支撑哪些环节？')
                self.assertEqual(history[-1]['answer'], 'CRM 系统')
                for changes in ({'chat': 'second'}, {'scopes': ['o2']}, {'drafts': {'o1': 'new-draft'}}):
                    self.assertEqual(chat_context.prepare(db, dict(request, **changes), {}), (question, []))
                info, graph = store.published(db, 'o1')
                store.publish(db, info, graph, '已发布新版', [])
                self.assertEqual(chat_context.prepare(db, request, {}), (question, []))
