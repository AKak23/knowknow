import tempfile
import unittest
from pathlib import Path

from backend import ontology, store


class ModelEditorTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'model.sqlite3'
        store.init(self.path)
        self.steps = [
            dict(id='mk_check', layer='concepts', create=True, name='巡检单', type='data'),
            dict(id='mk_note', layer='instances', create=True, name='第一份巡检单', concept='mk_check'),
            dict(id='mk_link', layer='edges', create=True, source='i_install', target='mk_note', label='记录'),
            dict(id='mk_note', layer='instances', via='agent', key='负责人', value='陈工')
        ]

    def model(self, ops, **extra):
        with store.connection(self.path, True) as db:
            return ontology.edit(db, dict(operation='model', owner='o1', version=3, steps=ops, **extra))

    def test_replay_and_isolation(self):
        preview = self.model(self.steps, preview=True)
        graph = preview['graph']
        edge = graph['edges'][-1]
        self.assertEqual(edge['schema'], graph['schema'][-1]['id'])
        self.assertEqual(graph['instances'][-1]['editedProps'], ['负责人'])
        self.assertIn('Agent', preview['diff'][-1][-1])
        with store.connection(self.path) as db:
            self.assertNotIn('mk_note', store.dumps(store.published(db, 'o1')))
        self.assertEqual(self.model(self.steps)['version'], 4)
        with store.connection(self.path) as db:
            self.assertEqual(store.published(db,'o1')[1],graph)
        with self.assertRaises(store.Conflict):
            self.model(self.steps)

    def test_invalid_edits_do_not_publish_partial_changes(self):
        for invalid in [
            dict(id='mk_x',layer='instances',create=True,name='第一份巡检单',concept='mk_check'),
            dict(id='mk_x',layer='edges',create=True,label='记录',source='i_install',target='mk_note'),
            dict(id='mk_x',layer='edges',create=True,label='记录',source='mk_check',target='mk_note'),
            dict(id='mk_x',layer='instances',create=True,name='实例',concept='absent'),
            dict(id='mk_note',layer='instances',chunk='outside-source'),
            dict(id='mk_note',layer='instances',name='第一份巡检单'),
        ]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.model(self.steps+[invalid])
        with store.connection(self.path) as db:
            self.assertEqual(store.published(db,'o1')[0]['version'],3)

    def test_existing_and_new_relations_have_distinct_types(self):
        view=self.model(self.steps+[dict(layer='edges',id='e_h1',label='受理'),
                                    dict(layer='edges',id='mk_link',label='交付')], preview=True)
        graph=view['graph']
        schema={n['id']:n['label'] for n in graph['schema']}
        for e in graph['edges']:
            if e['id'] in ('e_h1','mk_link'):
                self.assertEqual(schema[e['schema']],e['label'])
        self.assertIn('受理',schema.values())
        self.assertIn('交付',schema.values())

    def test_trial_finds_unsupported_links_without_inventing_document_citations(self):
        result=self.model(self.steps,preview=True,question='家庭宽带装机有哪些巡检记录？')
        fields=[f for f in result['draft']['fields'] if f['value']=='第一份巡检单']
        self.assertEqual(len(fields),1)
        self.assertTrue(fields[0]['edited'])
        self.assertEqual(fields[0]['chunks'],[])
        self.assertNotIn('第一份巡检单',store.dumps(result['published']))
