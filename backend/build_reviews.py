"""Build-review application service. Every decision runs in one caller-owned transaction."""
import json
from dataclasses import asdict
from .human_review import ReviewProvider

from . import policy_rules, chat_updates, evidence, model_changes, ontology, retrieval, review_store, store


def base_snapshot(db, spec):
    if not spec.get('owner'):
        return None
    owner = spec['owner']
    info, graph = store.published(db, owner)
    store.check_version(info, spec['version'])
    head = chat_updates.active(db, spec['chat'], owner) if spec.get('chat') else None
    if (head['id'] if head else None) != spec.get('previous'):
        raise store.Conflict('试用版本已变化，请重新核对提案')
    if head:
        store.check_version(info, head['base'])
        review_store.verify_trial(db, head['id'])
        graph = json.loads(head['graph'])
    return info, graph


def material_preview(path, body):
    """Extract outside the write lock, then recheck all inputs before staging."""
    if body.get('previous') and not (body.get('owner') and body.get('chat')):
        raise ValueError('会话试用必须指定原会话与目标本体')
    if body.get('serviceJob'):
        raise ValueError('请从构建任务打开核对结果')
    keys = list(dict.fromkeys(body['docs']))
    if not keys:
        raise ValueError('请至少选择一份材料')
    spec = {k: body[k] for k in ('owner','version','previous','chat','turn','name','note','template','mode') if k in body}
    spec.update(docs=keys, target=spec.get('owner') or ontology.ident('o'))
    job = 'material:'+body['requestId'] if body.get('requestId') else None
    with store.connection(path) as db:
        prior = existing(db, job, spec)
        if prior:
            return prior
        base = base_snapshot(db, spec)
        docs = [store.document(db, key) for key in keys]
        context = evidence.context(db, spec['target'], keys + (base[1]['docs'] if base else []))
    clauses = list(policy_rules.candidates(docs))
    if base and body.get('mode') != 'local':
        facts, source = model_changes.extract(docs, base[1])
    else:
        facts, source = ontology.candidates(docs), 'local'
    # A generic triple from the same clause must not bypass applicability checks.
    if clauses:
        quotes = {}
        for clause in clauses:
            quotes.setdefault(clause['chunk'], []).append(clause['quote'])
        facts = [f for f in facts if not any(f['a'] in quote and f.get('b', '') in quote
                                              for quote in quotes.get(f['chunk'], []))]
        facts.extend(clauses)
    with store.connection(path, True) as db:
        prior = existing(db, job, spec)
        if prior:
            return prior
        base = base_snapshot(db, spec)
        evidence.verify(db, spec['target'], context)
        title = base[0]['name'] if base else spec['name'].strip()
        if not 1 <= len(title) <= 80:
            raise ValueError('请输入 1–80 字的本体名称')
        payload = dict(spec=spec, facts=facts, source=source, context=context)
        duplicate = base and ontology.already_applied(db, base[1], docs, facts, context)
        key = review_store.create(db, spec['target'], title, base[0]['version'] if base else 0, payload,
                                  job=job, status='NO_CHANGE' if duplicate else 'PENDING')
        return BuildReviews(db).detail(key)[1]


def existing(db, job, spec):
    if job:
        row = db.execute('SELECT id,payload FROM build_reviews WHERE job=?', (job,)).fetchone()
        if row:
            prior = json.loads(row['payload'])['spec']
            if dict(spec, target=prior['target']) != prior:
                raise store.Conflict('构建请求已用于另一批材料')
            return BuildReviews(db).detail(row['id'])[1]


def stage_graph(db, job, info, graph, title, diff, source, *, operation=None, origin=None):
    """Adapter for builders returning an indivisible graph instead of selectable facts."""
    evidence.freeze(db, graph)
    # All native, service and fallback builds use the same evidence adapter.
    graph.pop('policies', None)
    docs = [dict(chunks=evidence.chunks(db, graph, key)) for key in graph['docs']]
    policy_rules.attach(graph, policy_rules.candidates(docs))
    spec = dict(target=info['id'], docs=graph['docs'], name=info['name'], **(origin or {}))
    payload = dict(spec=spec, source=source, context=evidence.context(db, info['id'], graph['docs']),
                   snapshot=[info,graph,title,diff], operation=operation)
    key = review_store.create(db, info['id'], info['name'], 0, payload, job=job)
    return dict(status='PENDING_REVIEW', stage='构建完成，待核对', proposal=key, source=source)


def graph_lines(graph):
    names = {n['id']: n['name'] for n in graph['concepts'] + graph['instances']}
    rows = [dict(text=policy_rules.describe(r) + ' · ' + r.get('value', '暂缓'),
                 chunks=[r['chunk']]) for r in graph.get('policies', [])]
    for n in graph['concepts'] + graph['instances']:
        props = '、'.join(f'{k}={v}' for k,v in n.get('props', {}).items())
        detail = ' · '.join(filter(None, [n.get('def'), '、'.join(n.get('attrs', [])), props]))
        rows.append(dict(text=n['name'] + (' · '+detail if detail else ''), chunks=n.get('chunks', [])))
    for e in graph['schema'] + graph['edges']:
        rows.append(dict(text=' → '.join([names[e['source']],e['label'],names[e['target']]]),
                         chunks=e.get('chunks', [])))
    return rows


class BuildReviews(ReviewProvider):
    """ReviewProvider implementation for material and complete-graph candidates."""
    kind = 'build'

    def __init__(self, db):
        self.db = db

    def list_items(self, *, subject_id=None, status=None, cursor=None, limit=50):
        return review_store.items(self.db, subject_id, status, cursor=cursor, limit=limit)

    def detail(self, item_id):
        row = review_store.get(self.db, item_id)
        payload = row['payload']
        spec = payload['spec']
        context = payload['context']
        projects = context['assigned']
        if projects is None:
            projects = sorted({p for source in context['sources'].values() for p in source['projects']})
        result = dict(proposal=item_id, revision=row['revision'], status=row['status'], owner=row['owner'],
                      name=row['title'], base=row['base'], source=payload['source'], docs=spec['docs'],
                      projects=projects, facts=payload.get('facts', []), chat=spec.get('chat'), turn=spec.get('turn'),
                      previous=spec.get('previous'), result=row['result'], parent=payload.get('parent'))
        if row['status']=='DEFERRED':
            event = self.db.execute('SELECT details FROM review_events WHERE review=? ORDER BY revision DESC LIMIT 1',
                                    (item_id,)).fetchone()
            result['reason'] = json.loads(event[0]).get('reason',payload.get('reason',''))
        if 'snapshot' in payload:
            graph = payload['snapshot'][1]
            result.update(lines=graph_lines(graph), instances=len(graph['instances']), relations=len(graph['edges']))
        if row['base']:
            current = self.db.execute('SELECT MAX(v) FROM versions WHERE owner=?', (row['owner'],)).fetchone()[0]
            result['current'] = current
        if 'snapshot' in payload:
            rules = graph.get('policies', [])
        elif any('policy' in f for f in result['facts']):
            rules = []
            if row['base'] and result['current']:
                _, current_graph = store.published(self.db, row['owner'])
                rules = list(current_graph.get('policies', []))
                if spec.get('previous'):
                    head = chat_updates.active(self.db, spec['chat'], row['owner'])
                    if head and head['id'] == spec['previous']:
                        rules = json.loads(head['graph']).get('policies', [])
            policy_rules.attach(dict(policies=rules), result['facts'])
        else:
            rules = []
        if rules:
            by_chunk = {}
            for rule in rules:
                by_chunk.setdefault(rule['chunk'], []).append(rule)
            result['policyCoverage'] = []
            for key in spec['docs']:
                source = self.db.execute('SELECT data FROM docs WHERE id=?', (key,)).fetchone()
                items = [r for c in json.loads(source[0])['chunks'] for r in by_chunk.get(c['id'], [])] if source else []
                result['policyCoverage'].append(dict(doc=key, extracted=sum('error' not in r for r in items),
                                                      unresolved=sum('error' in r for r in items)))
            result['policyWarnings'] = policy_rules.problems(rules)
        if row['status']=='NO_CHANGE':
            result['facts'] = []
        return review_store.item(row), result

    def checked(self, key, revision, details):
        row = review_store.get(self.db, key)
        if type(revision) is not int or row['revision'] != revision or row['status'] not in ('PENDING','DEFERRED'):
            raise store.Conflict('该提案已处理或已更新，请重新打开核对记录')
        if (details.get('owner', row['owner']) != row['owner'] or
                details.get('version', row['base']) != row['base'] or
                ('docs' in details and details['docs'] != row['payload']['spec']['docs'])):
            raise store.Conflict('核对目标不匹配')
        return row

    def compile(self, row, details):
        if row['status'] != 'PENDING':
            raise store.Conflict('请先恢复并重新核对暂缓项')
        payload = row['payload']
        spec = payload['spec']
        evidence.verify(self.db, row['owner'], payload['context'])
        base = base_snapshot(self.db, spec)
        if 'snapshot' in payload:
            if details.get('selected'):
                raise ValueError('此构建结果需整体核对')
            policy_rules.validate(payload['snapshot'][1])
            return payload['snapshot']
        if payload['facts'] and 'selected' not in details:
            raise ValueError('请确认所选变更')
        if base:
            evidence.freeze(self.db, base[1])
            original = store.dumps(base[1])
        output = ontology.compile_material(self.db, spec, payload['facts'], details.get('selected', []),
                                           base=base, restricted=bool(payload.get('parent')))
        if base and store.dumps(output[1]) == original:
            raise store.Conflict('本次没有需要发布的变更')
        return output

    def trial(self, details):
        row = self.checked(details['proposal'], details['revision'], details)
        info, graph, _, _ = self.compile(row, details)
        owner = info['id']
        return retrieval.query(self.db, dict(scopes=[owner], question=details['question'],
                                           project=evidence.project_for_request(self.db, details)), {owner:(info,graph)})

    def decide(self, item_id, *, revision, action, details=None):
        self._apply(item_id, revision, action, details or {})
        return review_store.item(review_store.get(self.db, item_id))

    def _apply(self, item_id, revision, action, details):
        db = self.db
        row = self.checked(item_id, revision, details)
        payload = row['payload']
        spec = payload['spec']
        if action in ('discard','defer'):
            status = 'DISCARDED' if action == 'discard' else 'DEFERRED'
            review_store.transition(db, row, status, action, dict(reason=details.get('reason','')))
            return
        if action == 'recheck':
            if spec.get('previous'):
                # A deferred update can be resumed without its original chat. Only
                # the candidate facts are rechecked, never adopt a lost private graph.
                if chat_updates.active(db, spec['chat'], row['owner']):
                    raise store.Conflict('请先保存或结束原会话试用，再按正式版本重新核对')
                spec.pop('previous')
            keys = spec['docs']
            if row['base']:
                info, graph = store.published(db, row['owner'])
                keys = keys + graph['docs']
                row['base'] = spec['version'] = info['version']
                row['title'] = info['name']
            context = evidence.context(db, row['owner'], keys)
            for key in spec['docs']:
                if context['sources'][key]['digest'] != payload['context']['sources'][key]['digest']:
                    raise store.Conflict('来源内容已变化，请重新构建')
            payload['context'] = context
            review_store.transition(db, row, 'PENDING', action, dict(base=row['base']))
            return
        if action not in ('publish','local'):
            raise ValueError('未知核对操作')
        info, graph, title, diff = self.compile(row, details)
        selected = details.get('selected', [])
        audit = dict(selected=selected, base=row['base'], chat=spec.get('chat'))
        remaining = []
        if details.get('deferRest'):
            chosen = set(selected)
            remaining = [f for i,f in enumerate(payload.get('facts', [])) if i not in chosen]
            if not remaining or action != 'publish':
                raise ValueError('请在部分发布时选择待暂缓的变更')
        if action == 'local':
            if not row['base'] or not spec.get('chat') or details.get('chat') != spec['chat']:
                raise store.Conflict('只能在发起增量的会话中试用')
            result = chat_updates.save_trial(db, spec['chat'], info, graph, spec.get('previous'))
            review_store.transition(db, row, 'TRIAL', action, audit, trial=result['id'], result=result)
            return
        result = store.publish(db, info, graph, title, diff, operation=payload.get('operation'))
        if spec.get('previous'):
            db.execute('UPDATE chat_edits SET active=0 WHERE id=?', (spec['previous'],))
            review_store.move_trial(db, spec['previous'], published=result)
        if remaining:
            rest = dict(owner=info['id'], version=result['version'], target=info['id'], docs=spec['docs'])
            pending = dict(spec=rest, facts=remaining, source=payload['source'], parent=item_id,
                           reason=str(details.get('reason',''))[:300],
                           context=evidence.context(db, info['id'], graph['docs'] + rest['docs']))
            audit['deferred'] = review_store.create(db, info['id'], info['name'], result['version'],
                                                    pending, status='DEFERRED')
        audit['version'] = result['version']
        review_store.transition(db, row, 'PUBLISHED', action, audit, result=result)


def decide(db, data):
    provider = BuildReviews(db)
    item = provider.decide(data['proposal'], revision=data['revision'], action=data['action'], details=data)
    if data['action'] == 'recheck':
        return provider.detail(item.id)[1]
    if item.status in ('PUBLISHED', 'TRIAL'):
        return review_store.get(db, item.id)['result']
    return dict(status=item.status, proposal=item.id)


def listing(db, data):
    items, cursor = BuildReviews(db).list_items(subject_id=data.get('owner'), status=data.get('status'),
                                               cursor=data.get('cursor'), limit=data.get('limit', 50))
    return dict(items=[asdict(item) for item in items], cursor=cursor)
