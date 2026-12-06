"""Separate reusable types from named objects, normative rules and action definitions."""
from collections import defaultdict
from hashlib import sha256
from math import ceil, sqrt
import re

PROFILES = {
    frozenset(['ce24a114f59d32ef0f0613ee8418dbdd446ce052903e82d6a3fc9f5fe0e20560',
               '636dc21f9e6449ec6b9af5055f847872474b0e77fd31238c50d95008fca6987e']): 'farm',
    frozenset(['55824d3c5412bc948d8449a56900554e7f0ec20dded7fc1cdf6c99ceebe6b5bd',
               '8862b9f34626b3e281ecbff9e547c910464632b207447c858687b0e4ea1436ea']): 'warehouse',
}


def fingerprints(db, ids):
    result = []
    for key in ids:
        row = db.execute('SELECT original FROM docs WHERE id=?', (key,)).fetchone()
        if not row or row[0] is None:
            return []
        result.append(sha256(row[0]).hexdigest())
    return sorted(result)


def union(*items):
    return list(dict.fromkeys(x for group in items for x in group))


def layout(items):
    columns = max(3, ceil(sqrt(len(items) * 1.8)))
    rows = max(1, ceil(len(items) / columns))
    for i, item in enumerate(items):
        item.update(u=(i % columns + .5) / columns, v=(i // columns + .5) / rows)


def organize(g, profile, rule_actions):
    classes, instances, schema, edges = (g[k] for k in ('concepts','instances','schema','edges'))
    prefix = classes[0]['id'] if classes else 'empty'
    def key(label):
        return 'k_' + sha256((prefix + label).encode()).hexdigest()[:24]
    mapping = {}
    groups = {}
    aliases = {}
    if profile == 'warehouse':
        aliases = {name:'药品批次' for name in ('批次','库存为零批次','近效期批次','黄色预警批次','橙色预警批次','红色预警批次')}
        aliases.update({'退回工单':'工单','限发工单':'工单'})
    if profile == 'farm':
        aliases = {'土壤墒情传感器':'监测设备','环境传感器':'监测设备','虫情监测设备':'监测设备',
                   '病害监测记录':'监测记录','虫情监测记录':'监测记录'}
    def category(name, kind, definition, attrs, refs, preferred=None):
        if name not in groups:
            groups[name] = dict(id=preferred or key(name), name=name, type=kind, attrs=[], chunks=[], **{'def':definition})
        c = groups[name]
        c['attrs'] = union(c['attrs'],attrs)
        c['chunks'] = union(c['chunks'],refs)
        return c['id']
    scopes = defaultdict(list)
    for e in schema:
        if e['label']=='适用规则':
            scopes[e['target']].append(e['source'])
    by_id = {x['id']:x for x in classes}
    definition_ids = {}
    duplicates = {}
    for c in classes:
        if c['type'] in ('action','rule'):
            typ = c['type']
            name = '业务规则' if typ=='rule' else '行动定义'
            owner = category(name, typ, '业务规范中的条件与约束' if typ=='rule' else '规范要求采取的行动及步骤', ['说明'],c['chunks'])
            canonical = re.sub(r'（\d+）$', '', c['name']).split(',')[0]
            signature = (typ, canonical, c['def'])
            node = duplicates.get(signature)
            if node is None:
                node = dict(id=c['id'],name=canonical,type=typ,concept=owner,props={'说明':c['def']},
                            propChunks={'说明':c['chunks']},chunks=c['chunks'],scopeConcepts=[])
                duplicates[signature] = node
                instances.append(node)
            definition_ids[c['id']]=node['id']
            node['scopeConcepts'] = union(node['scopeConcepts'],scopes[c['id']])
            node['chunks']=union(node['chunks'],c['chunks'])
            node['propChunks']['说明']=node['chunks']
            mapping[c['id']]=owner
        else:
            name=aliases.get(c['name'],c['name'])
            desc=c['def'] if name==c['name'] else name+'的业务记录'
            mapping[c['id']]=category(name,c['type'],desc,c['attrs'],c['chunks'],key(name) if name in aliases.values() else c['id'])
    removed=set()
    for n in instances:
        old=by_id.get(n['concept'])
        if old:
            n['concept']=mapping[old['id']]
            if old['name'] in aliases and (profile=='farm' or aliases[old['name']]=='工单'):
                n['props']['类别']=old['name']
                n.setdefault('propChunks',{})['类别']=n['chunks']
                group=groups[aliases[old['name']]]
                group['attrs']=union(group['attrs'],['类别'])
        if 'scopeConcepts' in n:
            n['scopeConcepts']=union([mapping[k] for k in n['scopeConcepts'] if k in mapping])
        if profile=='warehouse' and n['name']=='工作台':
            removed.add(n['id'])
        if profile=='warehouse' and n['name']=='交接员':
            n['concept']=category('岗位','role','按照盘点台账核定预警等级的交接岗位',[],n['chunks'])
            n['type']='role'
        if profile=='warehouse' and n['name']=='追溯系统':
            n['concept']=category('信息系统','system','保存药品批号追溯记录的系统',[],n['chunks'])
            n['type']='system'
    if profile=='warehouse' and '药品批次' in groups and '工单' in groups:
        groups['药品批次']['def']='按批号识别的库存管理对象，记录库存、剩余有效期与预警等级。'
        groups['工单']['def']='针对具体批次登记的处置单据。'
    remap={}
    if profile=='farm':
        # Only merge these reviewed identifiers in these two exact source files.
        for token in ('TANK-01','FERT-01','T2026-01','HAR-20260910-A01','A01种植区'):
            matches=[n for n in instances if n['name']==token or
                     (n['name'].endswith(token) and n['name'] in ('营养液罐TANK-01','水肥一体机FERT-01','番茄批次T2026-01','采收批次HAR-20260910-A01'))]
            if len(matches)!=2 or matches[0]['concept']!=matches[1]['concept']: continue
            first,second=matches
            # A type descriptor is multi-valued when two source sections call
            # the same identified batch both a crop and a planting batch.
            conflicts={k for k in first['props'].keys() & second['props'].keys()
                       if first['props'][k] != second['props'][k]}
            if any(not k.endswith('类别') for k in conflicts): continue
            for k in conflicts:
                values=union(str(first['props'][k]).split('、'), str(second['props'][k]).split('、'))
                second['props'][k]='、'.join(values)
            first['aliases']=union(first.get('aliases',[]),second.get('aliases',[]),[token,second['name']])
            first['props'].update(second['props'])
            for k,v in second.get('propChunks',{}).items():
                first['propChunks'][k]=union(first['propChunks'].get(k,[]),v)
            first['chunks']=union(first['chunks'],second['chunks'])
            remap[second['id']]=first['id']
            removed.add(second['id'])
    instances[:]=[n for n in instances if n['id'] not in removed]
    nodes={n['id']:n for n in instances}
    schemas={}
    def schema_edge(a, label, b, refs):
        triple=(a,label,b)
        if triple not in schemas:
            schemas[triple]=dict(id=key(str(triple)),source=a,target=b,label=label,chunks=[])
        edge=schemas[triple]
        edge['chunks']=union(edge['chunks'],refs)
        return edge['id']
    def relation(a, label, b):
        if profile == 'farm':
            if label == '划分' and a == groups.get('智能温室',{}).get('id') and b == groups.get('种植区',{}).get('id'):
                label = '包含'
            if label == '关联' and a == groups.get('采收批次',{}).get('id') and b == groups.get('番茄种植批次',{}).get('id'):
                label = '来源于'
            if label == '控制' and a == groups.get('天敌投放批次',{}).get('id') and b == groups.get('监测记录',{}).get('id'):
                label = '依据记录'
        return label
    def reversed_feed(source, label, target):
        return (profile == 'farm' and label == '供液' and
                source == groups.get('水肥一体机', {}).get('id') and
                target == groups.get('营养液罐', {}).get('id'))
    for e in schema:
        source,target=by_id[e['source']]['name'],by_id[e['target']]['name']
        if profile=='warehouse' and (e['label']=='适用于' or (e['label']=='保留' and source=='组织')): continue
        if profile=='farm' and e['label']=='触发' and target=='滴灌阀': continue
        a,b = mapping[e['source']],mapping[e['target']]
        if reversed_feed(a,e['label'],b): a,b=b,a
        schema_edge(a,relation(a,e['label'],b),b,e.get('chunks',[]))
    for rule,action in rule_actions:
        a,b=definition_ids.get(rule),definition_ids.get(action)
        if a in nodes and b in nodes:
            edges.append(dict(id=key(a+b),source=a,target=b,label='要求行动',chunks=nodes[a]['chunks']))
    clean={}
    for e in edges:
        a,b=(remap.get(e[k],e[k]) for k in ('source','target'))
        if a not in nodes or b not in nodes: continue
        if profile=='farm' and e['label']=='触发' and '阀' in nodes[b]['name']: continue
        if reversed_feed(nodes[a]['concept'],e['label'],nodes[b]['concept']): a,b=b,a
        label=relation(nodes[a]['concept'],e['label'],nodes[b]['concept'])
        triple=(a,label,b)
        sid=schema_edge(nodes[a]['concept'],label,nodes[b]['concept'],e['chunks'])
        if triple not in clean: clean[triple]=dict(e,source=a,target=b,label=label,schema=sid)
        clean[triple]['chunks']=union(clean[triple]['chunks'],e['chunks'])
    classes[:]=groups.values()
    schema[:]=schemas.values()
    edges[:]=clean.values()
    for items in (classes,instances): layout(items)
    return g
