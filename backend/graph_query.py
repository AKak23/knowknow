"""Resolve directional questions against actual graph edges and version-bound citations."""
import re
from collections import defaultdict, deque


def grounded_routes(nodes, edges, question, anchors, chunks):
    outgoing, incoming = defaultdict(list), defaultdict(list)
    for edge in edges:
        outgoing[edge['source']].append(edge)
        incoming[edge['target']].append(edge)
    results = []
    def emit(chain, title):
        ns=[chain[0]['source']]+[e['target'] for e in chain]
        for k in chain[-1].get('chunks',[]):
            if k in chunks:
                results.append((k,ns,[e['id'] for e in chain],title))
    def walk(anchor, labels):
        queue=deque([(anchor,[])])
        seen={anchor}
        while queue:
            node,chain=queue.popleft()
            yield node,chain
            for e in outgoing[node]:
                if e['label'] in labels and e['target'] not in seen:
                    seen.add(e['target'])
                    queue.append((e['target'],chain+[e]))
    mode=''
    for anchor in anchors:
        # A name such as “蓝杉平台” must not turn a field lookup into a
        # platform dependency query. Match the intent outside the entity.
        intent=question.replace(nodes[anchor]['name'],'')
        if any(k in intent for k in nodes[anchor].get('props',{})) or '属性' in intent:
            continue
        custom = [e for e in outgoing[anchor] if len(e['label'])>=2 and e['label'] in intent
                  and e['label'] not in {'后续','包含','依赖','使用','调用'}]
        if re.search('条件|前置|满足|判定',intent):
            mode='前置条件'
            actions=dict.fromkeys([anchor]+[e['target'] for e in outgoing[anchor] if nodes[e['target']]['type']=='action'])
            for action in actions:
                for e in incoming[action]:
                    if nodes[e['source']]['type']=='rule':
                        emit([e],mode)
        elif re.search('影响|后续|下游',intent):
            mode='下游影响'
            starts = [anchor] if nodes[anchor]['type']=='step' else [e['source'] for e in incoming[anchor] if nodes[e['source']]['type']=='step']
            for start in starts:
                for node,chain in walk(start,{'后续'}):
                    if chain:
                        emit(chain,mode)
                        for e in outgoing[node]:
                            if e['label'] in ('依赖','使用'):
                                emit(chain+[e],mode)
        elif custom:
            mode='指定关系'
            for e in custom:
                emit([e],mode)
        elif re.search(r'(?:谁|哪些[^？?]{0,8})(?:依赖|使用|调用)',intent) or (
                nodes[anchor]['type']=='system' and re.search('支撑|环节',intent)):
            mode='反向查询'
            for e in incoming[anchor]:
                if e['label'] in ('依赖','使用','调用') and (
                        e['label'] in question or not re.search('依赖|使用|调用',question)):
                    emit([e],mode)
        elif re.search('流程|经过|环节|依赖|系统|调用|使用|平台|步骤',intent):
            mode='依赖路径'
            # For a specific verb keep direction and relation distinct. A process
            # overview may still follow all dependencies of the contained steps.
            labels = {'依赖','使用','调用'}
            requested = {label for label in labels if label in question}
            if requested and nodes[anchor]['type']!='scenario':
                labels = requested
            for node,chain in walk(anchor,{'包含','后续'} if nodes[anchor]['type']=='scenario' else set()):
                for e in outgoing[node]:
                    if e['label'] in labels:
                        emit(chain+[e],mode)
    return mode, results
