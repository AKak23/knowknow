import io
import json
import tempfile
import unittest
from backend import build_reviews
import zipfile
from pathlib import Path
from unittest.mock import patch

from backend import documents, ontology, ontology_service, retrieval, store


class WorkbenchTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / 'database.sqlite3'
        store.init(self.db)

    def upload(self, db, text):
        raw = text.encode()
        d = documents.parse('验收.txt', raw)
        db.execute('INSERT INTO docs VALUES(?,?,?)', (d['id'],store.dumps(d),raw))
        return d

    def test_native_question_can_find_property_outside_document_name_anchor(self):
        graph = dict(docs=['doc'], edges=[], concepts=[dict(id='type', name='保留顶级域名')],
                     instances=[dict(id='r', name='RFC 2606', type='data'),
                                dict(id='t', name='.example', type='data', concept='type',
                                     props={'用途': 'documentation'}, propChunks={'用途': ['second']})])
        doc = dict(chunks=[dict(id='first', text='RFC 2606 Introduction'),
                           dict(id='second', text='Use .example for documentation.')])
        with patch.object(retrieval, 'published', return_value=({'engine': 'evidence_first'}, graph)), \
             patch.object(store, 'document', return_value=doc):
            hits, _ = retrieval.search_one(None, 'o', 'RFC 2606 推荐哪个顶级域名？')
        self.assertIn('second', [hit['chunk'] for hit in hits])

    def test_queries_use_direction_and_scope(self):
        with store.connection(self.db) as db:
            for q, expected in [('装维调度系统支撑哪些环节？','工单派发'),('开通激活前要满足什么条件？','光功率达标'),('资源核查失败会影响哪些环节？','竣工回单')]:
                answer = retrieval.query(db,{'question':q,'scopes':['o1']})
                self.assertIn(expected,answer['summary'])
                self.assertTrue(answer['results'])
            self.assertFalse(retrieval.search_one(db,'o2','星河验收依赖哪个系统？')[0])
            both = retrieval.query(db,{'question':'这些本体的办理环节和支撑系统有哪些异同？','scopes':['o1','o2']})
            self.assertEqual(set(r['owner'] for r in both['results']),{'o1','o2'})

    def test_publish_query_edit_unlink_and_restore(self):
        with store.connection(self.db,True) as db:
            d=self.upload(db,'星河验收依赖蓝杉平台。\n蓝杉平台调用授时服务。')
            body={'name':'航测本体','template':'blank','docs':[d['id']]}
            # Independent evidence units allow a partial decision.
            d['chunks'][0]['text']='星河验收依赖蓝杉平台。'
            d['chunks']=d['chunks'][:1]+[dict(id='separate', text='蓝杉平台调用授时服务。')]
            db.execute('UPDATE docs SET data=? WHERE id=?',(store.dumps(d),d['id']))
        review=build_reviews.material_preview(self.db,body)
        with store.connection(self.db,True) as db:
            rows=review['facts']
            self.assertEqual(len(rows),2)
            first=build_reviews.decide(db,dict(proposal=review['proposal'],revision=1,action='publish',selected=[0]))
            owner=first['id']
            self.assertEqual((first['instances'],first['relations']),(2,1))
            hit=retrieval.search_one(db,owner,'星河验收依赖什么？')[0][0]
            self.assertEqual(hit['labels'],['星河验收','蓝杉平台'])
            self.assertEqual(hit['chunk'],d['chunks'][0]['id'])
            ontology.edit(db,dict(owner=owner,version=1,operation='property',old='星河验收',key='时限',value='20分钟'))
            ans=retrieval.query(db,{'question':'星河验收的时限是什么？','scopes':[owner]})
            self.assertEqual(ans['fields'][0]['value'],'20分钟')
            with self.assertRaises(store.Conflict):
                ontology.edit(db,dict(owner=owner,version=1,operation='rename',old='星河验收',name='新验收'))
            ontology.edit(db,dict(owner=owner,version=2,operation='unlink',doc=d['id']))
            self.assertFalse(retrieval.search_one(db,owner,'蓝杉平台')[0])
            ontology.edit(db,dict(owner=owner,version=3,operation='rollback',target=1))
        store.init(self.db)
        with store.connection(self.db) as db:
            info,g=store.published(db,owner)
            self.assertEqual(info['version'],4)
            self.assertEqual(g['docs'],[d['id']])
            self.assertTrue(retrieval.search_one(db,owner,'蓝杉平台')[0])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM versions WHERE owner=?',(owner,)).fetchone()[0],4)

    def test_file_readers(self):
        def archive(parts):
            out=io.BytesIO()
            with zipfile.ZipFile(out,'w') as z:
                for path,value in parts.items():
                    z.writestr(path,value)
            return out.getvalue()
        docx=archive({'word/document.xml':'<document><body><p><r><t>端口状态</t></r></p></body></document>'})
        xlsx=archive({'xl/sharedStrings.xml':'<sst><si><t>端口状态</t></si></sst>','xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>'})
        pptx=archive({'ppt/slides/slide1.xml':'<slide><p><r><t>端口状态</t></r></p></slide>'})
        for suffix,raw in [('docx',docx),('xlsx',xlsx),('pptx',pptx),('txt','端口状态'.encode('gb18030'))]:
            self.assertIn('端口状态',documents.parse('网络.'+suffix,raw)['chunks'][0]['text'])
        with self.assertRaises(ValueError):
            documents.parse('空白.txt',b' ')
        triple=documents.parse('输入.json',json.dumps([['甲','依赖','乙']],ensure_ascii=False).encode())
        self.assertEqual(ontology.candidates([triple])[0]['b'],'乙')

    def test_service_build_contract(self):
        with store.connection(self.db,True) as db:
            d=self.upload(db,'新工单依赖工单平台。')
            req=dict(name='上游构建',docs=[d['id']],requestId='test-1',mode='DEEP')
            answers=[{'jobId':'job-1','status':'QUEUED'},
                     {'status':'COMPLETED_WITH_WARNINGS','progress':100,'stage':'completed'},
                     {'objects':[{'objectName':'派单策略','attributes':[{'attributeName':'策略编号'}]},{'objectName':'服务区域'}],
                      'links':[{'sourceName':'派单策略','targetName':'服务区域','linkInfo':'适用于'}]}]
            with patch.object(ontology_service,'upstream',side_effect=answers) as upstream:
                ontology_service.submit(db,req)
                ontology_service.submit(db,req)
                status=ontology_service.poll(db,'test-1')
                ontology_service.poll(db,'test-1')
                self.assertEqual(upstream.call_count,3)
                self.assertIn(b'material-1.txt',upstream.call_args_list[0].args[1])
            self.assertEqual(status['objects'],['派单策略','服务区域'])
            self.assertEqual(status['status'],'PENDING_REVIEW')
            info=build_reviews.decide(db, dict(proposal=status['proposal'],revision=1,action='publish'))
            g=store.published(db,info['id'])[1]
            self.assertTrue(any(c['attrs']==['策略编号'] for c in g['concepts']))
            self.assertTrue(any(e['label']=='适用于' for e in g['schema']))

    def test_record_conflict_preserves_first_write(self):
        with store.connection(self.db,True) as db:
            store.record(db,'chat','c1',0,{'title':'第一次'})
            with self.assertRaises(store.Conflict):
                store.record(db,'chat','c1',0,{'title':'覆盖'})
            self.assertEqual(json.loads(db.execute("SELECT data FROM records WHERE id='c1'").fetchone()[0])['title'],'第一次')


if __name__=='__main__':
    unittest.main()
