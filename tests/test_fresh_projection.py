import unittest

from backend.graph_layers import organize
from backend.native_projection import ground_tank_readings
from backend.retrieval import mentions


class FreshProjectionTest(unittest.TestCase):
    def test_prefixed_label_matches_complete_identifier(self):
        node = {'name': '营养液罐TANK-02'}
        self.assertTrue(mentions(node, '营养液罐 tank-02 使用什么配方？'))
        for other in ('营养液罐TANK-020','TANK-02-A','XX-TANK-02'):
            self.assertFalse(mentions(node,other))

    def test_phase_readings_use_separate_source_sentences(self):
        doc = {'chunks': [
            {'id':'a', 'text':'TANK-01 当前液位为 68%，EC 值为 3.2 mS/cm。'},
            {'id':'b', 'text':'营养液罐 TANK-01 的 EC 值于 11:20 回落到 2.7 mS/cm。'}]}
        tank = {'name':'营养液罐TANK-01','concept':'tank','chunks':['a','b'],
                'props':{'EC值(当前)':3.2,'EC值(11:20)':2.7},
                'propChunks':{'EC值(当前)':['a','b'],'EC值(11:20)':['a','b']}}
        ground_tank_readings({'instances':[tank],'concepts':[{'id':'tank','attrs':[]}]},[doc])
        self.assertEqual(tank['propChunks'],{'一期记录 EC值':['a'],'二期记录 EC值':['b']})

    def test_merge_batch_and_orient_supply_with_matching_schema(self):
        types = [('crop','种植批次'),('tank','营养液罐'),('machine','水肥一体机')]
        g={'concepts':[dict(id=i,name=n,type='data',attrs=[],chunks=['a'],**{'def':n}) for i,n in types],
           'instances':[], 'schema':[dict(id='s',source='machine',target='tank',label='供液',chunks=['a'])],
           'edges':[dict(id='e',source='m',target='t',label='供液',schema='s',chunks=['a'])]}
        for i, name, kind, props, src in [('c1','番茄批次T2026-01','crop',{'种植批次类别':'番茄作物'},'a'),
            ('c2','番茄批次T2026-01','crop',{'种植批次类别':'番茄批次'},'b'),
            ('m','FERT-02','machine',{},'a'),('t','TANK-02','tank',{},'a')]:
            g['instances'].append(dict(id=i,name=name,concept=kind,type='data',props=props,
                                       propChunks={k:[src] for k in props},chunks=[src]))
        organize(g,'farm',[])
        self.assertEqual(len(g['instances']),3)
        self.assertEqual(g['instances'][0]['propChunks']['种植批次类别'],['a','b'])
        self.assertEqual((g['edges'][0]['source'],g['edges'][0]['target']),('t','m'))
        self.assertEqual((g['schema'][0]['source'],g['schema'][0]['target']),('tank','machine'))
