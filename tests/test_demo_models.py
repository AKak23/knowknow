import json
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4
from unittest.mock import patch

from backend import build_reviews, demo_support, documents, library_management, native_build, store


class DemoModelsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'db'
        store.init(self.path)
        demo_support.install(self.path)
        self.owners = {json.loads(row[2])['name']: row[0] for row in demo_support.snapshot()[0]}

    def approve(self, db, state):
        self.assertEqual(state['status'], 'PENDING_REVIEW')
        proposal = state['proposal']
        detail = build_reviews.BuildReviews(db).detail(proposal)[1]
        self.assertFalse(db.execute('SELECT 1 FROM versions WHERE owner=?',(detail['owner'],)).fetchone())
        return build_reviews.decide(db, dict(proposal=proposal, revision=1, action='publish'))

    def test_restart_dispatches_pending_jobs_without_a_status_request(self):
        with store.connection(self.path,True) as db:
            for name,status in [('waiting','QUEUED'),('interrupted','RUNNING'),('finished','COMPLETED')]:
                db.execute('INSERT INTO model_jobs VALUES(?,?,?)',(name,'{}',store.dumps(dict(status=status))))
        jobs = native_build.Jobs(self.path)
        with patch.object(jobs,'run') as run:
            jobs.resume_pending()
            jobs.pool.shutdown()
            self.assertEqual([call.args[0] for call in run.call_args_list],['waiting','interrupted'])

    def test_fixed_build_requires_upload_and_review_before_publication(self):
        with store.connection(self.path,True) as db:
            raw = '本次上传的装维业务手册。'.encode()
            doc = documents.parse('装维手册.txt',raw)
            db.execute('INSERT INTO docs VALUES(?,?,?)',(doc['id'],store.dumps(doc),raw))
            original_info,original = store.published(db,'o1')
        jobs = native_build.Jobs(self.path,use_demos=True)
        self.addCleanup(jobs.pool.shutdown)
        request = dict(docs=[doc['id']],requestId='fixed',name='家庭宽带本体',preset='broadband')
        with patch.object(native_build,'ready',return_value=True), patch.object(jobs,'schedule'):
            with self.assertRaises(ValueError):
                jobs.submit(dict(request,docs=[]))
            state = jobs.submit(request)
            self.assertEqual(state['status'],'QUEUED')
            self.assertNotIn('readyAt',state)
            native_build.write_state(self.path,'fixed',status='FAILED',error='invalid evidence')
            self.assertEqual(jobs.status('fixed')['status'],'FAILED')
            native_build.write_state(self.path,'fixed',status='FAILED',gatewayFailed=True,error='HTTP 503')
            result=jobs.submit(request)
            self.assertTrue(result['fixedBuild'])
            self.assertEqual(result['source'],'reviewed-fallback')
            self.assertEqual(jobs.status('fixed'),result)
            with store.connection(self.path,True) as db:
                approved = self.approve(db, result)
                with self.assertRaises(store.Conflict):
                    build_reviews.decide(db,dict(proposal=result['proposal'],revision=1,action='publish'))
                info,graph = store.published(db,approved['id'])
                self.assertEqual((info['name'],info['version']),('家庭宽带本体',1))
                self.assertEqual(graph['docs'],original['docs'] + request['docs'])
                for layer in ('concepts','instances'):
                    self.assertEqual([(n['name'],n['u'],n['v']) for n in graph[layer]],
                                     [(n['name'],n['u'],n['v']) for n in original[layer]])
                nodes = {n['id'] for n in graph['instances']}
                self.assertEqual(len(graph['edges']),len(original['edges']))
                self.assertTrue(all(e['source'] in nodes and e['target'] in nodes for e in graph['edges']))
                self.assertEqual(store.published(db,'o1'),(original_info,original))

    def test_broadband_build_survives_template_deletion(self):
        jobs = native_build.Jobs(self.path,use_demos=True)
        self.addCleanup(jobs.pool.shutdown)
        with store.connection(self.path,True) as db:
            info,graph = store.published(db,'o1')
            # A queued build must keep even a locally customized scenario name.
            graph['instances'][0]['name'] = '场景定制'
            edited = store.publish(db,info,graph,'定制业务模板',[])
        request = dict(name='家庭宽带本体',docs=graph['docs'][:1],preset='broadband')
        with patch.object(native_build,'ready',return_value=True), patch.object(jobs,'schedule'):
            jobs.submit(dict(request,requestId='before'))
            with store.connection(self.path,True) as db:
                library_management.delete(db,'ontology','o1',edited['version'])
            jobs.submit(dict(request,requestId='after',scope=['i_install']))
            for token in ('before','after'):
                native_build.write_state(self.path,token,status='FAILED',gatewayFailed=True,error='HTTP 503')
                self.assertTrue(jobs.status(token)['fixedBuild'])
        with store.connection(self.path,True) as db:
            _,before = store.published(db,self.approve(db,jobs.status('before'))['id'])
            self.assertEqual(before['instances'][0]['name'],'场景定制')
            owner = self.approve(db,jobs.status('after'))['id']
            info,after = store.published(db,owner)
            self.assertEqual(info['version'],1)
            self.assertEqual([n['id'] for n in after['instances'] if n['type']=='scenario'],[owner+'_i_install'])
            self.assertFalse(db.execute("SELECT 1 FROM versions WHERE owner='o1'").fetchone())
            self.assertEqual(store.seed_graph('o1')['instances'][0]['id'],graph['instances'][0]['id'])

    def test_broadband_copy_answers_use_its_own_graph_and_sources(self):
        with store.connection(self.path, True) as db:
            info, template = store.published(db,'o1')
            copy = self.approve(db,demo_support.stage_broadband(db,'家庭宽带本体',[],info['version']))['id']
            _, graph = store.published(db,copy)
            edges = {edge['id'] for edge in graph['edges']}
            for question in demo_support.preset_library()['o1']['questions']:
                with self.subTest(question=question):
                    original = demo_support.preset_answer(db,question,['o1'])
                    answer = demo_support.preset_answer(db,question,[copy])
                    self.assertEqual(answer['versions'],{copy:1})
                    self.assertEqual(answer['summary'],original['summary'])
                    self.assertEqual([r['excerpt'] for r in answer['results']],[r['excerpt'] for r in original['results']])
                    for row in answer['results']:
                        self.assertEqual(row['owner'],copy)
                        self.assertTrue(set(row['path']['edges']).issubset(edges))
            partial = self.approve(db,demo_support.stage_broadband(db,'仅报修',[],info['version'],['i_repair']))['id']
            self.assertIsNone(demo_support.preset_answer(db,'家庭宽带装机依赖哪些系统？',[partial]))
            raw = '本社区宽带装机费用为每次 100 元。'.encode()
            doc = documents.parse('收费细则.txt',raw)
            db.execute('INSERT INTO docs VALUES(?,?,?)',(doc['id'],store.dumps(doc),raw))
            priced = self.approve(db,demo_support.stage_broadband(db,'含收费文件',[doc['id']],info['version']))['id']
            self.assertIsNone(demo_support.preset_answer(db,'装机费用怎么收？',[priced]))

    def test_selected_scope_and_note_reach_the_published_graph(self):
        with store.connection(self.path,True) as db:
            info, template = store.published(db,'o1')
            scenario = next(n for n in template['instances'] if n['type']=='scenario')
            result = self.approve(db,demo_support.stage_broadband(db,'范围验收',template['docs'][:1],info['version'],
                                                    [scenario['id']],'使用确认的办理口径'))
            published,graph = store.published(db,result['id'])
            self.assertIn('使用确认的办理口径',published['desc'])
            self.assertEqual([n['name'] for n in graph['instances'] if n['type']=='scenario'],[scenario['name']])
            nodes={n['id'] for n in graph['instances']}
            self.assertTrue(all(e['source'] in nodes and e['target'] in nodes for e in graph['edges']))

    def test_preset_requires_matching_question_scope_and_graph(self):
        question = '家庭宽带装机依赖哪些系统？'
        with store.connection(self.path, True) as db:
            answer = demo_support.preset_answer(db,question,['o1'])
            self.assertIn('CRM',answer['summary'])
            self.assertEqual(len(answer['results']),5)
            self.assertTrue(all(row['path'] for row in answer['results']))
            self.assertEqual(answer,demo_support.preset_answer(db,question[:-1],['o1']))
            self.assertIsNone(demo_support.preset_answer(db,'某个新问题',['o1']))
            self.assertIsNone(demo_support.preset_answer(db,question,['o1','o2']))
            info,graph = store.published(db,'o1')
            store.publish(db,info,graph,'新版本',[])
            self.assertIsNone(demo_support.preset_answer(db,question,['o1']))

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

    def test_long_running_build_waits_for_its_own_result(self):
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
        self.assertEqual(preview['status'],'RUNNING')
        self.assertNotIn('ontology',preview)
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
