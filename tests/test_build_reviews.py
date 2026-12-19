"""Transactions, recovery and negative evidence tests for T09, T11, T13 and T24."""
from array import array
from concurrent.futures import ThreadPoolExecutor
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend import (build_reviews, chat_updates, library_management, ontology,
                     model_changes, ontology_service, retrieval, review_store, store, vector_index, wiki_library)


class BuildReviewTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'db'
        store.init(self.path)
        with store.connection(self.path, True) as db:
            for chat in ('a', 'b'):
                store.record(db, 'chat', chat, 0, {})
            self.file(db, 'group', ['新装完工触发集团起费。'])
            self.file(db, 'province', ['广西融合激活触发套餐起费。', '待定复核依赖保密系统。'])
            self.file(db, 'mixed', ['广西融合激活触发套餐起费。待定复核依赖保密系统。'])
            graph = dict(concepts=[], instances=[], schema=[], edges=[], docs=['group'])
            ontology.add_facts(graph, ontology.candidates([store.document(db,'group')]))
            store.publish(db, dict(id='broadband', version=2, name='家庭宽带'), graph, '集团规范', [])
        self.request = dict(chat='a', owner='broadband', version=3, docs=['province'], mode='local')

    def file(self, db, key, passages):
        chunks = [dict(id=key+str(i), text=text, section='正文', page=1) for i,text in enumerate(passages)]
        doc = dict(id=key, chunks=chunks, name=key, projects=['p1'])
        db.execute('INSERT INTO docs VALUES(?,?,?)', (key, store.dumps(doc), ''.join(passages).encode()))

    def preview(self, **changes):
        return build_reviews.material_preview(self.path, dict(self.request, **changes))

    def decide(self, review, action, **options):
        with store.connection(self.path, True) as db:
            return build_reviews.decide(db, dict(proposal=review['proposal'], revision=review['revision'],
                                                action=action, **options))

    def answer(self, db, chat, question='广西融合激活触发什么？'):
        scopes = ['broadband']
        return retrieval.query(db, dict(scopes=scopes,question=question), chat_updates.snapshots(db,chat,scopes))

    def test_first_build_restart_no_catalog_or_query_before_decision(self):
        spec = dict(name='省级规则', template='blank', docs=['province'], requestId='initial')
        review = build_reviews.material_preview(self.path, spec)
        store.init(self.path)
        self.assertEqual(build_reviews.material_preview(self.path, spec), review)
        with self.assertRaises(store.Conflict):
            build_reviews.material_preview(self.path, dict(spec, docs=['group']))
        with store.connection(self.path) as db:
            self.assertNotIn(review['owner'], store.catalog(db)['graphs'])
            with self.assertRaises(ValueError):
                retrieval.query(db,dict(scopes=[review['owner']],question='起费'))
            self.assertNotIn('province0',store.dumps(wiki_library.pages(db,'p1')))
            trial = build_reviews.BuildReviews(db).trial(dict(proposal=review['proposal'],revision=1,
                                                            selected=[0],question='广西融合激活触发什么？'))
            self.assertIn('province0',store.dumps(trial))
            self.assertNotIn('province1',store.dumps(trial))
            self.assertEqual(db.total_changes,0)
        self.assertEqual(self.decide(review,'publish',selected=[0])['version'],1)
        with self.assertRaises(store.Conflict):
            self.decide(review,'publish',selected=[0])

    def test_existing_version_isolation_reader_and_history(self):
        review = self.preview()
        with self.assertRaises(store.Conflict):
            self.decide(review,'local',selected=[0],chat='b')
        trial = self.decide(review,'local',selected=[0],chat='a')
        store.init(self.path)
        with store.connection(self.path) as reader:
            self.assertIn('province0',store.dumps(self.answer(reader,'a')))
            self.assertNotIn('province0',store.dumps(self.answer(reader,'b')))
            old = self.answer(reader,'b','新装完工触发什么？')
            self.assertEqual(old['versions'],{'broadband':3})
            self.assertEqual(old['results'][0]['chunk'],'group0')
            with store.connection(self.path,True) as db:
                published = chat_updates.change(db, dict(chat='a',owner='broadband',version=3,
                                                        previous=trial['id'],mode='publish-draft'))
                self.assertEqual(published['version'],4)
            self.assertNotIn('province0',store.dumps(self.answer(reader,'b')))
        with store.connection(self.path) as db:
            new = self.answer(db,'b')
            self.assertEqual(new['versions'],{'broadband':4})
            self.assertIn('province0',store.dumps(new))
            self.assertNotIn('province1',store.dumps(self.answer(db,'b','待定复核依赖什么？')))
            self.assertEqual(store.published(db,'broadband',3)[1]['docs'],['group'])
            self.assertEqual(old['results'][0]['excerpt'],store.document(db,'group')['chunks'][0]['text'])
            self.assertEqual(review_store.get(db,review['proposal'])['status'],'PUBLISHED')

    def test_partial_release_filters_before_top_k_wiki_and_after_restart(self):
        review = self.preview()
        self.decide(review,'publish',selected=[0],deferRest=True)
        cfg = dict(vector_index.config(),dimension=2,top_k=1)
        with store.connection(self.path,True) as db:
            library_management.delete(db,'chat','a',1)
            vector_index.save(db,store.document(db,'province'),cfg,[array('f',[.8,.6]),array('f',[1,0])])
        store.init(self.path)
        with patch.object(vector_index,'config',return_value=cfg), \
             patch.object(vector_index,'question_vector',return_value=array('f',[1,0])), store.connection(self.path) as db:
            info, graph = store.published(db,'broadband')
            self.assertEqual(graph['evidence']['province'],['province0'])
            self.assertNotIn('保密系统',store.dumps(graph))
            answer = self.answer(db,'b','保密系统')
            self.assertNotIn('province1',store.dumps(answer))
            search = retrieval.project_search(db,dict(project='p1',question='保密系统'))
            self.assertEqual(search['channels']['dense'][0]['id'],'province0')
            self.assertNotIn('province1',store.dumps(search))
            wiki = store.dumps(wiki_library.pages(db,'p1'))
            self.assertIn('province0',wiki)
            self.assertNotIn('province1',wiki)
            pending, = review_store.items(db, 'broadband')[0]
            self.assertEqual(pending.status,'DEFERRED')
            deferred = build_reviews.BuildReviews(db).detail(pending.id)[1]
        with store.connection(self.path,True) as db:
            store.publish(db,info,graph,'独立修订',[])
        with self.assertRaises(store.Conflict):
            self.decide(deferred,'publish',selected=[0])
        refreshed = self.decide(deferred,'recheck')
        self.assertEqual(refreshed['base'],5)
        self.assertEqual(self.decide(refreshed,'publish',selected=[0])['version'],6)
        with store.connection(self.path) as db:
            self.assertIn('province1',store.dumps(self.answer(db,'b','待定复核依赖什么？')))
            self.assertFalse(review_store.items(db,'broadband')[0])
            self.assertEqual(store.published(db,'broadband',4)[1]['evidence']['province'],['province0'])

    def test_mixed_chunk_blocked_in_trial_and_publication(self):
        review = self.preview(docs=['mixed'])
        for mode in ['local','publish']:
            with self.assertRaisesRegex(store.Conflict,'同一原文片段'):
                self.decide(review,mode,selected=[0],chat='a')
        with store.connection(self.path) as db:
            self.assertEqual(store.published(db,'broadband')[0]['version'],3)
            self.assertFalse(chat_updates.active(db,'a','broadband'))
        self.decide(review,'defer')
        with self.assertRaises(store.Conflict):
            self.decide(review,'publish',selected=[0,1])

    def test_stale_scope_and_trial_cannot_publish(self):
        review = self.preview()
        with store.connection(self.path,True) as db:
            store.record(db,'membership','province',0,['p2'])
        with self.assertRaises(store.Conflict):
            self.decide(review,'publish',selected=[0])
        updated = self.decide(review,'recheck')
        trial = self.decide(updated,'local',selected=[0],chat='a')
        with store.connection(self.path,True) as db:
            store.record(db,'ontology-projects','broadband',0,['p2'])
            with self.assertRaises(store.Conflict):
                chat_updates.change(db,dict(chat='a',owner='broadband',version=3,previous=trial['id'],mode='publish-draft'))
            self.assertEqual(store.published(db,'broadband')[0]['version'],3)

    def test_stale_base_and_duplicate_no_new_version(self):
        one, two = self.preview(), self.preview()
        self.decide(one,'publish',selected=[0,1])
        with self.assertRaises(store.Conflict):
            self.decide(two,'publish',selected=[0,1])
        repeated = self.preview(version=4)
        self.assertEqual(repeated['status'],'NO_CHANGE')
        with self.assertRaises(store.Conflict):
            self.decide(repeated,'publish',selected=[0,1])
        with store.connection(self.path) as db:
            self.assertEqual(store.published(db,'broadband')[0]['version'],4)

    def test_fast_and_deep_retry_and_reconnect(self):
        for mode in ('FAST','DEEP'):
            with self.subTest(mode=mode):
                request = dict(name=mode, docs=['province'], requestId=mode, mode=mode)
                answers = [dict(jobId='server-job',status='QUEUED'), ontology_service.Unavailable('离线'),
                           dict(status='COMPLETED_WITH_FALLBACK',progress=100),
                           dict(objects=[dict(objectName='接入平台')], links=[])]
                with patch.object(ontology_service,'upstream',side_effect=answers) as upstream:
                    with store.connection(self.path,True) as db:
                        ontology_service.submit(db,request)
                    with self.assertRaises(ontology_service.Unavailable), store.connection(self.path,True) as db:
                        ontology_service.poll(db,mode)
                    store.init(self.path)
                    with store.connection(self.path,True) as db:
                        self.assertEqual(ontology_service.submit(db,request)['status'],'QUEUED')
                        with self.assertRaises(store.Conflict):
                            ontology_service.submit(db,dict(request,docs=['group']))
                        pending=ontology_service.poll(db,mode)
                        self.assertEqual(ontology_service.poll(db,mode),pending)
                        self.assertEqual(pending['status'],'PENDING_REVIEW')
                        self.assertFalse(any(o['name']==mode for o in store.catalog(db)['ontologies']))
                        info=build_reviews.decide(db,dict(action='publish',proposal=pending['proposal'],revision=1))
                        self.assertEqual(ontology_service.poll(db,mode)['ontology'],info)
                        self.assertEqual(info['version'],1)
                    self.assertEqual(upstream.call_count,4)

    def test_relation_cannot_restore_an_excluded_new_instance(self):
        with store.connection(self.path,True) as db:
            self.file(db,'linked',['建立新的计费账户。','开通依赖计费账户。'])
        facts=[dict(a='计费账户',chunk='linked0'),dict(a='开通',label='依赖',b='计费账户',chunk='linked1')]
        with patch.object(model_changes,'extract',return_value=(facts,'model')):
            review=self.preview(docs=['linked'],mode='model')
        with self.assertRaisesRegex(store.Conflict,'依赖未通过'):
            self.decide(review,'publish',selected=[1])

    def test_review_provider_pagination_and_decision_revision(self):
        one,two=self.preview(),self.preview()
        with store.connection(self.path,True) as db:
            provider=build_reviews.BuildReviews(db)
            (last,),cursor=provider.list_items(limit=1)
            (previous,),end=provider.list_items(limit=1,cursor=cursor)
            self.assertEqual([last.id,previous.id],[two['proposal'],one['proposal']])
            self.assertIsNone(end)
            deferred=provider.decide(last.id,revision=1,action='defer',details={'reason':'待业务核实'})
            self.assertEqual((deferred.status,deferred.revision),('DEFERRED',2))
            self.assertEqual(provider.detail(last.id)[0],deferred)

    def test_identical_reupload_keeps_originals_without_empty_version(self):
        self.decide(self.preview(),'publish',selected=[0,1])
        with store.connection(self.path,True) as db:
            self.file(db,'copy',['广西融合激活触发套餐起费。','待定复核依赖保密系统。'])
            db.execute("UPDATE docs SET data=json_set(data,'$.name','province') WHERE id='copy'")
        copy=self.preview(version=4,docs=['copy'])
        self.assertEqual(copy['status'],'NO_CHANGE')
        with store.connection(self.path) as db:
            self.assertTrue(store.document(db,'copy'))
            self.assertEqual(store.published(db,'broadband')[0]['version'],4)
            self.assertFalse(review_store.items(db,'broadband')[0])

    def test_concurrent_confirmation_and_failed_transaction(self):
        preview = self.preview()
        with patch.object(review_store, 'transition', side_effect=RuntimeError('interrupted')):
            with self.assertRaises(RuntimeError):
                self.decide(preview, 'publish', selected=[0], deferRest=True)
        with store.connection(self.path) as db:
            self.assertEqual(len(review_store.items(db,'broadband')[0]),1)
            self.assertEqual(store.published(db,'broadband')[0]['version'],3)
        def submit(_):
            try:
                return self.decide(preview,'publish',selected=[0,1])['version']
            except store.Conflict:
                return 'conflict'
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(submit,range(2)),[4,'conflict'])
        with store.connection(self.path) as db:
            self.assertEqual(store.published(db,'broadband')[0]['version'],4)
            self.assertFalse(review_store.items(db,'broadband')[0])

    def test_lost_or_replaced_source_is_never_published(self):
        pending=self.preview()
        with store.connection(self.path,True) as db:
            db.execute("UPDATE docs SET data=json_set(data,'$.chunks[0].text','已重切') WHERE id='province'")
        for action in ['publish','recheck']:
            with self.assertRaises(store.Conflict):
                self.decide(pending,action,selected=[0,1])
        with store.connection(self.path,True) as db:
            db.execute("DELETE FROM docs WHERE id='province'")
        with self.assertRaisesRegex(store.Conflict,'已删除'):
            self.decide(pending,'publish',selected=[0,1])
        with store.connection(self.path) as db:
            self.assertEqual(store.published(db,'broadband')[0]['version'],3)
