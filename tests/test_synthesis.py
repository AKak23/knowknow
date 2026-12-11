import unittest
from backend import answer_sections, synthesis
from backend.retrieval import Source, terms


class SynthesisTest(unittest.TestCase):
    def test_paragraph_refs_are_verified_independently(self):
        source_map = {'S1':dict(chunk='a',text='甲单位有 **1,008** 个名额。',coverage=[('甲单位','正文')]),
                      'S2':dict(chunk='b',text='乙单位执行预约后核验。',coverage=[('乙单位','正文')])}
        sections=[dict(text='建议分别核定资源与预约。',subject='',refs=[dict(id='S1',quote='甲单位有 1,008 个名额。'),dict(id='S2',quote='执行预约后核验')]),
                  dict(text='甲单位核名额。',subject='甲单位',refs=[dict(id='S1',quote='1,008')]),
                  dict(text='乙单位核预约。',subject='乙单位',refs=[dict(id='S2',quote='执行预约后核验')])]
        got=answer_sections.validate(sections,source_map,['甲单位','乙单位'])
        self.assertIn('**1,008**',got[0]['refs'][0]['quote'])
        self.assertEqual(len(got[0]['refs']),2)
        with self.assertRaises(ValueError):
            answer_sections.validate(sections[:2],source_map,['甲单位','乙单位'])
        sections[-1]['refs']=[dict(id='S1',quote='1,008')]
        with self.assertRaises(ValueError):
            answer_sections.validate(sections,source_map,['甲单位','乙单位'])
        self.assertIsNone(answer_sections.locate_quote(source_map['S1']['text'],'1,018'))

    def test_sentence_handles_preserve_the_actual_table_row_and_numeric_scope(self):
        record=dict(text='| 批次 | 比例 |\n|---|---|\n| 甲 | 30% |', chunk='c',coverage=[],relations=[],path=[])
        lookup,groups=answer_sections.indexed_passages({'S1':record})
        handle=groups[0]['lines'][-1]['id']
        body=[dict(text='甲的比例为30%。',refs=[dict(id=handle)])]
        self.assertEqual(answer_sections.validate(body,lookup,[])[0]['refs'],[dict(source='c',quote='| 甲 | 30% |')])
        body[0]['refs']=[handle]
        self.assertEqual(answer_sections.validate(body,lookup,[])[0]['refs'][0]['source'],'c')
        self.assertEqual(answer_sections.numbers('三期，第三十天'),{'3','30'})
        body[0]['text']='甲的比例为35%。'
        with self.assertRaisesRegex(ValueError,'数字缺少'):
            answer_sections.validate(body,lookup,[])

    def test_numeric_repair_identifies_each_affected_paragraph(self):
        record = dict(text='本期预约可选时段。每日有12个名额。每周开放5天。', chunk='a',
                      coverage=[], relations=[], path=[])
        sources,_ = answer_sections.indexed_passages({'S1':record})
        paragraphs = [dict(text=text,refs=['S1.1']) for text in ('每天有12个名额。','每周开放5天。')]
        with self.assertRaises(ValueError) as error:
            answer_sections.validate(paragraphs,sources,[])
        for detail in ('第1段','12，请核对 S1.2','第2段','5，请核对 S1.3'):
            self.assertIn(detail,str(error.exception))

    def test_comparison_recovers_unranked_primary_documents(self):
        graph={'concepts':[dict(id='c',name='供应商')],'instances':[],'edges':[]}
        chunks={};sources={}
        for i,name in enumerate(('甲公司','乙公司')):
            key=str(i);target='plan'+key
            graph['instances'].extend([dict(id=key,name=name,concept='c'),
                                       dict(id=target,name='维修试点'+key,chunks=[key])])
            graph['edges'].append(dict(id='e'+key,source=key,target=target,label='提出服务方案',chunks=[key]))
            chunks[key]={'text':'案例报告按合同逐项核验服务区域、维修周期及资源要求。'*3}
            sources[key]=Source('file'+key)
        selected,paths,tags,subjects=synthesis.plan(graph,'各供应商有什么不同',chunks,sources,[],terms)
        self.assertEqual(set(selected),{'0','1'})
        self.assertEqual(subjects,['甲公司','乙公司'])
        self.assertIn(('乙公司','正文'),tags['1'])
        self.assertTrue(paths['0'])
