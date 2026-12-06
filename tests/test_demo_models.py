import json
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4

from backend import demo_support, native_build, store


class DemoModelsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'db'
        store.init(self.path)
        demo_support.install(self.path)
        self.owners = {json.loads(row[2])['name']: row[0] for row in demo_support.snapshot()[0]}

    def test_all_instances_and_edges_resolve_to_their_types(self):
        with store.connection(self.path) as db:
            for name, owner in self.owners.items():
                _, g = store.published(db, owner)
                types = {n['id'] for n in g['concepts']}
                nodes = {n['id']: n for n in g['instances']}
                schema = {e['id']: e for e in g['schema']}
                self.assertFalse(types.intersection(nodes))
                for node in nodes.values():
                    self.assertIn(node['concept'], types)
                for e in g['edges']:
                    s = schema[e['schema']]
                    self.assertEqual((nodes[e['source']]['concept'], e['label'], nodes[e['target']]['concept']),
                                     (s['source'], s['label'], s['target']))
                if '农业' in name:
                    tanks = [n for n in nodes.values() if 'TANK-01' in n['name']]
                    self.assertEqual(len(tanks), 1)
                    self.assertEqual(tanks[0]['props']['一期记录 EC值'], 3.2)
                    self.assertEqual(tanks[0]['props']['二期记录 EC值'], 2.7)
                    self.assertNotEqual(tanks[0]['propChunks']['一期记录 EC值'], tanks[0]['propChunks']['二期记录 EC值'])
                if '医药' in name:
                    self.assertFalse(any('预警批次' in n['name'] for n in g['concepts']))
                    self.assertNotIn('工作台', [n['name'] for n in nodes.values()])
                    self.assertEqual(next(n for n in nodes.values() if n['name']=='JW-000')['props']['盘点库存'], 0)

    def test_long_running_build_can_show_snapshot_and_still_publish_its_own_result(self):
        owner = next(iter(self.owners.values()))
        with store.connection(self.path, True) as db:
            _, graph = store.published(db, owner)
            db.execute('INSERT INTO model_jobs VALUES(?,?,?)',
                       ('slow', store.dumps(dict(docs=graph['docs'])),
                        store.dumps(dict(status='RUNNING', started=1))))
        jobs = native_build.Jobs(self.path, use_demos=True)
        self.addCleanup(jobs.pool.shutdown)
        jobs.active.add('slow')
        native_build.write_state(self.path, 'slow', status='RUNNING', stage='核对证据')
        preview = jobs.status('slow')
        self.assertTrue(preview['background'] and preview['reused'])
        self.assertEqual(preview['ontology']['id'], owner)
        self.assertEqual(native_build.job_status(self.path, 'slow')['status'], 'RUNNING')
        native_build.write_state(self.path, 'slow', status='COMPLETED', ontology={'id': 'fresh'})
        self.assertEqual(jobs.status('slow')['ontology']['id'], 'fresh')

    def test_fallback_checks_scope_version_bytes_and_remaps_fresh_chunk_ids(self):
        owner = self.owners['医药演示 · 江湾仓批次效期与处置']
        with store.connection(self.path, True) as db:
            info, g = store.published(db, owner)
            self.assertTrue(demo_support.build_backup(db, g['docs']))
            self.assertIsNone(demo_support.build_backup(db, g['docs'][:1]))
            q = demo_support.sample_questions(db)[owner][0]
            # A second upload of the same source files gets fresh document and chunk IDs.
            docs = []
            valid = set()
            for k in g['docs']:
                doc = store.document(db, k)
                raw = db.execute('SELECT original FROM docs WHERE id=?', (k,)).fetchone()[0]
                doc['id'] = uuid4().hex
                for c in doc['chunks']:
                    c['id'] = uuid4().hex
                    valid.add(c['id'])
                db.execute('INSERT INTO docs VALUES(?,?,?)', (doc['id'], store.dumps(doc), raw))
                docs.append(doc['id'])
            fresh = dict(info, id='new-demo', version=0)
            store.publish(db, fresh, dict(g, docs=docs), '构建', [])
            live = dict(versions={'new-demo':1}, results=[])
            answer = demo_support.answer_backup(db, q, live)
            self.assertEqual(answer['versions'], live['versions'])
            self.assertTrue(all(c['source'] in valid for c in answer['claims']))
            self.assertIsNone(demo_support.answer_backup(db, '完全不同的问题', live))
            store.publish(db, dict(fresh, version=1), dict(g, docs=docs), '手工修订', [])
            self.assertIsNone(demo_support.answer_backup(db, q, dict(live, versions={'new-demo':2})))
            db.execute('UPDATE docs SET original=? WHERE id=?', (b'new contents', docs[0]))
            self.assertIsNone(demo_support.build_backup(db, docs))
