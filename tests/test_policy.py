"""Business scope tests. Only temporary graphs and synthetic source text."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from backend import (build_reviews, chat_context, chat_updates, documents, model_qa,
                     ontology, policy_rules, retrieval, store, vector_index)


GROUP = '集团通则〔G1〕自2024年1月1日起，家庭宽带（简称家宽）面向个人客户，起费时间为完工当日，允许广西、广东细化。'
LOCAL = '广西细则〔GX1〕依据〔G1〕，自2025年1月1日起，家庭宽带面向个人客户，起费时间为激活当日。'
REVISION = '广西细则〔GX2〕依据〔G1〕，自2026年6月1日起，家庭宽带面向个人客户，起费时间为激活次日，替代〔GX1〕。'
QUESTION = '2026年6月1日广西个人家宽什么时候开始计费？'


NOTICE = ('关于个人家宽起费的补充通知\n根据集团通则〔G1〕的授权，广西分公司对个人客户家庭宽带业务作如下调整。'
          '自2026年6月1日起，用户激活后的次日开始计费。')


class Policies(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'db'
        store.init(self.path)
        with store.connection(self.path, True) as db:
            for key in ('a', 'b'):
                store.record(db, 'chat', key, 0, {})

    def stage(self, *texts, **options):
        keys = []
        with store.connection(self.path, True) as db:
            for text in texts:
                raw = text.encode()
                doc = documents.parse('省份不可从文件名推断.txt', raw)
                keys.append(doc['id'])
                db.execute('INSERT INTO docs VALUES(?,?,?)', (doc['id'], store.dumps(doc), raw))
        return build_reviews.material_preview(self.path, dict(docs=keys, mode='local', name='规则', **options))

    def decide(self, review, action='publish', **options):
        with store.connection(self.path, True) as db:
            req = dict(action=action, proposal=review['proposal'], revision=review['revision'],
                       selected=list(range(len(review['facts']))))
            return build_reviews.decide(db, dict(req, **options))

    def publish(self, *texts):
        return self.decide(self.stage(*texts))['id']

    def ask(self, owner, question=QUESTION, chat='a'):
        with store.connection(self.path) as db:
            req = dict(scopes=[owner] if isinstance(owner, str) else owner, question=question, chat=chat)
            trial = chat_updates.snapshots(db, chat, req['scopes'])
            q, history = chat_context.prepare(db, req, trial)
            answer = retrieval.query(db, dict(req, question=q), trial)
            self.assertEqual(db.total_changes, 0)
        with patch('backend.model_qa.settings', side_effect=AssertionError('no model')):
            self.assertEqual(model_qa.synthesize(question, answer, history=history), 'reviewed-policy')
        return answer

    def codes(self, answer):
        return [x['code'] for x in answer['policyDecision']['choices']]

    def test_local_notice_preserves_literal_and_boundaries(self):
        review = self.stage(GROUP, NOTICE)
        self.assertEqual([i['extracted'] for i in review['policyCoverage']], [1,1])
        owner = self.decide(review)['id']
        self.assertEqual(self.codes(self.ask(owner, QUESTION.replace('6月1日','5月31日'))), ['G1'])
        self.assertEqual(self.codes(self.ask(owner, QUESTION.replace('广西','广东'))), ['G1'])
        result = self.ask(owner)
        self.assertEqual(result['policyDecision']['choices'][0]['value'], '激活次日')
        self.assertIn('未编号', result['sections'][0]['text'])
        self.assertEqual({r['quote'] for r in result['sections'][0]['refs']}, {GROUP,NOTICE.splitlines()[1]})

    def test_title_does_not_duplicate_a_numbered_notice(self):
        review = self.stage(GROUP, '关于家宽起费的补充通知\n'+LOCAL)
        self.assertEqual(review['policyWarnings'], [])
        self.assertEqual([r['extracted'] for r in review['policyCoverage']], [1,1])

    def test_unresolved_notice_cannot_pass_silently(self):
        for value in [NOTICE.replace('6月1日','6月31日'), NOTICE.replace('G1','G2'),
                      NOTICE.replace('广西','江苏'), NOTICE.replace('开始计费','暂不开始计费'),
                      NOTICE.replace('个人客户','企业客户'), NOTICE+'特殊客户除外。']:
            with self.subTest(value=value):
                review = self.stage(GROUP, value)
                self.assertTrue(review['policyWarnings'])
                with self.assertRaises(store.Conflict):
                    self.decide(review)

    def test_unreviewed_notice_in_legacy_version_blocks_conclusive_group_fallback(self):
        owner = self.publish(GROUP, NOTICE)
        with store.connection(self.path) as db, patch.object(vector_index,'search',return_value={}):
            info, graph = store.published(db,owner)
            graph['policies'] = [r for r in graph['policies'] if not r['region']]
            answer = retrieval.query(db, dict(scopes=[owner], question=QUESTION), {owner:(info,graph)})
            self.assertEqual(answer['policyDecision']['status'], 'clarify')
            self.assertEqual(self.codes(answer), [])
            self.assertIn('尚未核实',answer['sections'][0]['text'])
            self.assertEqual(len(answer['sections'][0]['refs']),2)
            explicit = retrieval.query(db, dict(scopes=[owner],question='按集团通则，2026年6月2日个人家宽何时起费？'), {owner:(info,graph)})
            self.assertEqual(self.codes(explicit),['G1'])

    def test_dates_aliases_explicit_group_and_same_chunk_quotes(self):
        owner = self.publish(GROUP + LOCAL + REVISION)
        with store.connection(self.path) as db:
            graph = store.published(db, owner)[1]
            self.assertEqual(len(graph['policies']), 3)
        for day, code in [('2024-12-31','G1'), ('2025年1月1日','GX1'), ('2026-05-31','GX1'),
                          ('2026年6月1日','GX2'), ('2027年','GX2')]:
            self.assertEqual(self.codes(self.ask(owner, day + '广西家宽起费？')), [code])
        answer = self.ask(owner)
        self.assertEqual([r['quote'] for r in answer['sections'][0]['refs']], [REVISION, GROUP])
        self.assertEqual([r['excerpt'] for r in answer['results']], [REVISION, GROUP])
        self.assertEqual(self.codes(self.ask(owner,'2026年按集团通则家宽起费时间？')), ['G1'])
        self.assertEqual(self.codes(self.ask(owner,'2026年云南家宽起费时间？')), ['G1'])
        for dates in ('2026年', '2026-02-29', '去年', '2025年到2026年'):
            decision = self.ask(owner, dates + '广西家宽起费？')['policyDecision']
            self.assertEqual((decision['status'], decision['choices']), ('clarify', []))

    def test_expiry_never_reactivates_replaced_clause(self):
        owner = self.publish(GROUP, LOCAL, REVISION.replace('日起，','日起至2026年8月31日止，'))
        self.assertEqual(self.codes(self.ask(owner, '2026-08-31广西家宽起费？')), ['GX2'])
        self.assertEqual(self.codes(self.ask(owner, '2026-09-01广西家宽起费？')), ['G1'])
        self.assertEqual(self.ask(owner, '2023年家宽起费？')['policyDecision']['status'], 'unsupported')

    def test_no_authority_wrong_object_or_wider_dates_block_and_preserve_review(self):
        for group, child in [
            (GROUP.replace('允许广西、广东细化', x), LOCAL)
            for x in ('不允许各省细化', '允许广东细化', '不得细化', '允许各省细化但广西除外')
        ] + [(GROUP, LOCAL.replace('个人客户', '企业客户')),
             (GROUP, LOCAL.replace('家庭宽带', '政企专线')),
             (GROUP, LOCAL.replace('起费时间', '装机时限')),
             (GROUP, LOCAL.replace('2025年', '2023年')),
             (GROUP, LOCAL.replace('依据〔G1〕，', '')),
             (GROUP.replace('日起，', '日起至2025年10月1日止，'), LOCAL)]:
            with self.subTest(group=group, child=child):
                review = self.stage(group, child)
                self.assertTrue(review['policyWarnings'])
                with self.assertRaises(store.Conflict):
                    self.decide(review)
                with store.connection(self.path) as db:
                    self.assertEqual(build_reviews.BuildReviews(db).detail(review['proposal'])[1]['status'], 'PENDING')

    def test_overlaps_conflicts_duplicate_ids_and_replacements(self):
        for bad in [LOCAL, REVISION.replace('，替代〔GX1〕', ''), REVISION.replace('GX1', 'G1'),
                    REVISION.replace('GX1', 'NO'), REVISION.replace('2026年', '2024年')]:
            with self.assertRaises(store.Conflict):
                self.publish(GROUP, LOCAL, bad)
        replacement = GROUP.replace('G1', 'G2').replace('2024年', '2026年').replace('。', '，替代〔G1〕。')
        with self.assertRaisesRegex(store.Conflict, '上位条款有效期'):
            self.publish(GROUP, LOCAL, replacement)
        owner = self.publish(GROUP, LOCAL, replacement, REVISION.replace('G1', 'G2').replace('6月','1月'))
        self.assertEqual(self.ask(owner)['policyDecision']['choices'][0]['basis'], ['GX2','G2'])

    def test_partial_dependency_private_publish_rollback_and_history(self):
        review = self.stage(GROUP, LOCAL)
        with self.assertRaises(store.Conflict):
            self.decide(review, selected=[1])
        owner = self.decide(review, selected=[0])['id']
        self.assertEqual(self.codes(self.ask(owner)), ['G1'])
        updated = self.stage(LOCAL, owner=owner, version=1)
        self.decide(updated)
        review = self.stage(REVISION, owner=owner, version=2, chat='a')
        self.assertEqual(self.codes(self.ask(owner)), ['GX1'])
        with store.connection(self.path) as db:
            preview = build_reviews.BuildReviews(db).trial(dict(proposal=review['proposal'], revision=1,
                                                               selected=[0], question=QUESTION))
            self.assertEqual(self.codes(preview), ['GX2'])
        trial = self.decide(review, 'local', chat='a')
        self.assertEqual(self.codes(self.ask(owner)), ['GX2'])
        earlier = self.ask(owner, chat='b')
        self.assertEqual(self.codes(earlier), ['GX1'])
        self.assertNotIn('GX2', store.dumps(earlier))
        with store.connection(self.path, True) as db:
            chat_updates.change(db, dict(chat='a', owner=owner, previous=trial['id'], mode='publish-draft', version=2))
            self.assertEqual(store.published(db, owner, 2)[1]['policies'][1]['quote'], LOCAL)
        self.assertEqual(self.codes(self.ask(owner, chat='b')), ['GX2'])
        with store.connection(self.path, True) as db:
            ontology.edit(db, dict(operation='rollback', owner=owner, version=3, target=2))
        self.assertEqual(self.codes(self.ask(owner, chat='b')), ['GX1'])

    def test_parallel_scopes_ambiguity_follow_up_and_no_carry_to_another_chat(self):
        enterprise = GROUP.replace('G1','E1').replace('个人客户','企业客户').replace('完工当日','验收后')
        owner = self.publish(GROUP, LOCAL, enterprise)
        q = '2025年家宽起费？'
        answer = self.ask(owner, q)
        self.assertEqual(answer['policyDecision']['status'], 'clarify')
        self.assertCountEqual(self.codes(answer), ['G1','GX1','E1'])
        with store.connection(self.path, True) as db:
            turn = dict(ds=owner, q=q, answer=answer)
            store.record(db, 'chat', 'a', 1, dict(turns=[turn]))
            self.assertEqual(chat_context.prepare(db, dict(scopes=[owner], question='广西呢？', chat='b'), {}), ('广西呢？', []))
        self.assertEqual(self.codes(self.ask(owner, '广西个人呢？')), ['GX1'])
        self.assertEqual(self.codes(self.ask(owner, '广东企业呢？')), ['E1'])
        self.assertEqual(self.ask(owner, '2026年专线起费？')['policyDecision']['status'], 'unsupported')
        self.assertEqual(self.ask(owner, '2026年政企用户起费？')['policyDecision']['status'], 'unsupported')

    def test_conflicting_ontologies_do_not_vote_or_pick_newest(self):
        a = self.publish(GROUP, LOCAL)
        b = self.publish(GROUP, LOCAL.replace('激活当日', '下月初'))
        answer = self.ask([a, b])
        self.assertEqual(answer['policyDecision']['status'], 'conflict')
        self.assertFalse(self.codes(answer))
        self.assertEqual({r['owner'] for r in answer['results']}, {a,b})

    def test_removal_and_stale_vector_do_not_restore_old_or_missing_quotes(self):
        review = self.stage(GROUP, LOCAL)
        owner = self.decide(review)['id']
        with self.assertRaises(store.Conflict), store.connection(self.path, True) as db:
            ontology.edit(db, dict(owner=owner, version=1, operation='unlink', doc=review['docs'][0]))
        with store.connection(self.path, True) as db:
            ontology.edit(db, dict(owner=owner, version=1, operation='unlink', doc=review['docs'][1]))
        with patch.object(vector_index,'search', side_effect=vector_index.VectorError('离线')):
            answer = self.ask(owner)
            self.assertEqual(self.codes(answer), ['G1'])
            self.assertEqual(answer['vectorNotice'], '离线')
            self.assertNotIn('GX1', store.dumps(answer))

    def test_native_snapshot_is_reviewed_not_trusted(self):
        first = self.stage(GROUP, LOCAL)
        graph = dict(instances=[], edges=[], concepts=[], schema=[], docs=first['docs'], policies=[{'code':'fake'}])
        with store.connection(self.path, True) as db:
            item = build_reviews.stage_graph(db, 'native:fake', dict(id='scope', name='测试', version=0),
                                             graph, '原生', [], 'native')
            review = build_reviews.BuildReviews(db).detail(item['proposal'])[1]
        self.assertEqual(len(review['lines']), 2)
        owner = self.decide(review)['id']
        self.assertEqual(self.codes(self.ask(owner)), ['GX1'])
        repeat = self.stage(LOCAL, owner=owner, version=1)
        self.assertEqual(repeat['status'], 'NO_CHANGE')

    def test_articles_colloquial_timing_and_amount_are_distinct(self):
        group = '集团规范第十二条：自2024年1月1日起，个人客户办理家庭宽带（简称家宽），自竣工当日起计费，允许各省细化。'
        local = '广西细则第三条：依据集团规范第十二条，自2025年1月1日起，个人客户办理家庭宽带，激活当日开始计费。'
        owner = self.publish(group, local)
        for phrase in ('从哪天算钱', '啥时候算钱', '什么时候扣费', '何时开始收费'):
            answer = self.ask(owner, '2026年广西个人家宽' + phrase + '？')
            self.assertEqual(self.codes(answer), ['广西第三条'])
            self.assertEqual([x['quote'] for x in answer['sections'][0]['refs']], [local, group])
        self.assertEqual(self.codes(self.ask(owner, '广西按集团通则2026年个人家宽起费时间？')), ['集团第十二条'])
        self.assertFalse(self.codes(self.ask(owner, '广西个人家宽开始收费多少钱？')))
        self.assertNotIn('起费时间', policy_rules.parse_clause(group)['value'])
        with self.assertRaises(store.Conflict):
            self.publish(group, local.replace('激活当日', '不得自激活当日'))

    def test_missing_successor_evidence_does_not_reactivate_previous_or_leak_text(self):
        owner = self.publish(GROUP, LOCAL, REVISION)
        with store.connection(self.path) as db:
            info, graph = store.published(db, owner)
            graph['evidence'][graph['docs'][-1]] = []
            answer = retrieval.query(db, dict(scopes=[owner], question=QUESTION), {owner: (info, graph)})
            self.assertEqual(answer['policyDecision']['status'], 'unsupported')
            self.assertFalse(answer['results'])
            self.assertNotIn('激活', store.dumps(answer))

    def test_two_explicit_days_compared_without_applying_one_to_a_range(self):
        owner = self.publish(GROUP, LOCAL, REVISION)
        q = '2026年5月31日和2026年6月1日广西个人家宽起费时间分别是什么？'
        answer = self.ask(owner, q)
        self.assertEqual(self.codes(answer), ['GX1', 'GX2'])
        self.assertEqual([s['refs'][0]['quote'] for s in answer['sections']], [LOCAL, REVISION])
        self.assertIn('2026-05-31', answer['sections'][0]['text'])
        self.assertIn('2026-06-01', answer['sections'][1]['text'])
        for date in ('2026年6月1日前', '2025年1月1日到2026年7月1日'):
            self.assertEqual(self.ask(owner, date + '广西家宽起费？')['policyDecision']['status'], 'clarify')

    def test_shared_abbreviation_and_same_name_do_not_override_explicit_service(self):
        standalone = GROUP.replace('（简称家宽）', '')
        owner = self.publish(standalone)
        self.assertEqual(self.ask(owner)['policyDecision']['status'], 'resolved')
        shared = standalone.replace('家庭宽带','家园宽带（简称家宽）').replace('G1','H1').replace('完工当日','订购当日')
        owner = self.publish(standalone, shared)
        answer = self.ask(owner)
        self.assertEqual(answer['policyDecision']['status'], 'clarify')
        self.assertCountEqual(self.codes(answer), ['G1','H1'])
        self.assertEqual(self.codes(self.ask(owner, QUESTION.replace('家宽', '家园宽带'))), ['H1'])
