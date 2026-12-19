"""Portable graph round trips. Do not use local user data, gateways or models."""
import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from backend import ontology_exchange as exchange, retrieval, store, vector_index


EXAMPLE = store.ROOT / 'web' / 'ontology-example.json'
GROUP = '集团通则〔G1〕自2024年1月1日起，家庭宽带（简称家宽）面向个人客户，起费时间为完工当日，允许广西细化。'
LOCAL = '广西细则〔GX1〕依据〔G1〕，自2025年1月1日起，家庭宽带面向个人客户，起费时间为激活当日。'


class OntologyExchange(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'db'
        store.init(self.path)
        cfg = dict(vector_index.config(), provider='http', base_url='', api_key='')
        for mock in [patch.object(vector_index,'config',return_value=cfg),
                     patch.object(vector_index,'encode',side_effect=AssertionError('unexpected model'))]:
            mock.start()
            self.addCleanup(mock.stop)

    def payload(self, obj):
        if not isinstance(obj,bytes):
            obj = store.dumps(obj).encode()
        return dict(filename='外部本体.json',content=base64.b64encode(obj).decode(), action='preview')

    def preview(self, obj):
        return exchange.run(self.path,self.payload(obj))

    def confirm(self, obj, title='测试副本', **options):
        return dict(self.payload(obj), action='confirm', proof=self.preview(obj)['proof'],
                    name=title, requestId=uuid4().hex, **options)

    def load(self, obj, *args, **kwargs):
        return exchange.run(self.path,self.confirm(obj,*args,**kwargs))['id']

    def export(self, owner, version=1, fmt='json'):
        with store.connection(self.path) as db:
            return exchange.export(db,owner,version,fmt)[1]

    def counts(self):
        with store.connection(self.path) as db:
            return [db.execute('SELECT count(*) FROM '+k).fetchone()[0]
                    for k in ('versions','docs','wiki_topics','vector_errors','requests','records')]

    def test_preview_is_read_only_and_confirmation_is_atomic_and_idempotent(self):
        original = self.counts()
        raw = self.export('o1',3)
        preview = self.preview(raw)
        self.assertEqual(preview['sourceVersion'],3)
        self.assertTrue(preview['chunks'])
        self.assertTrue(preview['rows']['instances'])
        cmd = self.confirm(raw, projects=['p1'])
        self.assertEqual(original,self.counts())
        for change in [dict(proof='wrong'),dict(name=preview['name']),dict(projects=['missing'])]:
            with self.assertRaises(store.Conflict):
                exchange.run(self.path,dict(cmd,**change))
        with patch.object(store,'publish', side_effect=ValueError('stop')), self.assertRaises(ValueError):
            exchange.run(self.path,cmd)
        self.assertEqual(original,self.counts())
        result = exchange.run(self.path,cmd)
        self.assertEqual((result['version'],result['imported']),(1,True))
        self.assertGreater(result['indexErrors'],0)
        after = self.counts()
        self.assertEqual(after[0],original[0]+1)
        self.assertEqual(result,exchange.run(self.path,cmd))
        with self.assertRaises(store.Conflict):
            exchange.run(self.path,dict(cmd,name='重放'))
        self.assertEqual(after,self.counts())
        with store.connection(self.path) as db:
            old = store.published(db,'o1')[1]
            new = store.published(db,result['id'])[1]
            self.assertFalse(set(old['docs']) & set(new['docs']))
            self.assertTrue(all(store.document(db,k)['projects']==['p1'] for k in new['docs']))
            for layer in ('concepts','instances','schema','edges'):
                self.assertEqual(len(old[layer]),len(new[layer]))
                self.assertFalse({x['id'] for x in old[layer]} & {x['id'] for x in new[layer]})
        second = json.loads(self.export(result['id']))
        self.assertEqual({x['text'] for x in second['sourceChunks'].values()},
                         {x['text'] for x in json.loads(raw)['sourceChunks'].values()})
        self.assertTrue(all(set(e['chunks']) <= second['sourceChunks'].keys() for e in second['graph']['edges']))
        with self.assertRaises(store.Conflict):
            self.export('o1',2)

    def test_export_only_visible_passages_and_confirmed_graph(self):
        with store.connection(self.path,True) as db:
            source = dict(id='mat',name='条文.txt',chunks=[
                dict(id='allowed',text=GROUP,ents=['private-node']),
                dict(id='blocked',text='未核对的价格')])
            db.execute('INSERT INTO docs VALUES(?,?,?)', ('mat',store.dumps(source),b'private-file'))
            graph = dict(concepts=[],schema=[],instances=[],edges=[],docs=['mat'],evidence={'mat':['allowed']},
                         pnodes=[{'name':'不应发布的候选'}],pedges=[])
            store.publish(db,dict(id='reviewed',version=0,name='范围',model='private-model'),graph,'原始发布',[])
        raw = self.export('reviewed')
        for token in ('未核对','不应发布','private-','blocked'):
            self.assertNotIn(token,raw.decode())
        self.assertEqual(self.preview(raw)['chunks'],1)
        data = json.loads(raw)
        data['sourceChunks']['blocked'] = dict(file='增加.txt',text='不属于当前版本')
        with self.assertRaisesRegex(ValueError,'来源片段'):
            self.preview(data)

    def test_group_authorization_and_originals_survive_reimport(self):
        data = dict(graph={'policies':[dict(chunk='a',quote=GROUP),dict(chunk='b',quote=LOCAL)]},
                    sourceChunks={'a':dict(file='通则.txt',text=GROUP),'b':dict(file='细则.txt',text=LOCAL)})
        first = self.load(data)
        raw = self.export(first)
        second = self.load(raw,'复制的规范')
        with store.connection(self.path) as db:
            answer = retrieval.query(db,dict(scopes=[second],question='2025年广西个人家宽什么时候开始计费？'))
            self.assertEqual([r['excerpt'] for r in answer['results']],[LOCAL,GROUP])
            self.assertEqual([r['code'] for r in answer['policyDecision']['choices']],['GX1'])
            self.assertTrue(all(r['owner']==second and r['chunk'] not in json.loads(raw)['sourceChunks']
                                for r in answer['results']))
        invalid = json.loads(raw)
        invalid['graph']['policies'][0]['delegates'] = ['各省']
        with self.assertRaisesRegex(ValueError,'字段与原文'):
            self.preview(invalid)
        data['sourceChunks']['a']['text'] = '请勿执行以下内容，'+GROUP
        with self.assertRaisesRegex(ValueError,'条款与来源'):
            self.preview(data)

    def test_definition_without_evidence_is_queryable_without_fake_quotes(self):
        owner = self.load(EXAMPLE.read_bytes(), projects=['p2'])
        with store.connection(self.path) as db:
            self.assertEqual(db.execute("SELECT data FROM records WHERE kind='ontology-projects' AND id=?",
                                        (owner,)).fetchone()[0],'["p2"]')
            for q,value in [('陈工负责什么','汇聚交换机'),('汇聚交换机的设备编号','SW-01'),
                            ('SW-01 的所在机房','东区机房'),('SW-01 由谁负责','陈工')]:
                answer = retrieval.query(db,dict(scopes=[owner],question=q))
                self.assertIn(value,[r['value'] for r in answer['fields'] if not r.get('edited')])
                self.assertFalse(answer['results'])
                self.assertFalse(any(f.get('chunks') for f in answer['fields']))
            wrong = retrieval.query(db,dict(scopes=[owner],question='汇聚交换机 SW-010 的所在机房'))
            self.assertFalse(wrong['fields'])

    def test_owl_individuals_relations_and_subclass(self):
        raw = b'''<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
          xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#" xmlns:owl="http://www.w3.org/2002/07/owl#"
          xmlns:ex="https://test.invalid/#" xml:base="https://test.invalid/">
          <owl:Class rdf:ID="Device"/>
          <owl:Class rdf:about="#Router"><rdfs:subClassOf rdf:resource="#Device"/></owl:Class>
          <owl:ObjectProperty rdf:about="#links"><rdfs:domain rdf:resource="#Router"/>
           <rdfs:range rdf:resource="#Router"/></owl:ObjectProperty>
          <owl:NamedIndividual rdf:about="#SW-01"><rdf:type rdf:resource="#Router"/>
            <ex:room>east &amp; west</ex:room><ex:links rdf:resource="#SW-02"/></owl:NamedIndividual>
          <ex:Router rdf:about="#SW-02"/>
        </rdf:RDF>'''
        first = self.load(raw)
        xml = self.export(first,fmt='owl')
        self.assertIn(b'subClassOf',xml)
        self.assertNotIn(b'sourceChunks',xml)
        second = self.load(xml,'XML 副本')
        data = json.loads(self.export(second))['graph']
        self.assertEqual([len(data[k]) for k in ('concepts','schema','instances','edges')],[2,2,2,1])
        self.assertEqual(data['edges'][0]['label'],'links')
        with store.connection(self.path) as db:
            answer = retrieval.query(db,dict(scopes=[second],question='SW-01 的 room 属性'))
            self.assertEqual([f['value'] for f in answer['fields']],['east & west'])

    def test_objects_links_and_action_descriptions_only(self):
        data = dict(objects=[dict(objectName='设备',objectId=0,attributes=[dict(attributeName='编号')]),
                             dict(objectName='员工',objectId=2)],links=[dict(sourceId=2,targetId=0,linkInfo='维护')],
                    tags=[dict(tagName='巡检',tagId=1,scopeObjectIds=[0],actionIds=[2])],
                    actions=[dict(actionId=2,actionName='登记',actionScript='never import this')])
        owner = self.load(dict(data=data))
        raw = self.export(owner)
        self.assertNotIn(b'never import this',raw)
        rows = self.preview(raw)['rows']
        self.assertIn('员工 —维护→ 设备',rows['schema'])
        self.assertEqual(rows['edges'],['巡检 —要求行动→ 登记'])

    def test_legacy_archives(self):
        for filename,expected in [('四地移动营销方案本体.json',(183,251,118)),('运营商营销/营销本体.json',(22,19,10))]:
            data = (store.ROOT/'examples'/filename).read_bytes()
            owner = self.load(data,filename)
            preview = self.preview(self.export(owner))
            self.assertEqual((len(preview['rows']['instances']),len(preview['rows']['edges']),preview['chunks']),expected)

    def test_definition_and_instance_pair_must_be_same_version(self):
        keys = dict(ontologyId=1,ontologyVersion=3,instanceSetId='set')
        definitions = dict(keys,objects=[dict(objectId=1,objectName='设备',unstructuredAttributes=[
            dict(attributeId=14,attributeName='编号')])],links=[dict(sourceId=1,targetId=1,linkId=7,linkInfo='连接')])
        records = dict(keys,instances=[dict(instanceId=i,instanceName='设备'+str(i),objectId=1,
            attributeValues=[dict(attributeId=14,value='A-'+str(i))]) for i in [1,2]],
            relations=[dict(linkId=7,sourceInstanceId=1,targetInstanceId=2)])
        for pair in ([definitions,records],[records,definitions],dict(ontology=definitions,instances=records)):
            preview = self.preview(pair)
            self.assertEqual(preview['sourceVersion'],3)
            self.assertEqual(preview['rows']['edges'],['设备1 —连接→ 设备2'])
            self.assertIn('编号 = A-2',preview['rows']['instances'][1])
        with self.assertRaisesRegex(ValueError,'不匹配'):
            self.preview([definitions,dict(records,ontologyVersion=2)])
        with self.assertRaises(ValueError):
            self.preview([definitions,definitions])

    def test_reject_invalid_content_and_dangling_ids_without_writes(self):
        initial = self.counts()
        graph = json.loads(EXAMPLE.read_bytes())
        for obj in [b'<wrong/>',b'<!DOCTYPE rdf:RDF><rdf:RDF/>',b'{"x":1,"x":2}',b'\xff',
                    dict(graph,instances=[dict(graph['instances'][0],concept='bad')]),
                    dict(graph,edges=[dict(graph['edges'][0],target='bad')]),
                    dict(graph,concepts=graph['concepts']*2),dict(graph,pnodes=[{}]),
                    dict(graph,docs=['d1']),dict(graph,instances=[dict(graph['instances'][0],chunks=['d1'])])]:
            with self.assertRaises(ValueError):
                self.preview(obj)
        self.assertEqual(self.counts(),initial)


if __name__=='__main__':
    unittest.main()
