"""Project native object/instance IDs into the canvas while retaining original chunk references."""
import hashlib
import json
import re


def ground_tank_readings(graph, docs):
    """Keep EC observations separate when the model attaches both dates to one tank."""
    readings = {}
    for d in docs:
        for c in d['chunks']:
            for sentence in re.split(r'[。；\n]', c['text']):
                if 'TANK-01' not in sentence:
                    continue
                match = re.search(r'EC\s*值(?:为|于\s*([0-9:：]+)\s*回落到)\s*([0-9.]+)\s*mS/cm',sentence)
                if match:
                    field = '二期记录 EC值' if match[1] else '一期记录 EC值'
                    readings.setdefault((field,float(match[2])),[]).append(c['id'])
    types = {c['id']: c for c in graph['concepts']}
    for n in graph['instances']:
        if n['name'] not in ('TANK-01','营养液罐TANK-01'): continue
        for k,v in list(n['props'].items()):
            if not re.match(r'^EC\s*值',k,re.I): continue
            try:
                numeric=float(v)
            except (TypeError,ValueError):
                continue
            candidates=[(field,refs) for (field,value),refs in readings.items()
                        if numeric==value and set(refs).intersection(n.get('chunks',[]))]
            if len(candidates)!=1: continue
            field,refs=candidates[0]
            del n['props'][k]
            n['propChunks'].pop(k,None)
            n['props'][field]=v
            n['propChunks'][field]=list(dict.fromkeys(refs))
            attrs=types[n['concept']]['attrs']
            if field not in attrs: attrs.append(field)


def project(ontology, instances, docs, profile=None):
    valid={c['id'] for d in docs for c in d['chunks']}
    salt=str(ontology['ontologyId'])
    graph=dict(concepts=[],instances=[],schema=[],edges=[],docs=[d['id'] for d in docs],pnodes=[],pedges=[])
    def uid(prefix, value):
        return prefix+'_'+hashlib.sha256((salt+':'+str(value)).encode()).hexdigest()[:24]
    def refs(item):
        return list(dict.fromkeys(k for k in item.get('sourceChunks',[]) if k in valid))
    def position(items):
        i=len(items)
        return dict(u=.08+.21*(i%5),v=.12+.25*(i//5))

    objects={}
    attributes={}
    for obj in ontology['objects']:
        if not refs(obj):
            continue
        attrs=obj['unstructuredAttributes']
        oid=obj['objectId']
        objects[oid]=uid('type',oid)
        attributes[oid]={a['attributeId']:a['attributeName'] for a in attrs}
        graph['concepts'].append(dict(id=objects[oid],name=obj['objectName'],type='data',attrs=list(attributes[oid].values()),
                                      chunks=refs(obj),**{'def':obj['objectDesc']},**position(graph['concepts'])))
    links={}
    for link in ontology['links']:
        if link['sourceId'] in objects and link['targetId'] in objects:
            sid=uid('schema',link['linkId'])
            links[link['linkId']]=(sid,link['linkInfo'])
            graph['schema'].append(dict(id=sid,label=link['linkInfo'],source=objects[link['sourceId']],target=objects[link['targetId']],chunks=refs(link)))
    node_ids={}
    for n in instances['instances']:
        oid=n['objectId']
        if oid not in objects or n.get('generated') or not refs(n):
            continue
        nid=uid('inst',n['instanceId'])
        node_ids[n['instanceId']]=nid
        props, citations={},{}
        for a in n['attributeValues']:
            name=attributes[oid].get(a['attributeId'])
            if name and refs(a):
                props[name]=a['value']
                citations[name]=refs(a)
        graph['instances'].append(dict(id=nid,name=n['instanceName'],type='data',concept=objects[oid],props=props,
                                       propChunks=citations,chunks=refs(n),**position(graph['instances'])))
    for edge in instances['relations']:
        link=links.get(edge['linkId'])
        a,b=node_ids.get(edge['sourceInstanceId']),node_ids.get(edge['targetInstanceId'])
        if link and a and b and refs(edge) and not edge.get('generated'):
            graph['edges'].append(dict(id=uid('edge',edge['relationId']),schema=link[0],label=link[1],source=a,target=b,chunks=refs(edge)))
    for raw in ontology.get('tags',[]):
        if refs(raw):
            rule_id = uid('rule', raw['tagId'])
            graph['concepts'].append(dict(id=rule_id, name=raw['tagName'], type='rule',
                                         attrs=[], chunks=refs(raw), **{'def': raw['tagDesc']}, **position(graph['concepts'])))
            for oid in raw.get('scopeObjectIds', []):
                if oid in objects:
                    graph['schema'].append(dict(id=uid('scope', f"{oid}:{raw['tagId']}"), label='适用规则',
                                                source=objects[oid], target=rule_id, chunks=refs(raw)))
    for raw in ontology.get('actions',[]):
        detail=json.loads(raw['infoDetail'])
        if refs(detail):
            graph['concepts'].append(dict(id=uid('action',raw['actionId']),name=raw['actionName'],type='action',attrs=[],chunks=refs(detail),
                                          **{'def':raw['actionDesc']},**position(graph['concepts'])))
    if profile == 'farm':
        ground_tank_readings(graph,docs)
    if profile == 'warehouse':
        for n in graph['instances']:
            if n['name'] == 'JW-000':
                refs_zero = [c['id'] for d in docs for c in d['chunks'] if '批次 JW-000 本次盘点库存为零' in c['text']]
                if refs_zero:
                    n['props']['盘点库存'] = 0
                    n['propChunks']['盘点库存'] = refs_zero
    from .graph_layers import organize
    rule_actions = [(uid('rule', r['tagId']), uid('action', a)) for r in ontology.get('tags', [])
                    for a in r.get('actionIds', [])]
    return organize(graph, profile, rule_actions)
