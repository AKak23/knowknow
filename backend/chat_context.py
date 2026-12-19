"""Resolve short follow-ups within one chat and one set of graph versions."""
import json
import re

from . import evidence, policy_query, retrieval, store


REFERENCE = re.compile(r'它(?:们)?|上述|上(?:一|面)(?:条|轮|个|项|的)?|刚才|前者|后者|这些|其中|^那|继续|具体(?:呢|点|说|说明)|详细(?:点|说明|说)|(?:用|按|整理成|做成).{0,5}表格|呢[？?]?$')


def prepare(db, request, private):
    question = request['question'].strip()
    if not request.get('chat') or not question or len(question) > 3000:
        return question, []
    row = db.execute("SELECT data FROM records WHERE kind='chat' AND id=?", (request['chat'],)).fetchone()
    if not row:
        return question, []
    scopes = request['scopes']
    graphs = [private.get(owner) or store.published(db, owner) for owner in scopes]
    project = evidence.project_for_request(db, request)
    if project:
        docs = store.project_documents(db, project)
        graphs = [evidence.project_snapshot(db, k, snap, project, docs) for k, snap in zip(scopes, graphs)]
    stamp = evidence.scope_stamp(project, graphs)
    versions = {owner: info['version'] for owner, (info, _) in zip(scopes, graphs)}
    dataset = '+'.join(request.get('drafts', {}).get(owner, owner) for owner in scopes)
    history = []
    last_answer = {}
    for turn in reversed(json.loads(row[0]).get('turns', [])):
        answer = turn.get('answer')
        if not answer:
            continue
        if answer.get('project') != project or answer.get('scopeStamp') != stamp:
            break
        if turn.get('ds') != dataset or answer.get('versions') != versions:
            break
        if not history:
            last_answer = answer
        reply = ' '.join(c['text'] for c in (answer.get('sections') or answer.get('claims', [])) if isinstance(c.get('text'), str))
        if not reply:
            fields = '；'.join(f"{f['name']} {f['key']} {f['value']}" for f in answer.get('fields', [])[:3])
            reply = answer.get('summary') or fields or ' '.join(r.get('excerpt','') for r in answer.get('results', [])[:2])
        history.append({'question': turn['q'][:360], 'answer': reply[:600]})
        if len(history) == 3:
            break
    history.reverse()
    if last_answer.get('metric') and re.search('可装|全部需求|环比|上月|本月|同比', question) and '交付率' not in question:
        prior = last_answer.get('contextQuery') or history[-1]['question']
        return (prior+' '+question)[-3000:], history
    decision = last_answer.get('policyDecision')
    if isinstance(decision, dict) and isinstance(decision.get('context'), dict):
        expanded = policy_query.follow_up(question, decision['context'], graphs)
        return (expanded if expanded and len(expanded) <= 3000 else question), history
    if not history or not REFERENCE.search(question):
        return question, history

    # An explicit current graph entity takes precedence over a pronoun.
    nodes = [n for _, graph in graphs for n in graph['instances'] + graph['concepts']]
    if any(retrieval.mentions(n, question) for n in nodes):
        return question, history
    previous = last_answer.get('contextQuery') or history[-1]['question']
    names = list(dict.fromkeys(r['labels'][-1] for r in last_answer.get('results', []) if r.get('labels')))
    if '它' in question and len(names) == 1:
        expanded = re.sub('它们?', lambda _: names[0], question)
        return (expanded if len(expanded) <= 3000 else question), history
    subjects = [n['name'] for n in nodes if retrieval.mentions(n, previous)]
    topic = '、'.join(dict.fromkeys(subjects))[:300] or previous
    expanded = f'{topic} {question}'
    return (expanded if len(expanded) <= 3000 else question), history
