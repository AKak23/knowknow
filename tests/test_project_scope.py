"""One ontology, two project-specific sources, and no external retrieval."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from backend import build_reviews, chat_context, retrieval, store, vector_index, wiki_library
from scripts.probe_delivery_v1 import add_source, publish


class ProjectScope(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)/'db'
        store.init(self.path, seed=False)
        search = patch.object(vector_index, 'search', return_value={})
        self.search = search.start()
        self.addCleanup(search.stop)
        with store.connection(self.path, True) as db:
            for key in ('a','b'):
                store.record(db, 'project', key, 0, dict(id=key, name=key))
        self.a = add_source(self.path, '澄海', '澄海开通依赖紫竹平台。', 'a')
        self.b = add_source(self.path, '云舟', '云舟开通依赖天湖网关。', 'b')
        self.info, _ = publish(self.path, '共享本体', [self.a, self.b])
        self.owner = self.info['id']
        self.request = dict(scopes=[self.owner], question='云舟开通依赖什么？')
        with store.connection(self.path, True) as db:
            store.record(db, 'ontology-projects', self.owner, 0, ['a','b'])
            self.cid = store.document(db, self.b)['chunks'][0]['id']

    def test_both_directions_ranking_and_unscoped(self):
        with store.connection(self.path, True) as db:
            original = store.published(db, self.owner)
            for project in ('a', 'b'):
                body = dict(self.request, project=project)
                answer = retrieval.query(db, body, {self.owner: original})
                self.assertEqual(self.search.call_args.args[1], [getattr(self, project)])
                comparison = retrieval.compare_published(db, dict(body, owner=self.owner, version=1))
                for result in (answer, comparison, wiki_library.pages(db, project), retrieval.project_search(db, body)):
                    self.assertEqual(self.cid in store.dumps(result), project=='b')
                self.assertEqual('天湖网关' in store.dumps(answer), project=='b')
                inverse = retrieval.query(db, dict(body, question='澄海开通依赖什么？'))
                self.assertEqual('紫竹平台' in store.dumps(inverse), project=='a')
            self.assertEqual(original, store.published(db, self.owner))
            self.assertIn(self.cid, store.dumps(retrieval.query(db,self.request)))
            store.record(db, 'membership', self.b, 0, ['a','b'])
            self.assertIn(self.cid, store.dumps(retrieval.query(db,dict(self.request,project='a'))))
            store.record(db, 'ontology-projects', self.owner, 1, ['b'])
            self.assertNotIn(self.cid, store.dumps(retrieval.query(db,dict(self.request,project='a'))))

    def test_chat_move_scope_change_and_followup(self):
        with store.connection(self.path, True) as db:
            answer = retrieval.query(db, dict(self.request,project='b'))
            turn = dict(ds=self.owner, q=self.request['question'], answer=answer)
            data = dict(turns=[turn], project='b')
            store.record(db, 'chat', 'c', 0, data)
            request = dict(self.request,chat='c')
            self.assertTrue(chat_context.prepare(db, request, {})[1])
            with self.assertRaises(store.Conflict):
                retrieval.query(db, dict(request,project='a'))
            store.record(db,'chat','c',1,dict(data,project='a'))
            self.assertNotIn(self.cid, store.dumps(retrieval.query(db,request)))
            self.assertFalse(chat_context.prepare(db, request, {})[1])
            store.record(db,'chat','c',2,data)
            store.record(db,'membership',self.b,0,['a'])
            self.assertFalse(chat_context.prepare(db, request, {})[1])
            self.assertNotIn(self.cid, store.dumps(retrieval.query(db,request)))

    def test_candidate_scope(self):
        c = add_source(self.path, '青岛', '青岛开通依赖琥珀网关。', 'b')
        preview = build_reviews.material_preview(self.path, dict(owner=self.owner,version=1,docs=[c],mode='local'))
        with store.connection(self.path) as db:
            for p in ('a', 'b'):
                result = build_reviews.BuildReviews(db).trial(dict(project=p, question='青岛开通依赖什么？',
                    proposal=preview['proposal'],revision=preview['revision'],selected=[0]))
                self.assertEqual('琥珀网关' in store.dumps(result), p=='b')
