import unittest
from backend import answer_sections, ontology
from scripts.probe_delivery_v1 import claim_check


class ClaimSupport(unittest.TestCase):
    def test_wire_response(self):
        good, opposite, invented = claim_check()
        self.assertEqual(good['status'], 'model')
        for row in (opposite, invented):
            self.assertFalse(row['accepted'])
            self.assertEqual(row['status'], 'no-verified-claims')

    def test_polarity_direction_and_endpoints(self):
        source = '春山工单依赖千岛平台。云舟工单依赖云海平台。'
        for text in ['春山工单不依赖千岛平台。','千岛平台依赖春山工单。','云舟工单依赖千岛平台。',
                     '春山工单依赖云海平台。','春山工单无需依赖千岛平台。','春山工单调用千岛平台。']:
            with self.subTest(text=text):
                self.assertTrue(answer_sections.unsupported_relation(text, [(source,source)]))
        for text in ['春山工单依赖于千岛平台。','春山工单依赖千岛平台。','云舟工单依赖云海平台。']:
            self.assertFalse(answer_sections.unsupported_relation(text, [(source,source)]))
        negative = '春山工单并不依赖千岛平台。'
        self.assertFalse(answer_sections.unsupported_relation(negative, [(negative,negative)]))
        self.assertTrue(answer_sections.unsupported_relation('春山工单依赖千岛平台。', [('依赖千岛平台',negative)]))
        self.assertTrue(answer_sections.unsupported_relation('该系统支持退款。', [('该系统不支持退款。','该系统不支持退款。')]))

    def test_omission_and_negative_source_do_not_create_positive_edge(self):
        negative = '春山工单不依赖千岛平台。'
        self.assertFalse(list(ontology.facts(negative)))
        self.assertEqual(list(ontology.facts('春山工单依赖千岛平台。')), [('春山工单','依赖','千岛平台')])
        self.assertTrue(answer_sections.unsupported_relation('春山工单依赖千岛平台。', [('千岛平台',negative)]))

    def test_comprehensive_sections_cannot_reverse_quotes(self):
        original = '春山工单依赖千岛平台。'
        data = {'S1':dict(chunk='a',text=original,span=original)}
        with self.assertRaisesRegex(ValueError, '关系方向'):
            answer_sections.validate([dict(text='春山工单不依赖千岛平台。',refs=['S1'])],data,[])
        answer_sections.validate([dict(text=original,refs=['S1'])],data,[])
