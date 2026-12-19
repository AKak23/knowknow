"""Load only reviewed demo data and serve same-screen, evidence-bound fallbacks."""
import gzip
import json
import re
import shutil
import tempfile
from functools import lru_cache
from hashlib import sha256

from . import evidence, retrieval, store


def fingerprints(db, ids):
    result = []
    for key in ids:
        row = db.execute('SELECT original FROM docs WHERE id=?', (key,)).fetchone()
        if not row or row[0] is None:
            return []
        result.append(sha256(row[0]).hexdigest())
    return sorted(result)


@lru_cache(maxsize=1)
def snapshot():
    with tempfile.NamedTemporaryFile(suffix='.sqlite3') as tmp:
        with gzip.open(store.ROOT / 'examples/演示快照.sqlite3.gz', 'rb') as src:
            shutil.copyfileobj(src, tmp)
        tmp.flush()
        with store.connection(tmp.name) as db:
            versions = [tuple(r) for r in db.execute("SELECT * FROM versions WHERE owner NOT IN ('o1','o2')")]
            docs = {k for row in versions for k in json.loads(row[3])['docs']}
            files = [tuple(db.execute('SELECT * FROM docs WHERE id=?',(k,)).fetchone()) for k in sorted(docs)]
            chats = [tuple(r) for r in db.execute("SELECT * FROM records WHERE kind='chat'")]
            signatures = {row[0]: fingerprints(db,json.loads(row[3])['docs']) for row in versions}
    return versions, files, chats, signatures


def install(path):
    versions, files, chats, _ = snapshot()
    with store.connection(path, True) as db:
        for row in files:
            if not db.execute("SELECT 1 FROM records WHERE kind='deleted-file' AND id=?",(row[0],)).fetchone():
                db.execute('INSERT OR IGNORE INTO docs VALUES(?,?,?)',row)
        for row in versions:
            if db.execute("SELECT 1 FROM records WHERE kind='deleted-ontology' AND id=?",(row[0],)).fetchone():
                continue
            db.execute('INSERT OR IGNORE INTO versions VALUES(?,?,?,?,?)',row)
        for row in chats:
            if not db.execute("SELECT 1 FROM records WHERE kind='deleted-chat' AND id=?",(row[1],)).fetchone():
                db.execute('INSERT OR IGNORE INTO records VALUES(?,?,?,?)',row)


def graph_version(db,owner):
    return db.execute("""SELECT MAX(v) FROM versions WHERE owner=?
                         AND COALESCE(json_extract(entry,'$.operation'),'')!='rename-ontology'""",(owner,)).fetchone()[0]


def reviewed(db, owner):
    for row in snapshot()[0]:
        if row[0] == owner:
            current = db.execute('SELECT info,graph FROM versions WHERE owner=? ORDER BY v DESC LIMIT 1',(owner,)).fetchone()
            if current and current[1]==row[3] and graph_version(db,owner)==row[1]:
                return json.loads(current[0])
    return None


def reference_owner(db, owner, info, graph):
    signatures = snapshot()[3]
    if owner in signatures:
        return owner if reviewed(db, owner) else None
    # Rebuilt demo material has fresh node and chunk IDs. Only the first
    # native publication is eligible; later edits require separate review.
    if info.get('engine') == 'evidence_first' and graph_version(db,owner) == 1:
        signature = fingerprints(db, graph['docs'])
        return next((oid for oid, value in signatures.items() if value == signature), None)
    return None


def sample_questions(db):
    questions = {}
    for row in snapshot()[2]:
        chat = json.loads(row[3])
        questions.setdefault(chat['scope'], []).extend(t['q'] for t in chat['turns'])
    result = {}
    for owner, in db.execute('SELECT DISTINCT owner FROM versions'):
        info, graph = store.published(db, owner)
        ref = reference_owner(db, owner, info, graph)
        if ref in questions:
            result[owner] = questions[ref]
    return result


@lru_cache(maxsize=1)
def broadband_template():
    """The curated scenario and its original file travel together in the demo snapshot."""
    for row in snapshot()[0]:
        info = json.loads(row[2])
        if info['name'] == '家庭宽带新装办理说明本体':
            graph = json.loads(row[3])
            doc_id, = graph['docs']
            source = next(json.loads(f[1]) for f in snapshot()[1] if f[0] == doc_id)
            return info,graph,source,snapshot()[3][row[0]][0]
    raise ValueError('家庭宽带演示模板缺失')


def broadband_business_template(db, version=None):
    if db.execute("SELECT 1 FROM versions WHERE owner='o1' LIMIT 1").fetchone():
        return store.published(db,'o1',version)
    info = next(o for o in store.SEED['ontologies'] if o['id']=='o1')
    return info,store.seed_graph('o1')


def stage_broadband(db, name, docs, version, scope=None, note='', snapshot=None, *, job=None, origin=None):
    from . import build_reviews
    from .ontology import ident
    template, graph = snapshot or broadband_business_template(db,version)
    uploaded = [store.document(db,key) for key in docs]
    scenarios = {n['id']:n['name'] for n in graph['instances'] if n['type']=='scenario'}
    if scope is not None:
        chosen = set(scope)
        if not chosen or not chosen.issubset(scenarios):
            raise ValueError('所选业务范围与模板版本不符')
        if chosen != set(scenarios):
            # Include supporting rules, systems and actions connected to the selected
            # scenarios, stopping at the boundaries of the other scenarios.
            excluded = set(scenarios)-chosen
            neighbors = {}
            for edge in graph['edges']+graph['pedges']:
                a,b = edge['source'],edge['target']
                if a not in excluded and b not in excluded:
                    neighbors.setdefault(a,set()).add(b)
                    neighbors.setdefault(b,set()).add(a)
            keep, pending = set(chosen), list(chosen)
            while pending:
                unseen = neighbors.get(pending.pop(),set())-keep
                keep.update(unseen)
                pending.extend(unseen)
            for layer in ('instances','pnodes'):
                graph[layer] = [n for n in graph[layer] if n['id'] in keep]
            for layer in ('edges','pedges'):
                graph[layer] = [e for e in graph[layer] if e['source'] in keep and e['target'] in keep]
    owner = ident('o')
    # Instance and edge IDs share a canvas namespace when two ontologies are compared.
    for layer in ('instances','pnodes'):
        for node in graph[layer]:
            node['id'] = owner+'_'+node['id']
    for layer in ('edges','pedges'):
        for edge in graph[layer]:
            for key in ('id','source','target'):
                edge[key] = owner+'_'+edge[key]
    # Template facts retain their original citations. Additional uploads are searchable sources.
    graph['docs'] = list(dict.fromkeys([*graph['docs'],*docs]))
    info = dict(template,id=owner,version=0,name=name,owner='本地用户')
    if scope is not None and set(scope)!=set(scenarios):
        info['desc'] = '业务范围：'+'、'.join(scenarios[key] for key in scope)
    if note:
        info['desc'] = (info.get('desc','')+'\n'+note).strip()
    if 'evidence' in graph:
        for d in uploaded:
            graph['evidence'].setdefault(d['id'], [c['id'] for c in d['chunks']])
    state = build_reviews.stage_graph(db, job, info, graph, '按家庭宽带业务模板构建',
                                      [['+','上传材料',d['name']] for d in uploaded], 'reviewed-fallback',
                                      operation='build-broadband', origin=origin)
    return dict(state, chunks=sum(len(d['chunks']) for d in uploaded), fixedBuild=True)


def build_backup(db, doc_ids):
    signature = fingerprints(db, doc_ids)
    for owner, expected in snapshot()[3].items():
        if signature and signature == expected:
            info = reviewed(db, owner)
            if info:
                return dict(status='COMPLETED',stage='使用已核验版本',ontology=info,
                            reused=True,chunks=sum(len(store.document(db,k)['chunks']) for k in doc_ids))
    return None


def question_key(question):
    return re.sub(r'\s+', '', question).rstrip('？?。').casefold()


@lru_cache(maxsize=1)
def preset_library():
    blocks = json.loads((store.ROOT/'seed/preset-answers.json').read_text(encoding='utf-8'))
    for block in blocks.values():
        block['questions'] = {question_key(q): answer for q,answer in block['questions'].items()}
    return blocks


def broadband_copy_matches(db, owner, graph):
    """Only inherit the reviewed installation business when its facts still match."""
    first = db.execute('SELECT entry FROM versions WHERE owner=? AND v=1',(owner,)).fetchone()
    if not first or graph_version(db,owner) != 1:
        return False
    entry = json.loads(first[0])
    if entry.get('operation') != 'build-broadband' and entry['title'] != '按家庭宽带业务模板构建':
        return False
    template = store.SEED['graphs']['o1']
    # A newer template may contain unrelated additions. Compare the facts used by
    # the seven reviewed questions, together with adjacent edges into those facts.
    route_ids = {eid for item in preset_library()['o1']['questions'].values()
                 for routes in item['routes'].values() for route in routes for eid in route}
    anchors = {node for e in template['edges'] if e['id'] in route_ids for node in (e['source'],e['target'])}
    prefix = owner+'_'
    current_nodes = {n['id']:n for n in graph['instances']}
    for node in template['instances']:
        if node['id'] in anchors and current_nodes.get(prefix+node['id']) != dict(node,id=prefix+node['id']):
            return False
    expected = {prefix+e['id']:dict(e,id=prefix+e['id'],source=prefix+e['source'],target=prefix+e['target'])
                for e in template['edges'] if e['source'] in anchors or e['target'] in anchors}
    actual = {e['id']:e for e in graph['edges']
              if e['source'].removeprefix(prefix) in anchors or e['target'].removeprefix(prefix) in anchors}
    return actual == expected


def preset_answer(db, question, scopes):
    if len(scopes) != 1:
        return None
    owner = scopes[0]
    key = question_key(question)
    block = preset_library().get(owner)
    prefix = ''
    if block is None and key in preset_library()['o1']['questions']:
        info, graph = store.published(db,owner)
        if broadband_copy_matches(db,owner,graph):
            block = preset_library()['o1']
            prefix = owner+'_'
    entry = block['questions'].get(key) if block else None
    if entry is not None:
        if not prefix:
            info, graph = store.published(db,owner)
            if (graph_version(db,owner) != block['version'] or
                    sha256(store.dumps(graph).encode()).hexdigest() != block['graphSha256']):
                return None
        chunks = {c['id']:(doc,c) for doc in graph['docs'] for c in evidence.chunks(db,graph,doc)}
        if prefix and not entry['routes']:
            # Extra uploads can supply evidence for a previously unanswered question.
            hits, _ = retrieval.search_one(db,owner,question,snapshot=(info,graph))
            if hits:
                return None
        nodes = {n['id']:n['name'] for n in graph['instances']}
        edges = {e['id']:e for e in graph['edges']}
        rows = []
        for cid, routes in entry['routes'].items():
            if cid not in chunks:
                return None
            doc,c = chunks[cid]
            paths = []
            for source_route in routes:
                route = [prefix+eid for eid in source_route] if prefix else source_route
                chain = [edges[e] for e in route]
                route_id = sha256(store.dumps([owner,cid,route]).encode()).hexdigest()
                paths.append(dict(id='preset_'+route_id,edges=route,
                                  nodes=[chain[0]['source']]+[e['target'] for e in chain],chunks=[cid],title=chain[-1]['label']))
            path = paths[0] if paths else None
            rows.append(dict(owner=owner,doc=doc,chunk=cid,excerpt=c.get('quote') or c['text'],mode='',
                             path=path,labels=[nodes[n] for n in path['nodes']] if path else [],
                             relations=[edges[e]['label'] for e in path['edges']] if path else [],
                             coveragePaths=[dict(subject=nodes[p['nodes'][0]],path=p) for p in paths]))
        for section in entry['sections']:
            for ref in section['refs']:
                if ref['source'] not in entry['routes']:
                    return None
                c = chunks[ref['source']][1]
                if ref['quote'] not in (c.get('text') or c.get('quote','')):
                    return None
        return dict(versions={owner:info['version']},modelGraph=info.get('engine')=='evidence_first',results=rows,
                    sections=entry['sections'],fields=[],summary=entry['summary'])
    # Preserve reviewed snapshot answers, including uploads with remapped chunk IDs.
    if key not in snapshot_questions():
        return None
    info,_ = store.published(db,owner)
    return answer_backup(db,question,dict(versions={owner:info['version']},results=[],fields=[],summary='',modelGraph=True),
                         include_paths=True)


@lru_cache(maxsize=1)
def snapshot_questions():
    return {question_key(t['q']) for row in snapshot()[2] for t in json.loads(row[3])['turns']}


def answer_backup(db, question, result, include_paths=False):
    if len(result['versions']) != 1: return None
    owner = next(iter(result['versions']))
    info, graph = store.published(db,owner)
    ref = reference_owner(db,owner,info,graph)
    if not ref: return None
    for _, _, _, data in snapshot()[2]:
        chat = json.loads(data)
        if chat.get('scope') != ref: continue
        for turn in chat['turns']:
            cached = turn.get('answer',{})
            if question_key(turn['q']) != question_key(question) or not cached.get('claims'): continue
            if ref == owner and cached['versions'].get(owner)==graph_version(db,owner):
                return dict(cached,versions=result['versions'])
            if ref != owner:
                if include_paths:
                    result['results'],_ = retrieval.search_one(db,owner,question,snapshot=(info,graph))
                return remap_claims(db, graph, result, cached)
    return None


def remap_claims(db, graph, result, cached):
    sources = {}
    for _, doc_json, original in snapshot()[1]:
        doc = json.loads(doc_json)
        for chunk in doc['chunks']:
            sources[chunk['id']] = (sha256(original).digest(), chunk['page'], chunk['text'])
    current = {}
    for key in graph['docs']:
        row = db.execute('SELECT data,original FROM docs WHERE id=?',(key,)).fetchone()
        digest = sha256(row[1]).digest()
        for c in evidence.chunks(db,graph,key):
            current.setdefault((digest,c['page'],c['text']),[]).append((key,c))
    answer = dict(result,results=list(result['results']),claims=[])
    for claim in cached['claims']:
        matches = current.get(sources.get(claim['source']),[])
        if len(matches) != 1: return None
        doc,c = matches[0]
        if claim['quote'] not in c['text']: return None
        answer['claims'].append(dict(claim,source=c['id']))
        if not any(r['chunk']==c['id'] for r in answer['results']):
            answer['results'].append(dict(owner=next(iter(result['versions'])),chunk=c['id'],doc=doc,
                                          excerpt=c['text'],path=None,labels=[],relations=[],mode=''))
    return answer
