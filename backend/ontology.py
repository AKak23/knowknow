"""Translate material into reviewable facts, preserving the chunk behind every addition."""
import re
import uuid
import math
from copy import deepcopy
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
            if match:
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
    nodes = {n['name']:n for n in g['instances']}
    schema = {(e['source'],e['label'],e['target']):e for e in g['schema']}
    edges = {(e['source'],e['label'],e['target']):e for e in g['edges']}
    concepts = {c['id'] for c in g['concepts']}
    def node(name, kind):
        if name not in nodes:
            c = TYPES[kind]
            if c['id'] not in concepts:
                g['concepts'].append(dict(c))
                concepts.add(c['id'])
            i = len(nodes)
            n = dict(id=ident('i'), type=kind, name=name, props={}, u=.07+(i%5)*.20,v=.10+(i//5)*.25)
            nodes[name]=n
            g['instances'].append(n)
        return nodes[name]
    for row in rows:
        label = row['label']
        left,right = RELATIONS[label]
        a,b = node(row['a'],left), node(row['b'],right)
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


def material_change(db, body):
    keys = list(dict.fromkeys(body['docs']))
    if not keys:
        raise ValueError('请至少选择一份材料')
    docs = [document(db,k) for k in keys]
    rows = candidates(docs)
    if body.get('preview'):
        return dict(facts=rows)
    if 'selected' in body:
        selected = set(body['selected'])
        rows = [r for i,r in enumerate(rows) if i in selected]
    owner = body.get('owner')
    if owner:
        info,g = published(db, owner)
        check_version(info,body.get('version'))
    else:
        name = body['name'].strip()
        if not name or len(name)>80:
            raise ValueError('请输入 1–80 字的本体名称')
        tpl=body.get('template','telco')
        labels={'blank':'空白本体','telco':'运营商业务流程模板','tariff':'产品资费模板'}
        info = dict(id=ident('o'),name=name,version=0,owner='本地用户',template=labels[tpl],desc=body.get('note',''))
        cs = SEED['concepts'] if tpl=='telco' else []
        if tpl=='tariff':
            cs=[dict(TYPES[t],name=n) for t,n in [('scenario','套餐产品'),('data','资费项'),('rule','适用条件'),('action','优惠规则')]]
        g = dict(concepts=deepcopy(cs),schema=deepcopy(SEED['schema']) if tpl=='telco' else [],instances=[],edges=[],docs=[],pnodes=[],pedges=[])
    old=(len(g['instances']),len(g['edges']))
    if body.get('serviceJob'):
        from .ontology_service import apply_result
        apply_result(db,body['serviceJob'],keys,g)
    add_facts(g,rows)
    linked=[k for k in keys if k not in g['docs']]
    if owner and not linked and not rows:
        raise ValueError('材料已关联，没有可提交的变更')
    g['docs'].extend(linked)
    diff=[['+','来源',d['name']] for d in docs if d['id'] in linked]
    diff.extend([['+','实例',str(len(g['instances'])-old[0])],['+','关系',str(len(g['edges'])-old[1])]])
    return publish(db,info,g,'材料更新' if owner else '从材料构建',diff)


def edit(db, body):
    info,g=published(db,body['owner'])
    check_version(info,body['version'])
    kind=body['operation']
    if kind=='rollback':
        previous,g=published(db,info['id'],body['target'])
        title=f"回退至 v{previous['version']}"
    elif kind=='rename':
        matches=[n for n in g['instances'] if n['name']==body['old']]
        name=body['name'].strip()
        if len(matches)!=1 or not name or len(name)>80 or any(n['name']==name for n in g['instances']):
            raise ValueError('请确认原实例唯一，且新名称未被使用')
        matches[0]['name']=name
        title=f"{body['old']} → {name}"
    elif kind in ('delete-node','delete-edge','merge','property'):
        from .instance_edits import apply
        title=apply(g,body)
    elif kind=='unlink':
        d=document(db,body['doc'])
        if d['id'] not in g['docs']:
            raise ValueError('文件未关联该本体')
        g['docs'].remove(d['id'])
        ids={c['id'] for c in d['chunks']}
        for e in g['edges'][:]:
            if ids.intersection(e.get('chunks', [])):
                e['chunks']=[c for c in e['chunks'] if c not in ids]
                if not e['chunks']:
                    g['edges'].remove(e)
        for record in g['instances']+g['concepts']+g['schema']:
            if 'chunks' in record:
                record['chunks']=[k for k in record['chunks'] if k not in ids]
            for key,refs in list(record.get('propChunks',{}).items()):
                remaining=[k for k in refs if k not in ids]
                if remaining:
                    record['propChunks'][key]=remaining
                else:
                    record['propChunks'].pop(key)
                    record.get('props',{}).pop(key,None)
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
        g.update(concepts=cs,schema=edges)
        title=body.get('note') or '手动编辑本体结构'
    else:
        raise ValueError('未知版本操作')
    return publish(db,info,g,title,body.get('diff') or [['~','本体',title]])
