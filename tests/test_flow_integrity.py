"""Cross-layer failures that can silently change an answer during a demo."""
import io
import json
import tempfile
import unittest
from backend import build_reviews
from pathlib import Path
from unittest.mock import patch

from backend import (answer_sections, chat_updates, demo_support, documents, library_management,
                     model_changes, model_qa, ontology, retrieval, store, vector_index)


class FlowIntegrityTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / 'db'
        store.init(self.path)
        with store.connection(self.path, True) as db:
            self.docs = []
            for raw in ['星河受理依赖蓝杉平台。星河受理依赖青松系统。星河受理调用其他接口。',
                        '复核流程依赖白桦平台。复核费用为20元。']:
                doc = documents.parse('流程.txt', raw.encode())
                self.docs.append(doc)
                db.execute('INSERT INTO docs VALUES(?,?,?)', (doc['id'], store.dumps(doc), raw.encode()))
            self.build = dict(name='流程', template='blank', docs=[d['id'] for d in self.docs])
        review=build_reviews.material_preview(self.path,self.build)
        with store.connection(self.path, True) as db:
            self.owner = build_reviews.decide(db,dict(proposal=review['proposal'],revision=1,action='publish',
                                                       selected=list(range(len(review['facts'])))))['id']
            store.record(db,'chat','c',0,dict(turns=[]))

    def query(self, question):
        with store.connection(self.path) as db:
            return retrieval.query(db,dict(scopes=[self.owner],question=question))

    def test_direction_same_chunk_and_dense_leakage(self):
        unrelated = self.docs[1]['chunks'][0]['id']
        with patch.object(vector_index,'search',return_value={unrelated:0.99}):
            result = self.query('星河受理依赖哪些系统？')
            self.assertEqual({r['labels'][-1] for r in result['results']}, {'青松系统','蓝杉平台'})
            self.assertNotIn(unrelated, [r['chunk'] for r in result['results']])
            for name in ('青松系统','蓝杉平台'):
                self.assertIn(name, result['summary'])
            self.assertFalse(self.query('未知流程依赖什么？')['results'])
            self.assertFalse(self.query('星河受理费用是多少？')['results'])
            self.assertIn('星河受理', self.query('谁依赖蓝杉平台？')['summary'])

    def test_trial_does_not_create_versions(self):
        review=build_reviews.material_preview(self.path,self.build)
        with store.connection(self.path) as db:
            before = db.total_changes
            result = build_reviews.BuildReviews(db).trial(dict(proposal=review['proposal'],revision=1, selected=[0,1,2],question='星河受理依赖什么？'))
            self.assertEqual({r['labels'][-1] for r in result['results']},{'蓝杉平台','青松系统'})
            self.assertEqual(db.total_changes, before)

    def test_manual_values_keep_provenance_through_publication(self):
        with store.connection(self.path, True) as db:
            _, graph = store.published(db, self.owner)
            node = next(n for n in graph['instances'] if n['name']=='蓝杉平台')
            change = dict(owner=self.owner, version=1, operation='property', old=node['name'],
                          key='负责人', value='李工')
            with self.assertRaises(ValueError):
                ontology.edit(db, dict(change, node='wrong_id'))
            ontology.edit(db, dict(change, node=node['id']))
            concepts = graph['concepts']
            concepts[0]['def'] = '经审核的业务定义'
            ontology.edit(db, dict(owner=self.owner, version=2, operation='schema',
                                   concepts=concepts, schema=graph['schema']))
            self.assertNotIn('负责人', str(store.published(db,self.owner,1)[1]))
        for q, expected in [('蓝杉平台的负责人是谁？','李工'),
                            (concepts[0]['name']+'的定义是什么？','经审核的业务定义')]:
            result = self.query(q)
            field = next(f for f in result['fields'] if f['value']==expected)
            self.assertFalse(result['summary'])
            self.assertTrue(field['edited'])
            self.assertFalse(field.get('chunks'))
            with patch.object(model_qa,'urlopen') as gateway:
                self.assertEqual(model_qa.synthesize(q,result), 'edited-record')
                gateway.assert_not_called()

    def test_project_updates_are_atomic_and_keep_other_memberships(self):
        doc = self.docs[0]['id']
        with store.connection(self.path,True) as db:
            library_management.add_files(db,'p1',[doc])
        with self.assertRaises(ValueError), store.connection(self.path,True) as db:
            library_management.add_files(db,'p2',[doc,'deleted'])
        sql="SELECT data FROM records WHERE kind='membership' AND id=?"
        with store.connection(self.path,True) as db:
            self.assertEqual(json.loads(db.execute(sql,(doc,)).fetchone()[0]),['p1'])
            library_management.add_files(db,'p2',[doc,doc])
            self.assertEqual(json.loads(db.execute(sql,(doc,)).fetchone()[0]),['p1','p2'])

    def test_reader_does_not_block_version_save(self):
        with store.connection(self.path) as reader:
            self.assertEqual(store.published(reader,self.owner)[0]['version'],1)
            with store.connection(self.path, True) as db:
                db.execute('PRAGMA busy_timeout=250')
                ontology.edit(db,dict(owner=self.owner,version=1,operation='rename',
                                      old='蓝杉平台',name='新平台'))
            self.assertEqual(store.published(reader,self.owner)[0]['version'],1)
        self.assertEqual(self.query('星河受理依赖什么？')['versions'][self.owner],2)

    def test_bad_vector_configuration_keeps_graph_results(self):
        cfg = self.path.parent / 'bad.json'
        cfg.write_text('{"batch_size": "invalid"}')
        with patch.dict('os.environ', KNOWKNOW_VECTOR_CONFIG=str(cfg)):
            result = self.query('星河受理依赖什么？')
            self.assertIn('配置有误', result['vectorNotice'])
            self.assertIn('蓝杉平台', result['summary'])

    def test_identifiers_and_short_broadband_question(self):
        demo_support.install(self.path)
        with store.connection(self.path) as db:
            owner = next(o['id'] for o in store.catalog(db)['ontologies'] if '医药演示' in o['name'])
            for suffix in ['099','0180']:
                result = retrieval.query(db,dict(scopes=[owner],question='JW-'+suffix+' 是什么预警？'))
                self.assertFalse(result['results'] or result['fields'])
            result = retrieval.query(db,dict(scopes=[owner],question='jw-018 是什么预警，对应哪张工单？'))
            self.assertIn('JW-018',result['results'][0]['excerpt'])
            self.assertTrue(result['fields'])
            self.assertTrue(all('JW-018' in f['name'] for f in result['fields']))
            queries=['家宽装机需要用到哪些系统？','家庭宽带装机依赖哪些系统？']
            answers=[retrieval.query(db,dict(scopes=['o1'],question=q)) for q in queries]
            systems=[{r['labels'][-1] for r in a['results'] if r['mode']=='依赖路径'} for a in answers]
            self.assertEqual(len(systems[0]),5)
            self.assertEqual(*systems)

    def test_period_mean_requires_matching_count_and_evidence(self):
        q = '如果三期为 8、8、8.03 元，还算地板价吗？'
        self.assertEqual(answer_sections.period_mean(q),'8.01')
        self.assertNotIn('8.01',answer_sections.supported_numbers('单期金额',q))
        self.assertIn('8.01',answer_sections.supported_numbers('三期月均金额',q))
        self.assertIsNone(answer_sections.period_mean('12期为8、9元'))
        self.assertIsNone(answer_sections.period_mean('三期为8、9元'))

    def test_prompt_keeps_each_ontology_and_unique_chunk_once(self):
        rows = [dict(owner=o,chunk=c) for o,c in [('a',1),('a',1),('a',2),('b',1)]]
        self.assertEqual(model_qa.prompt_rows(rows),[rows[0],rows[3],rows[2]])

    def test_schema_edit_updates_instance_relations_and_rejects_dangling_references(self):
        with store.connection(self.path, True) as db:
            _, g = store.published(db, self.owner)
            edges = [dict(e,label='依托') if e['label']=='依赖' else e for e in g['schema']]
            edit = dict(owner=self.owner,version=1,operation='schema',schema=edges,concepts=g['concepts'])
            with self.assertRaises(ValueError):
                ontology.edit(db, dict(edit,schema=[]))
            ontology.edit(db, edit)
            _, new = store.published(db, self.owner)
            self.assertEqual(sum(e['label']=='依托' for e in new['edges']),3)
            self.assertEqual([e['chunks'] for e in new['edges']], [e['chunks'] for e in g['edges']])
            self.assertEqual(store.published(db,self.owner,1)[1],g)
        answer=self.query('星河受理依托什么？')
        self.assertIn('星河受理依托蓝杉平台',answer['summary'])
        self.assertEqual({r['labels'][-1] for r in answer['results']},{'蓝杉平台','青松系统'})

    def test_private_query_rejects_obsolete_base_but_can_discard(self):
        with store.connection(self.path, True) as db:
            edit=dict(owner=self.owner,version=1,operation='rename',old='蓝杉平台',name='新平台')
            draft=chat_updates.change(db, dict(edit,chat='c',mode='local',api='version'))
            ontology.edit(db,edit)
            with self.assertRaises(store.Conflict):
                chat_updates.snapshots(db,'c',[self.owner],{self.owner:draft['id']})
            chat_updates.change(db,dict(chat='c',owner=self.owner,mode='discard',previous=draft['id']))

    def test_unconfigured_edits_and_materials_still_reviewable(self):
        with patch.object(model_changes.native_build,'settings',return_value={}):
            reply=model_changes.edit_intent(dict(text='把蓝杉平台改名为蓝杉系统',operation='rename'))
            self.assertEqual(reply['source'],'unconfigured')
            preview=build_reviews.material_preview(self.path,dict(self.build,owner=self.owner,version=1))
            self.assertEqual(preview['source'],'unconfigured')
            self.assertEqual(preview['status'],'NO_CHANGE')
            self.assertEqual(preview['facts'],[])

    def test_claims_check_the_actual_quote_and_numbers(self):
        answer=self.query('复核费用是多少？')
        claims=[dict(source='S1',quote='复核费用为20元。',text='费用为300元'),
                dict(source='S1',quote='复核费用为20元。',text='费用为20万元'),
                dict(source='S1',quote='复核费用为 20 元。',text='费用为20元'),
                dict(source='S1',quote='复核费用为20元。',text='费用为20元')]
        response={'choices':[{'message':{'content':json.dumps({'claims':claims})}}]}
        with patch.object(model_qa,'settings',return_value={'base_url':'http://localhost','model':'test'}), \
             patch.object(model_qa,'urlopen',return_value=io.BytesIO(json.dumps(response).encode())):
            self.assertEqual(model_qa.synthesize('复核费用是多少？',answer),'model')
        self.assertEqual([(c['text'],c['quote']) for c in answer['claims']],[('费用为20元','复核费用为20元。')])

    def test_quotation_cannot_substitute_another_batch_in_the_same_chunk(self):
        answer = self.query('复核费用是多少？')
        answer['results'][0]['excerpt']='JW-018 已登记。JW-061 未登记。'
        claims=[dict(source='S1',quote='JW-061 未登记。',text='未登记'),
                dict(source='S1',quote='JW-018 已登记。',text='AB-018 已登记'),
                dict(source='S1',quote='JW-018 已登记。',text='JW-018 已登记')]
        response={'choices':[{'message':{'content':json.dumps({'claims':claims})}}]}
        with patch.object(model_qa,'settings',return_value={'base_url':'http://localhost','model':'test'}), \
             patch.object(model_qa,'urlopen',return_value=io.BytesIO(json.dumps(response).encode())):
            self.assertEqual(model_qa.synthesize('JW-018 登记了吗？',answer),'model')
        self.assertEqual([c['text'] for c in answer['claims']],['JW-018 已登记'])
