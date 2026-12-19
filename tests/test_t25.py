"""T25 scorer tests do not need a model, local port, or workbench database."""
from hashlib import sha256
import json
import unittest

from scripts import evaluate_t25 as t25


class Comparison(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(t25.FIXTURE.read_bytes())
        self.corpus = {k:v for batch in self.data['batches'] for k,v in batch.items()}
        self.question = self.data['cases'][0]['q']

    def read(self, keys):
        return t25.read_passages(self.question, [dict(source=k, quote=self.corpus[k]) for k in keys])

    def test_reader_cannot_look_up_a_missing_parent_or_newer_rule(self):
        self.assertEqual(self.read(['X2'])['status'], 'conflict')
        self.assertEqual(self.read(['X1','G1'])['choices'][0]['code'], 'X1')
        self.assertEqual(self.read(['X1','G1','X2'])['choices'][0]['code'], 'X2')
        self.assertIsNone(self.read(['N1']))

    def test_first_does_not_imply_complete_and_no_credit_for_missing_quotes(self):
        case = self.data['cases'][0]
        outputs = {key:['X2'] for key in t25.METHODS}
        reads = {key:self.read(ids) for key,ids in outputs.items()}
        result = dict(policyDecision=self.read(['G1','X2']),
                      sections=[dict(refs=[dict(source='X2',quote='虚假原文'),dict(source='G1',quote='集团')])])
        scores = t25.score(case, 'v4', outputs, reads, result,
                           {k:(k,v) for k,v in self.corpus.items()}, self.data['values'])
        summary = t25.metrics([scores])
        self.assertFalse(scores['decision']['literal'])
        self.assertEqual(summary['failures'], ['v4/change'])
        for metrics in summary['methods'].values():
            self.assertEqual((metrics['first'], metrics['complete'], metrics['controlled']), (1,0,0))

    def test_report_matches_fixed_cases_and_cannot_see_future_docs(self):
        report = json.loads((t25.store.ROOT / 'docs/t25-results.json').read_text())
        self.assertEqual(report['fixture'], sha256(t25.FIXTURE.read_bytes()).hexdigest())
        self.assertEqual(report['metrics'], t25.metrics(report['results']))
        visible = set()
        expected = set()
        for n, batch in enumerate(self.data['batches'], 1):
            visible.update(batch)
            version = 'v' + str(n)
            expected.update((version,c['id']) for c in self.data['cases'] if version in c)
            for row in report['results']:
                if row['version'] != version:
                    continue
                self.assertEqual(set(row['rankings']), set(t25.METHODS))
                for ranked in row['rankings'].values():
                    self.assertTrue(set(ranked) <= visible)
                    self.assertLessEqual(len(ranked), t25.K)
        self.assertCountEqual([(r['version'], r['id']) for r in report['results']], expected)
