"""Render the upstream ID-based ontology without reclassifying its domain facts."""
from collections import Counter, defaultdict
from hashlib import sha256
import json
from math import ceil, sqrt


def layout(items):
    columns = max(3, ceil(sqrt(len(items) * 1.8)))
    rows = max(1, ceil(len(items) / columns))
    for index, item in enumerate(items):
        item.update(u=(index % columns + .5) / columns, v=(index // columns + .5) / rows)


def project(ontology, instances, docs):
    valid = {c['id'] for d in docs for c in d['chunks']}
    graph = dict(concepts=[], instances=[], schema=[], edges=[], docs=[d['id'] for d in docs],
                 pnodes=[], pedges=[], nativeLayout=True)

    def uid(kind, native_id):
        value = f"{ontology['ontologyId']}:{native_id}"
        return kind + '_' + sha256(value.encode()).hexdigest()[:24]

    def refs(record):
        return list(dict.fromkeys(k for k in record.get('sourceChunks', []) if k in valid))

    def concept(key, name, description, kind, attrs, evidence):
        graph['concepts'].append(dict(id=key, name=name, type=kind, attrs=attrs, chunks=evidence,
                                      **{'def': description}))

    attributes = {}
    for obj in ontology['objects']:
        if not refs(obj):
            continue
        attrs = obj['unstructuredAttributes']
        counts = Counter(a['attributeName'] for a in attrs)
        # The UI uses attribute labels as keys. Distinguish namesakes by native ID.
        labels = {a['attributeId']: (a['attributeName'] if counts[a['attributeName']] == 1
                                    else f"{a['attributeName']} [{a['attributeId']}]") for a in attrs}
        oid = obj['objectId']
        attributes[oid] = labels
        concept(uid('type', oid), obj['objectName'], obj['objectDesc'], 'data', list(labels.values()), refs(obj))

    links = {}
    for link in ontology['links']:
        if link['sourceId'] not in attributes or link['targetId'] not in attributes:
            continue
        links[link['linkId']] = link
        graph['schema'].append(dict(id=uid('schema',link['linkId']), label=link['linkInfo'],
                                    source=uid('type',link['sourceId']), target=uid('type',link['targetId']),
                                    chunks=refs(link)))

    membership = {}
    for item in instances['instances']:
        oid = item['objectId']
        if oid not in attributes or item.get('generated') or not refs(item):
            continue
        membership[item['instanceId']] = oid
        observations = defaultdict(list)
        for attr in item['attributeValues']:
            name = attributes[oid].get(attr['attributeId'])
            if name and refs(attr):
                observations[name].append((attr['value'], refs(attr)))
        props, prop_chunks = {}, {}
        for name, values in observations.items():
            for i, (value, evidence) in enumerate(values, 1):
                label = name if len(values) == 1 else f'{name}（记录 {i}）'
                while label in props or (label != name and label in attributes[oid].values()):
                    label += '·'
                props[label], prop_chunks[label] = value, evidence
        graph['instances'].append(dict(id=uid('inst',item['instanceId']), name=item['instanceName'],
                                       type='data', concept=uid('type',oid), props=props,
                                       propChunks=prop_chunks, chunks=refs(item)))

    for edge in instances['relations']:
        a, b = edge['sourceInstanceId'], edge['targetInstanceId']
        link = links.get(edge['linkId'])
        if not link or a not in membership or b not in membership or edge.get('generated') or not refs(edge):
            continue
        if (membership[a], membership[b]) != (link['sourceId'], link['targetId']):
            raise ValueError('上游实例关系端点与概念关系不一致，请核查构建结果')
        graph['edges'].append(dict(id=uid('edge',edge['relationId']), schema=uid('schema',edge['linkId']),
                                   label=link['linkInfo'], source=uid('inst',a), target=uid('inst',b),
                                   chunks=refs(edge)))

    # Rules and actions are first-class upstream records. Their canvas categories
    # are presentation types, each kept separate from all upstream object types.
    rules = [(r, refs(r)) for r in ontology.get('tags', []) if refs(r)]
    actions = []
    for action in ontology.get('actions', []):
        evidence = refs(json.loads(action['infoDetail']))
        if evidence:
            actions.append((action, evidence))

    def definition(kind, key, name, description, evidence, scopes):
        graph['instances'].append(dict(id=uid(kind,key), name=name, type=kind,
                                       concept=uid('category',kind), props={'说明':description},
                                       propChunks={'说明':evidence}, chunks=evidence, scopeConcepts=scopes))

    scope_evidence = defaultdict(list)
    action_ids = {a['actionId'] for a, _ in actions}
    action_evidence = []
    for kind, name, records in [('rule','业务规则',rules), ('action','行动定义',actions)]:
        if records:
            evidence = list(dict.fromkeys(k for _, chunks in records for k in chunks))
            concept(uid('category',kind), name, '原文中的' + name, kind, ['说明'], evidence)
    for action, evidence in actions:
        definition('action', action['actionId'], action['actionName'], action['actionDesc'], evidence, [])
    for rule, evidence in rules:
        scopes = [oid for oid in rule.get('scopeObjectIds', []) if oid in attributes]
        definition('rule', rule['tagId'], rule['tagName'], rule['tagDesc'], evidence,
                   [uid('type',oid) for oid in scopes])
        for oid in scopes:
            scope_evidence[oid].extend(evidence)
        for aid in rule.get('actionIds', []):
            if aid in action_ids:
                action_evidence.extend(evidence)
                graph['edges'].append(dict(id=uid('requires',f"{rule['tagId']}:{aid}"),
                                           schema=uid('definition_link','requires'), label='要求行动',
                                           source=uid('rule',rule['tagId']), target=uid('action',aid), chunks=evidence))
    for oid, evidence in scope_evidence.items():
        graph['schema'].append(dict(id=uid('scope',oid), source=uid('type',oid), target=uid('category','rule'),
                                    label='适用规则', chunks=list(dict.fromkeys(evidence))))
    if action_evidence:
        graph['schema'].append(dict(id=uid('definition_link','requires'), source=uid('category','rule'),
                                    target=uid('category','action'), label='要求行动',
                                    chunks=list(dict.fromkeys(action_evidence))))
    layout(graph['concepts'])
    layout(graph['instances'])
    return graph
