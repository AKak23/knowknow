import tempfile
import unittest
from backend import build_reviews
from pathlib import Path
from unittest.mock import patch

from backend import documents, model_changes, ontology, store


class ModelChangesTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'db'
        store.init(self.path)
        raw='风铃站配备紫杉柜。'.encode()
        self.doc=documents.parse('场站.txt',raw)
        self.chunk=self.doc['chunks'][0]['id']
        with store.connection(self.path,True) as db:
            db.execute('INSERT INTO docs VALUES(?,?,?)',(self.doc['id'],store.dumps(self.doc),raw))
            info,_=store.published(db,'o1')
        self.body=dict(owner='o1',version=info['version'],docs=[self.doc['id']])
        self.fact=dict(a='风铃站',aType='站点',b='紫杉柜',bType='柜体',label='配备',chunk=self.chunk,quote=raw.decode())

    def test_publish_applies_reviewed_relation_and_binding(self):
        with patch.object(model_changes,'response',return_value={'facts':[self.fact]}) as call:
            review=build_reviews.material_preview(self.path,self.body)
            commit=dict(self.body,proposal=review['proposal'],revision=1,action='publish',selected=[0])
            with store.connection(self.path,True) as db:
                with self.assertRaises(store.Conflict):
                    build_reviews.decide(db,dict(commit,owner='o2'))
                info=build_reviews.decide(db,commit)
                _,g=store.published(db,info['id'])
                edge=next(e for e in g['edges'] if e['label']=='配备')
                self.assertEqual(edge['chunks'],[self.chunk])
                nodes={n['id']:n for n in g['instances']}
                schema=next(e for e in g['schema'] if e['id']==edge['schema'])
                for side in ['source','target']:
                    self.assertEqual(nodes[edge[side]]['concept'],schema[side])
            self.assertEqual(call.call_count,1)

    def test_no_facts_or_bad_evidence_do_not_trigger_local_rule_fallback(self):
        with patch.object(model_changes,'response',return_value={'facts':[]}):
            review=build_reviews.material_preview(self.path,self.body)
            self.assertEqual((review['source'],review['facts']),('model',[]))
        with patch.object(model_changes,'response',return_value={'facts':[dict(self.fact,quote='其他原文')]}):
            with self.assertRaisesRegex(ValueError,'引文'):
                build_reviews.material_preview(self.path,self.body)

    def test_unavailable_gateway_is_explicit_for_both_previews(self):
        with patch.object(model_changes,'response',side_effect=model_changes.GatewayUnavailable):
            self.assertEqual(build_reviews.material_preview(self.path,self.body)['source'],'gateway-failed')
            self.assertEqual(model_changes.edit_intent(dict(operation='rename',text='把甲改名为乙'))['source'],'gateway-failed')
