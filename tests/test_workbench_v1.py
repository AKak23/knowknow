"""Offline integration tests. All state lives in a fresh temporary SQLite profile."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend import (answer_methods, build_reviews, documents, encyclopedia, file_operations,
                     retrieval, store, vector_index, wiki_library)


class WorkspaceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'db'
        store.init(self.path)
        with store.connection(self.path, True) as db:
            for key in ('group', 'gx', 'gd'):
                store.record(db, 'project', key, 0, dict(id=key, name=key))
            self.add(db, 'a', '广西新装依赖集团平台。'*15, ['group', 'gx'])
            self.add(db, 'b', '广东新装依赖星河系统。', ['group'])

    def add(self, db, key, text, projects):
        doc = documents.parse(key+'.txt', text.encode())
        doc.update(id=key, projects=projects)
        db.execute('INSERT INTO docs VALUES(?,?,?)',(key,store.dumps(doc),text.encode()))

    def test_assignment_duplicate_undo_and_manual_readdition(self):
        with store.connection(self.path, True) as db:
            op = file_operations.assign(db,dict(docs=['a','b','b'],projects=['gx']))
            self.assertEqual(op['count'],1)
            self.assertIsNone(file_operations.assign(db,dict(docs=['b'],projects=['gx']))['undo'])
            second = file_operations.assign(db,dict(docs=['a','b'],projects=['gd']))
            file_operations.assign(db,dict(undo=second['undo']))
            self.assertEqual(file_operations.membership(db,'b')[1],['group','gx'])
            file_operations.assign(db,dict(undo=op['undo']))
            self.assertEqual(file_operations.membership(db,'b')[1],['group'])
            self.assertEqual(file_operations.membership(db,'a')[1],['group','gx'])
            op = file_operations.assign(db,dict(docs=['a','b'],projects=['gd']))
            rev, _ = file_operations.membership(db,'a')
            store.record(db,'membership','a',rev,['group'])
            store.record(db,'membership','a',rev+1,['group','gd'])
            file_operations.assign(db,dict(undo=op['undo']))
            self.assertEqual(file_operations.membership(db,'a')[1],['group','gd'])
            self.assertEqual(file_operations.membership(db,'b')[1],['group'])
            with self.assertRaises(store.Conflict):
                file_operations.assign(db,dict(undo=op['undo']))

    def test_lineage_rejects_cycle_and_stale_tab(self):
        with store.connection(self.path, True) as db:
            file_operations.lineage(db,dict(id='b',prior='a',relation='修订版'))
            with self.assertRaises(store.Conflict):
                file_operations.lineage(db,dict(id='a',prior='b',relation='副本'))
            with self.assertRaises(store.Conflict):
                file_operations.lineage(db,dict(id='b',prior=''))

    def test_recut_frozen_source_and_failure(self):
        params = dict(id='a',width=80,overlap=20)
        preview = file_operations.recut(self.path,params)
        params.update(confirm=True,proof=preview['proof'])
        self.assertGreater(preview['count'],1)
        with store.connection(self.path, True) as db:
            original = store.document(db,'a')
            file_operations.assign(db,dict(docs=['a'],projects=['gd']))
        with self.assertRaises(store.Conflict):
            file_operations.recut(self.path,params)
        params['proof']=file_operations.recut(self.path,dict(params,confirm=False))['proof']
        with patch.object(vector_index,'prepare',side_effect=vector_index.VectorError('离线失败')):
            new = file_operations.recut(self.path,params)
        with store.connection(self.path) as db:
            doc = store.document(db,new['id'])
            self.assertEqual(doc['prior'],'a')
            self.assertEqual(store.document(db,'a'),original)
            self.assertEqual(doc['chunks'][0]['text'][-20:],doc['chunks'][1]['text'][:20])
            self.assertFalse({c['id'] for c in original['chunks']} & {c['id'] for c in doc['chunks']})
            self.assertEqual(db.execute('SELECT message FROM vector_errors WHERE doc=?',(new['id'],)).fetchone()[0],'离线失败')

    def test_fifty_sources_prepared_before_read_and_revisions_isolated(self):
        with store.connection(self.path, True) as db:
            keys = ['source'+str(i) for i in range(50)]
            for i,key in enumerate(keys):
                self.add(db,key,'【开通流程】\n材料编号 '+str(i)+'\n【业务例外】\n第 '+str(i)+' 项',['group']+(['gx'] if not i else []))
            graph=dict(docs=keys,concepts=[],instances=[],schema=[],edges=[])
            info=store.publish(db,dict(id='wiki-test',version=0),graph,'首发',[])
            self.assertTrue(db.execute("SELECT data FROM wiki_topics WHERE owner='wiki-test'").fetchone())
            def topic(project):
                return next(p for p in wiki_library.pages(db,project)['pages'] if p['title']=='开通流程')
            before=db.total_changes
            page=topic('group')
            self.assertEqual(len(page['sources']),50)
            self.assertEqual(topic('gx')['sources'],[keys[0]])
            self.assertEqual(db.total_changes,before)
            edit=dict(project='group',slug=page['slug'],revision=0,digest=page['digest'],text='人工修订',category='营业厅')
            encyclopedia.revise(db,edit)
            self.assertEqual(db.total_changes,before+1)
            with self.assertRaises(store.Conflict):
                encyclopedia.revise(db,edit)
            self.assertNotIn('人工修订',topic('gx')['content'])
            self.assertEqual(store.published(db,'wiki-test')[0]['version'],1)
            self.assertFalse(build_reviews.listing(db,{})['items'])
            store.publish(db,info,dict(graph,docs=keys[:-1]),'调整来源',[])
            updated=topic('group')
            self.assertTrue(updated['changed'])
            self.assertEqual(updated['content'],'人工修订')
            self.assertEqual(updated['category'],'营业厅')
            self.assertEqual(len(updated['history'][0]['sources']),50)

    @patch.object(vector_index,'search',return_value={})
    def test_comparison_bound_to_selected_version_and_partial_release(self, _):
        with store.connection(self.path, True) as db:
            graph=dict(docs=['a','b'],concepts=[],instances=[],schema=[],edges=[],
                       evidence={'a':[c['id'] for c in store.document(db,'a')['chunks']]})
            info=store.publish(db,dict(id='local',version=0),graph,'首发',[])
            b=store.document(db,'b')['chunks'][0]['id']
            graph['evidence']['b']=[b]
            store.publish(db,info,graph,'新增广东',[])
            q=dict(owner='local',version=1,question='广东新装依赖什么系统？')
            before=db.total_changes
            self.assertNotIn(b,store.dumps(retrieval.compare_published(db,q)))
            self.assertIn(b,store.dumps(retrieval.compare_published(db,dict(q,version=2))))
            self.assertEqual(db.total_changes,before)

    def test_method_cannot_reuse_facts_or_stale_version(self):
        with store.connection(self.path,True) as db:
            store.record(db,'agent','my',0,dict(version=2,method=dict(format='evidence',scope=True)))
            with self.assertRaises(store.Conflict):
                answer_methods.method(db,dict(agent='my',agentVersion=1))
            agent=answer_methods.method(db,dict(agent='my',agentVersion=2))
            for region in ('广西','浙江'):
                answer=dict(results=[dict(chunk='c',excerpt=region+'规则')])
                answer_methods.apply(answer,agent)
                self.assertEqual(answer['methodRun']['quotes'],[dict(source='c',quote=region+'规则')])
            self.assertNotIn('广西',store.dumps(answer))

    def test_metric_not_transferred_to_other_region_or_user_data(self):
        for question in ('广东家宽交付率是多少','广西专线交付率','广西按新需求20户算交付率'):
            answer=dict(results=[dict(chunk='c',excerpt='广西家庭宽带全需求与可装户交付率。100户有需求，60户可装，48户完工。')])
            answer_methods.metric(question,answer,[])
            self.assertNotIn('metric',answer)

    def test_overlapping_recut_cannot_split_public_and_held_evidence(self):
        from backend import evidence
        doc = dict(id='mock', segmentation={'overlap':12},
                   chunks=[dict(id='c1',text='条款一。条款二'),dict(id='c2',text='条款二。')])
        graph = dict(docs=[],instances=[])
        facts = [dict(a='甲',chunk='c1'),dict(a='乙',chunk='c2')]
        with store.connection(self.path) as db, self.assertRaises(store.Conflict):
            evidence.include(db,graph,[doc],facts,[0])

    def test_independent_conflicts_block_bulk_publication(self):
        keys = ['local'+str(i) for i in range(48)]
        with store.connection(self.path,True) as db:
            for code in keys:
                self.add(db,code,'广西细则〔'+code+'〕依据〔不存在〕，自2026年1月1日起，业务'+code+
                         '面向个人客户，起费时间为开通当日。',['gx'])
        review = build_reviews.material_preview(self.path,dict(name='独立冲突',docs=keys,mode='local'))
        self.assertEqual(len(review['policyWarnings']),48)
        with self.assertRaises(store.Conflict),store.connection(self.path,True) as db:
            build_reviews.decide(db,dict(action='publish',proposal=review['proposal'],revision=1,
                                         selected=list(range(48))))
        with store.connection(self.path) as db:
            self.assertNotIn(review['owner'],store.catalog(db)['graphs'])
            self.assertEqual(build_reviews.listing(db,{})['items'][0]['status'],'PENDING')
