"""Join rule decisions to exact passages inside the same evidence snapshot as RRF."""
from . import evidence, policy_query


def apply(db, question, snapshots, answer):
    nodes = []
    originals = {}
    unavailable = set()
    hits = {(r['owner'], r['chunk']): r for r in answer['results']}
    for owner, (_, graph) in snapshots.items():
        if not graph.get('policies'):
            continue
        visible = {c['id']: (key, c.get('quote') or c.get('text', ''))
                   for key in graph['docs'] for c in evidence.chunks(db, graph, key)}
        for rule in graph['policies']:
            chunk = rule['chunk']
            nodes.append(dict(rule, owner=owner))
            if chunk not in visible or rule['quote'] not in visible[chunk][1]:
                unavailable.add((owner, chunk))
            else:
                originals[owner, chunk] = visible[chunk][0]
    if not nodes:
        return answer
    # Similarity only orders equivalent sources. It cannot outrank the date,
    # jurisdiction or authorization checks or hide a necessary parent clause.
    rank = {key: i for i, key in enumerate(hits)}
    nodes.sort(key=lambda r: rank.get((r['owner'], r['chunk']), len(rank)))
    decision = policy_query.resolve(question, nodes)
    if decision and unavailable:
        # Dropping a missing successor would silently reactivate its predecessor.
        # Never expose an inaccessible quote or an inferred older value.
        decision = dict(status='unsupported', choices=[], context={}, period=None, citations=[],
                        message='当前版本有条款原文缺失或已变化，请重新核对来源后再判定。')
    if decision is None:
        # Unsupported phrasings must not let a nearby rule bypass applicability.
        if not hits.keys() & (originals.keys() | unavailable):
            return answer
        blocked = originals.keys() | unavailable
        ordinary = [r for r in answer['results'] if (r['owner'], r['chunk']) not in blocked]
        fields = [f for f in answer['fields'] if not any((f['owner'], k) in blocked for k in f.get('chunks', []))]
        if ordinary or fields:
            return dict(answer, results=ordinary, fields=fields, summary='')
        decision = dict(status='clarify', choices=[], context={}, period=None, citations=[],
                        message='请明确要核对的业务和口径，当前无法判定适用条款。')
    rows = []
    for rule in decision['citations']:
        key = rule['owner'], rule['chunk']
        prior = hits.get(key, {})
        trace = dict(prior.get('retrieval', {}), policy=rule['code'])
        rows.append(dict(owner=rule['owner'], chunk=rule['chunk'], doc=originals[key],
                         excerpt=rule['quote'], path=None, labels=[], relations=[], mode='适用条款',
                         retrieval=trace))
    paragraphs = policy_query.sections(decision)
    decision.pop('citations')
    return dict(answer, policyDecision=decision, results=rows, fields=[], summary='', sections=paragraphs)
