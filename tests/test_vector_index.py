from array import array
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend import retrieval, store, vector_index


class VectorIndexTest(unittest.TestCase):
    def test_scope_provenance_space_changes_and_atomic_reindex(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/'test.sqlite3'
            store.init(path)
            cfg = dict(vector_index.config(), dimension=2)
            key = '唯一样本'
            doc = dict(id='test', chunks=[dict(id='hit',text='档案移交北廊',section='第一章')])
            other = dict(id='other', chunks=[dict(id='outside',text='另一项目',section='')])
            with store.connection(path, True) as db:
                for d in [doc,other]:
                    db.execute('INSERT INTO docs VALUES(?,?,NULL)', (d['id'],store.dumps(d)))
                    vector_index.save(db,d,cfg,[array('f',[1,0])])
                graph = dict(docs=['test'],concepts=[],instances=[],edges=[],schema=[])
                store.publish(db,dict(id='scope',version=0),graph,'测试',[])
            with patch.object(vector_index,'question_vector',return_value=array('f',[1,0])), store.connection(path) as db:
                hits = vector_index.search(db,['test'],key,cfg)
                self.assertEqual(hits,{'hit':1.0})
                rows,_ = retrieval.search_one(db,'scope',key,hits)
                self.assertEqual(rows[0]['retrieval']['ranks'],{'dense':1})
                self.assertEqual(rows[0]['chunk'],'hit')
                node = dict(id='x',name='档案',type='data')
                target = dict(id='y',name='北廊',type='data')
                edge = dict(id='xy',source='x',target='y',label='移交',chunks=['hit'])
                with patch.object(retrieval, 'published', return_value=({}, dict(graph, instances=[node,target],edges=[edge]))):
                    combined,_ = retrieval.search_one(db,'scope','档案移交北廊',hits)
                self.assertEqual(combined[0]['retrieval']['ranks'],{'text':1,'graph':1,'dense':1})
                self.assertAlmostEqual(combined[0]['retrieval']['rrf'],3/61,places=6)
                self.assertEqual(vector_index.search(db,['test'],key,dict(cfg,revision='new')), {})
            with self.assertRaises(vector_index.VectorError), store.connection(path,True) as db:
                vector_index.save(db,doc,cfg,[])
            with store.connection(path) as db:
                self.assertEqual(vector_index.status(db,cfg)[0]['test'],1)
