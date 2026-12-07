from pathlib import Path
import tempfile
import unittest

from backend import store, wiki_library, retrieval


class WikiProjectTest(unittest.TestCase):
    def test_source_edges_wikilinks_and_membership_boundaries(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/'db'
            store.init(path)
            with store.connection(path,True) as db:
                store.record(db,'project','atlas',0,dict(id='atlas',name='图册'))
                for key, name in [('a','甲册'),('b','乙册')]:
                    doc = dict(id=key,name=name,projects=['atlas'],chunks=[dict(id=key,text=name,section='正文')])
                    db.execute('INSERT INTO docs VALUES(?,?,?)',(key,store.dumps(doc),b'test'))
                store.record(db,'membership','b',0,[])
                g=dict(docs=['a','b'],concepts=[dict(id='t',name='藏品',chunks=['a','b'])],
                       instances=[dict(id='n',name='玉杯',concept='t',chunks=['a'])],edges=[],schema=[])
                store.publish(db,dict(id='o',version=0),g,'来源',[])
                store.record(db,'wiki','note',0,dict(project='atlas',title='说明',text='[[玉杯|实物]]与[[乙册]]'))
                result=wiki_library.pages(db,'atlas')
                pages={p['slug']:p for p in result['pages']}
                self.assertEqual(set(pages),{'note','doc/a','o/t','o/n'})
                self.assertEqual(pages['note']['link_map'],{'玉杯|实物':'o/n'})
                self.assertEqual(pages['o/t']['chunks'],['a'])
                edges={(e['source'],e['target'],e['kind']) for e in result['edges']}
                self.assertIn(('doc/a','o/n','source'),edges)
                self.assertIn(('o/n','o/t','link'),edges)
                self.assertIn(('note','o/n','link'),edges)
                debug=retrieval.project_search(db,dict(project='atlas',question='乙册'))
                self.assertEqual(debug['fused'],[])
