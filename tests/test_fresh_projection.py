import copy
import unittest

from backend.native_projection import project
from backend.retrieval import mentions


class FreshProjectionTest(unittest.TestCase):
    def setUp(self):
        def obj(key):
            return dict(objectId=key, objectName='同名概念', objectDesc='原定义', sourceChunks=['a'],
                        unstructuredAttributes=[dict(attributeId='attr', attributeName='观测值')])

        def instance(key, oid):
            return dict(instanceId=key, instanceName='同名实例', objectId=oid, sourceChunks=['a', 'b'],
                        attributeValues=[])

        self.docs = [dict(id='doc', name='测试资料', chunks=[dict(id='a'), dict(id='b')])]
        self.ontology = dict(ontologyId='example', objects=[obj('left'), obj('right')],
                             links=[dict(linkId='link', sourceId='right', targetId='left',
                                         linkInfo='移交给', sourceChunks=['b'])])
        self.records = dict(instances=[instance('x', 'left'), instance('y', 'right')],
                            relations=[dict(relationId='rel', linkId='link', sourceInstanceId='y',
                                            targetInstanceId='x', sourceChunks=['b', 'elsewhere'])])

    def test_identity_direction_and_evidence_survive_projection(self):
        graph = project(self.ontology, self.records, self.docs)
        left, right = graph['concepts']
        x, y = graph['instances']
        self.assertNotEqual(left['id'], right['id'])
        self.assertNotEqual(x['id'], y['id'])
        self.assertEqual((x['concept'], y['concept']), (left['id'], right['id']))
        schema, edge = graph['schema'][0], graph['edges'][0]
        self.assertEqual((schema['source'], schema['target']), (right['id'], left['id']))
        self.assertEqual((edge['source'], edge['target']), (y['id'], x['id']))
        self.assertEqual((edge['label'], edge['schema'], edge['chunks']), ('移交给', schema['id'], ['b']))
        renamed = copy.deepcopy(self.docs)
        renamed[0].update(name='不同文件名', original=b'unrelated bytes')
        self.assertEqual(graph, project(self.ontology, self.records, renamed))

    def test_each_observation_retains_its_evidence(self):
        self.records['instances'][0]['attributeValues'] = [
            dict(attributeId='attr', value=value, sourceChunks=[chunk])
            for value, chunk in [(0, 'a'), (11, 'b'), (99, 'foreign')]]
        self.records['instances'][1]['generated'] = True
        graph = project(self.ontology, self.records, self.docs)
        inst, = graph['instances']
        self.assertEqual([(value, inst['propChunks'][k]) for k, value in inst['props'].items()],
                         [(0, ['a']), (11, ['b'])])
        self.assertFalse(graph['edges'])

    def test_mistyped_relation_is_rejected(self):
        self.records['relations'][0].update(sourceInstanceId='x', targetInstanceId='y')
        with self.assertRaisesRegex(ValueError, '端点'):
            project(self.ontology, self.records, self.docs)

    def test_rule_scopes_and_actions_follow_native_ids(self):
        self.ontology['objects'][0]['objectName'] = '业务规则'
        self.ontology['tags'] = [dict(tagId=k, tagName='复核', tagDesc='要求复核', scopeObjectIds=[oid],
                                      actionIds=actions, sourceChunks=['b'])
                                 for k, oid, actions in [('x', 'left', ['x']), ('y', 'right', [])]]
        self.ontology['actions'] = [dict(actionId='x', actionName='复核', actionDesc='执行复核',
                                         infoDetail='{"sourceChunks":["a"]}')]
        graph = project(self.ontology, self.records, self.docs)
        rules = [n for n in graph['instances'] if n['type'] == 'rule']
        action, = [n for n in graph['instances'] if n['type'] == 'action']
        self.assertEqual([n['scopeConcepts'] for n in rules], [[c['id']] for c in graph['concepts'][:2]])
        self.assertNotEqual(rules[0]['concept'], graph['concepts'][0]['id'])
        edge, = [e for e in graph['edges'] if e['label'] == '要求行动']
        self.assertEqual((edge['source'], edge['target']), (rules[0]['id'], action['id']))

    def test_prefixed_label_matches_complete_identifier(self):
        node = {'name': '展柜AB-02'}
        self.assertTrue(mentions(node, '展柜 ab-02 在哪里？'))
        for other in ('展柜AB-020', 'AB-02-A', 'XX-AB-02'):
            self.assertFalse(mentions(node, other))
