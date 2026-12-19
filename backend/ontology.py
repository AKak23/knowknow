"""Translate material into reviewable facts, preserving the chunk behind every addition."""
import re
import uuid
import math
from copy import deepcopy
from . import policy_rules
from .answer_sections import NEGATION
from .store import SEED, document, published, publish, check_version

RELATIONS = {
    '依赖':('step','system'), '使用':('step','system'), '调用':('system','system'),
    '包含':('scenario','step'), '产出':('step','data'), '生成':('step','data'),
    '负责':('role','step'), '执行':('role','action'), '后续':('step','step'),
    '触发':('rule','action'), '判定':('rule','action'), '未满足时':('rule','action'),
    '管理':('system','data'), '派发至':('data','role'),
}
NAME = r'[^，,；。\n\t]{1,80}'
REL = '|'.join(RELATIONS)
TYPES = {c['type']:c for c in SEED['concepts']}


def ident(prefix):
    return prefix+'_'+uuid.uuid4().hex


def facts(text):
    for sentence in re.split(r'[\n。；;]+', text):
        line = re.sub(r'^(?:(?:补充|新增|添加|流程|步骤)[:：]\s*|[-*•]\s*)', '', sentence.strip())
        line = line.strip('「」 ')
        if not line:
            continue
        condition = re.match(r'^(?:若|如果|当)(.+?)(?:时[，,]|[，,]|则)(?:则|就)?(.+)$', line)
        if condition:
            yes, *no = re.split(r'[，,]?否则',condition[2],maxsplit=1)
            yield condition[1], '触发', yes
            if no:
                yield condition[1], '未满足时', no[0]
            continue
        cells = re.split(r'\s*(?:\t|,|，)\s*',line)
        if len(cells)==3 and cells[1] in RELATIONS:
            yield tuple(cells)
            continue
        steps = re.split(r'\s*(?:→|->|随后|然后|接着)\s*',line)
        if len(steps)>1:
            yield from ((a,'后续',b) for a,b in zip(steps,steps[1:]) if a and b)
            continue
        for clause in re.split('[，,]',line):
            match = re.match(f'^({NAME}?)(?:还|需要)?({REL})({NAME})$',clause.strip())
            if match and not NEGATION.search(match[1].strip()):
                yield tuple(v.strip(' 「」“”') for v in match.groups())


def candidates(docs):
    result = []
    curated = {}
    for g in SEED['graphs'].values():
        names={n['id']:n['name'] for n in g['instances']}
        for e in g['edges']:
            if e['label'] in RELATIONS:
                for cid in e.get('chunks',[]):
                    curated.setdefault(cid,[]).append((names[e['source']],e['label'],names[e['target']]))
    for d in docs:
        for c in d['chunks']:
            for a,label,b in (curated.get(c['id']) or facts(c.get('quote') or c.get('text',''))):
                if a and b and len(a)<=80 and len(b)<=80:
                    result.append(dict(a=a,label=label,b=b,chunk=c['id']))
    return result


def add_facts(g, rows):
    policy_rules.attach(g, rows)
    nodes = {}
    for n in g['instances']:
        nodes.setdefault(n['name'],[]).append(n)
    schema = {(e['source'],e['label'],e['target']):e for e in g['schema']}
    edges = {(e['source'],e['label'],e['target']):e for e in g['edges']}
    concepts = {c['name']:c for c in g['concepts']}
    def node(name, kind, category, chunk):
        c = concepts.get(category)
        matches = nodes.get(name,[])
        exact = [n for n in matches if c and (n.get('concept') or TYPES[n['type']]['id'])==c['id']]
        if len(exact)==1 or (len(matches)==1 and not category):
            n = (exact or matches)[0]
        else:
            if len(exact)>1:
                raise ValueError('同名实例无法唯一定位：'+name)
            if not c:
                default=TYPES[kind]
                c=next((item for item in g['concepts'] if item['id']==default['id']),None) if not category else None
                if not c:
                    c=deepcopy(default)
                    if category and (category!=c['name'] or any(item['id']==c['id'] for item in g['concepts'])):
                        c.update(id=ident('type'),name=category,attrs=[],**{'def':category})
                    concepts[c['name']]=c
                    g['concepts'].append(c)
            i=len(g['instances'])
            n=dict(id=ident('i'),type=c['type'],concept=c['id'],name=name,props={},u=.07+(i%5)*.20,v=.10+(i//5)*.25)
            nodes.setdefault(name,[]).append(n)
            g['instances'].append(n)
        if chunk not in n.setdefault('chunks',[]):
            n['chunks'].append(chunk)
        return n
    for row in rows:
        if 'policy' in row:
            continue
        label = row.get('label')
        left,right = RELATIONS.get(label,('data','data'))
        a = node(row['a'],left,row.get('aType'),row['chunk'])
        if not label:
            continue
        b = node(row['b'],right,row.get('bType'),row['chunk'])
        pattern = (a.get('concept') or TYPES[a['type']]['id'],label,b.get('concept') or TYPES[b['type']]['id'])
        if pattern not in schema:
            s = dict(id=ident('s'),source=pattern[0],label=label,target=pattern[2])
            schema[pattern]=s
            g['schema'].append(s)
        key = (a['id'],label,b['id'])
        if key not in edges:
            edge = dict(id=ident('e'),source=key[0],label=label,target=key[2],schema=schema[pattern]['id'],chunks=[])
            edges[key]=edge
            g['edges'].append(edge)
        refs = edges[key].setdefault('chunks',[])
        if row['chunk'] not in refs:
            refs.append(row['chunk'])


def already_applied(db, graph, docs, facts, scope):
    """Recognize exact copies only. A new edition or different scope still needs review."""

    by_name = {}
    for key in graph['docs']:
        original = document(db, key)
        if 'evidence' in graph and set(graph['evidence'].get(key, [])) != {c['id'] for c in original['chunks']}:
            continue
        by_name.setdefault(original['name'], []).append(original)
    remap = {}
    for doc in docs:
        key = doc['id']
        for prior in by_name.get(doc['name'], []):
            old = prior['id']
            if scope['sources'][key]['projects'] != scope['sources'][old]['projects']:
                continue
            if old != key:
                same = db.execute("""SELECT a.original=b.original FROM docs a,docs b
                                   WHERE a.id=? AND b.id=?""", (old,key)).fetchone()
                if not same or not same[0]:
                    continue
                def content(d):
                    return [{k:v for k,v in c.items() if k not in ('id','ents')} for c in d['chunks']]
                if content(doc) != content(prior):
                    continue
            remap.update((a['id'], b['id']) for a,b in zip(doc['chunks'], prior['chunks']))
            break
        else:
            return False
    projected = deepcopy(graph)
    add_facts(projected, [dict(f, chunk=remap[f['chunk']]) for f in facts])
    return projected == graph


def compile_material(db, body, facts, selected, *, base=None, restricted=False, extend_schema=None):
    """Project immutable review inputs into a graph. No database writes."""
    from . import evidence
    docs = [document(db,k) for k in body['docs']]
    owner = body.get('owner')
    if owner:
        info,g = base or published(db, owner)
        check_version(info,body.get('version'))
    else:
        name = body['name'].strip()
        if not name or len(name)>80:
            raise ValueError('请输入 1–80 字的本体名称')
        tpl=body.get('template','telco')
        labels={'blank':'空白本体','telco':'运营商业务流程模板','tariff':'产品资费模板'}
        info = dict(id=body['target'],name=name,version=0,owner='本地用户',template=labels[tpl],desc=body.get('note',''))
        cs = SEED['concepts'] if tpl=='telco' else []
        if tpl=='tariff':
            cs=[dict(TYPES[t],name=n) for t,n in [('scenario','套餐产品'),('data','资费项'),('rule','适用条件'),('action','优惠规则')]]
        g = dict(concepts=deepcopy(cs),schema=deepcopy(SEED['schema']) if tpl=='telco' else [],instances=[],edges=[],docs=[],pnodes=[],pedges=[])
    old=(len(g['instances']),len(g['edges']))
    if extend_schema:
        extend_schema(g)
    previous = set(g['docs'])
    rows = evidence.include(db, g, docs, facts, selected, restricted=restricted)
    add_facts(g, rows)
    policy_rules.validate(g)
    linked = set(g['docs']) - previous
    diff=[['+','来源',d['name']] for d in docs if d['id'] in linked]
    for row in rows:
        if 'policy' in row:
            diff.append(['+', '适用条款', policy_rules.describe(row['policy'])])
    diff.extend([['+','实例',str(len(g['instances'])-old[0])],['+','关系',str(len(g['edges'])-old[1])]])
    return info, g, '材料更新' if owner else '从材料构建', diff


def edit(db, body, *, base=None, writer=publish):
    info,g=base or published(db,body['owner'])
    check_version(info,body['version'])
    kind=body['operation']
    if kind=='model':
        from . import model_editor
        return model_editor.apply(db,info,g,body,writer)
    if kind=='rollback':
        previous,g=published(db,info['id'],body['target'])
        title=f"回退至 v{previous['version']}"
    elif kind=='rename':
        layer = body.get('layer','instances')
        if layer not in ('instances','concepts'):
            raise ValueError('请选择概念或实例')
        nodes=g[layer]
        matches=[n for n in nodes if n['name']==body['old'] and
                 (not body.get('node') or n['id']==body['node'])]
        if len(matches)!=1:
            raise ValueError('无法唯一定位原节点，请重新选择')
        node=matches[0]
        name=body['name'].strip()
        if not 1<=len(name)<=80 or node['name']==name:
            raise ValueError('请输入与原名不同的 1–80 字名称')
        if any(n['name']==name and (layer=='concepts' or
               n.get('concept',n['type'])==node.get('concept',node['type'])) for n in nodes):
            raise ValueError('同一类型中已有此名称，请另选名称')
        node['name']=name
        title=f"{body['old']} → {name}"
    elif kind in ('delete-node','delete-edge','merge','property'):
        from .instance_edits import apply
        title=apply(g,body)
    elif kind=='unlink':
        d=document(db,body['doc'])
        from .source_removal import unlink
        unlink(g,d)
        title='移除来源《'+d['name']+'》'
    elif kind=='schema':
        cs,edges=body['concepts'],body['schema']
        def valid_id(s):
            return isinstance(s,str) and re.fullmatch(r'[A-Za-z0-9_-]{1,96}',s)
        ids={c['id'] for c in cs}
        existing={c['id'] for c in g['concepts']}
        if not existing.issubset(ids) or len(ids)!=len(cs) or any(not valid_id(c['id']) or c['type'] not in TYPES or not c['name'].strip() or not all(math.isfinite(c[k]) for k in ('u','v')) for c in cs):
            raise ValueError('概念数据有误')
        if len({e['id'] for e in edges})!=len(edges) or any(not valid_id(e['id']) or not e['label'].strip() or e['source'] not in ids or e['target'] not in ids for e in edges):
            raise ValueError('关系数据有误')
        old_concepts={c['id']:c for c in g['concepts']}
        for c in cs:
            old=old_concepts.get(c['id'])
            if not isinstance(c.get('def'),str) or not isinstance(c.get('attrs'),list) or any(
                    not isinstance(a,str) for a in c['attrs']):
                raise ValueError('请核对概念定义和属性')
            if old and (old['type']!=c['type'] or old.get('chunks',[])!=c.get('chunks',[])):
                raise ValueError('不能改写已有概念的类型或原文来源')
            if (old and (old['def']!=c['def'] or old.get('definitionEdited'))) or (not old and c['def']):
                c['definitionEdited']=True
        by_id={e['id']:e for e in edges}
        for old in g['schema']:
            new=by_id.get(old['id'])
            if not new or any(new.get(k)!=old.get(k) for k in ('source','target','chunks')):
                raise ValueError('请保留已有关系的端点和来源')
        for edge in g['edges']+g.get('pedges',[]):
            if edge.get('schema') in by_id:
                edge['label']=by_id[edge['schema']]['label']
        g.update(concepts=cs,schema=edges)
        title=body.get('note') or '手动编辑本体结构'
    else:
        raise ValueError('未知版本操作')
    return writer(db,info,g,title,body.get('diff') or [['~','本体',title]])
