"""Join rule decisions to exact passages inside the same evidence snapshot as RRF."""
from . import evidence, policy_query, policy_rules


def unresolved_notices(decision, visible, reviewed):
    """Earlier versions may contain the notice as searchable text only."""
    slots = decision['context']
    regions = slots.get('region', [])
    if '起费时间' not in slots.get('topic', []) or (slots.get('group') and not regions):
        return []
    pending = []
    for (owner, chunk), (_, text) in visible.items():
        if (owner, chunk) in reviewed:
            continue
        places = policy_rules.notice_regions(text)
        if not places or (regions and not set(regions).intersection(places)):
            continue
        quote, rule = policy_rules.local_notice(text, places)
        if not rule.get('error'):
            if any(slots.get(k) and rule[k] not in slots[k] for k in ('service', 'audience')):
                continue
            if decision.get('period') and decision['period'][1] < rule['start']:
                continue
        pending.append(dict(owner=owner, chunk=chunk, quote=quote, code='待核实通知'+chunk))
    return pending


def apply(db, question, snapshots, answer):
    if not any(g.get('policies') for _,g in snapshots.values()):
        return answer
    nodes = []
    originals = {}
    unavailable = set()
    passages = {}
    hits = {(r['owner'], r['chunk']): r for r in answer['results']}
    for owner, (_, graph) in snapshots.items():
        visible = {c['id']: (key, c.get('quote') or c.get('text', ''))
                   for key in graph['docs'] for c in evidence.chunks(db, graph, key)}
        passages.update({(owner,k): v for k,v in visible.items()})
        for rule in graph.get('policies', []):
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
    if decision and decision['status'] in ('resolved', 'clarify'):
        pending = unresolved_notices(decision, passages, originals)
        if pending:
            known = '、'.join(dict.fromkeys(c['value'] for c in decision['choices'] if c['level']=='group'))
            prefix = '集团通则记载的起费时间为'+known+'。' if known else ''
            decision.update(status='clarify', choices=[], citations=decision['citations']+pending,
                            message=prefix+'另有地方补充通知尚未核实，暂不能判定当地口径。请在本体管理中补充并核对条款。')
            for item in pending:
                key = item['owner'],item['chunk']
                originals[key] = passages[key][0]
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
