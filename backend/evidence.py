"""Version-local evidence policy shared by graph, text, vectors and Wiki readers."""
import hashlib
import json

from . import store


def context(db, owner, keys):
    """Capture the inputs and project impact explicitly shown at review time."""
    row = db.execute("SELECT data FROM records WHERE kind='ontology-projects' AND id=?", (owner,)).fetchone()
    assigned = json.loads(row[0]) if row else None
    sources = {}
    for key in dict.fromkeys(keys):
        doc = store.document(db, key)
        membership = db.execute("SELECT data FROM records WHERE kind='membership' AND id=?", (key,)).fetchone()
        projects = json.loads(membership[0]) if membership else doc.get('projects', store.SEED_MEMBERSHIPS.get(key, []))
        sources[key] = dict(projects=sorted(projects), digest=hashlib.sha256(store.dumps(doc['chunks']).encode()).hexdigest())
    return dict(assigned=assigned, sources=sources)


def verify(db, owner, expected):
    try:
        current = context(db, owner, expected['sources'])
    except ValueError:
        raise store.Conflict('来源文件已删除，请重新核对材料') from None
    if current != expected:
        raise store.Conflict('来源、切片或项目范围已变化，请重新核对')


def chunks(db, graph, key):
    """Legacy snapshots without a manifest retain their original whole-file scope."""
    rows = store.document(db, key)['chunks']
    if 'evidence' not in graph:
        return rows
    allowed = set(graph['evidence'].get(key, []))
    return [c for c in rows if c['id'] in allowed]


def freeze(db, graph):
    if 'evidence' not in graph:
        graph['evidence'] = {key: [c['id'] for c in store.document(db, key)['chunks']]
                             for key in graph['docs']}


def include(db, graph, docs, facts, selected, *, restricted=False):
    """Only expose complete units of evidence. Never hide a fact just in the graph."""
    if not isinstance(selected, list) or any(type(i) is not int or not 0 <= i < len(facts) for i in selected):
        raise ValueError('所选候选项无效，请重新核对')
    chosen = set(selected)
    keep = {row['chunk'] for i, row in enumerate(facts) if i in chosen}
    skip = {row['chunk'] for i, row in enumerate(facts) if i not in chosen}
    if skip & keep:
        raise store.Conflict('同一原文片段含未通过项，无法隔离。请一起暂缓或重新整理材料')
    if skip:
        # A selected edge must never implicitly recreate an omitted standalone
        # entity. Pre-existing instances remain available from the live base.
        missing = {f['a'] for f in facts if f['chunk'] in skip and not f.get('label')}
        missing.difference_update(node['name'] for node in graph['instances'])
        if any(f.get('label') and {f['a'],f['b']} & missing for f in facts if f['chunk'] in keep):
            raise store.Conflict('所选关系依赖未通过的实例，请一起核对或暂缓')
    if facts and not keep:
        raise ValueError('请至少选择一项，或暂缓本次提案')
    freeze(db, graph)
    for doc in docs:
        key = doc['id']
        ids = {c['id'] for c in doc['chunks']}
        allowed = ids & keep if skip or restricted else ids
        if not allowed:
            continue
        if allowed != ids and (doc.get('segmentation',{}).get('overlap') or
                               any(c.get('before') or c.get('after') for c in doc['chunks'] if c['id'] in allowed)):
            raise store.Conflict('原文含相邻片段上下文，无法隔离，请一起暂缓')
        if key not in graph['docs']:
            graph['docs'].append(key)
        visible = set(graph['evidence'].get(key, [])) | allowed
        graph['evidence'][key] = [c['id'] for c in doc['chunks'] if c['id'] in visible]
    return [row for i, row in enumerate(facts) if i in chosen]


def project_for_request(db, data):
    """A persisted conversation owns its project, even for clients omitting it."""
    project = data.get('project') or None
    if data.get('chat'):
        row = db.execute("SELECT data FROM records WHERE kind='chat' AND id=?", (data['chat'],)).fetchone()
        if row:
            saved = json.loads(row[0]).get('project') or None
            if 'project' in data and saved != project:
                raise store.Conflict('会话归属已变化，请刷新后再提问')
            return saved
    return project


def project_snapshot(db, owner, snapshot, project, docs):
    """Restrict paths and facts before ranking, without editing the original version."""
    if not project:
        return snapshot
    info, graph = snapshot
    row = db.execute("SELECT data FROM records WHERE kind='ontology-projects' AND id=?", (owner,)).fetchone()
    membership = json.loads(row[0]) if row else None
    assigned = project in membership if membership is not None else None
    keys = [k for k in graph['docs'] if k in docs and assigned is not False]
    if not keys and (not assigned or graph['docs']):
        return info, dict(docs=[], evidence={}, concepts=[], instances=[], schema=[], edges=[], policies=[])
    if len(keys) == len(graph['docs']):
        return snapshot
    manifest = {k: [c['id'] for c in chunks(db, graph, k)] for k in keys}
    visible = {cid for ids in manifest.values() for cid in ids}
    def keep(items):
        for item in items:
            refs = [cid for cid in item.get('chunks', []) if cid in visible]
            if refs or not item.get('chunks') and (item.get('manual') or item.get('imported')):
                yield dict(item, chunks=refs)
    edges = list(keep(graph['edges']))
    needed = {e[k] for e in edges for k in ('source', 'target')}
    # Some rule-based graphs bind only the edge. Retain endpoints for navigation,
    # but never expose properties with no in-project support on a mixed graph.
    def supported(items, endpoints):
        for node in items:
            refs = [cid for cid in node.get('chunks', []) if cid in visible]
            fields = {k: [cid for cid in ids if cid in visible] for k, ids in node.get('propChunks', {}).items()
                      if visible.intersection(ids)}
            if not (refs or fields or node['id'] in endpoints or node.get('manual') and not node.get('chunks')):
                continue
            props = {k: v for k,v in node.get('props', {}).items() if k in fields or k in node.get('editedProps', [])}
            clean = dict(node, chunks=refs, props=props, propChunks=fields)
            if not refs and not node.get('manual'):
                clean.update({'def':'', 'attrs':[], 'aliases':[]})
            yield clean
    instances = list(supported(graph['instances'], needed))
    concepts = list(supported(graph['concepts'], {n.get('concept') for n in instances}))
    types = {c['id'] for c in concepts}
    schema = [e for e in keep(graph['schema']) if e['source'] in types and e['target'] in types]
    policies = [r for r in graph.get('policies', []) if r['chunk'] in visible]
    return info, dict(graph, docs=keys, evidence=manifest, policies=policies, instances=instances,
                      concepts=concepts, edges=edges, schema=schema)


def scope_stamp(project, graphs):
    if project:
        return hashlib.sha256(store.dumps([project, [g['docs'] for _,g in graphs]]).encode()).hexdigest()


def published_documents(db, docs, project=None):
    """Intersect the requested files with current published graphs and their manifests."""
    allowed = {}
    for (owner,) in db.execute('SELECT DISTINCT owner FROM versions'):
        _, graph = store.published(db, owner)
        if project:
            row = db.execute("SELECT data FROM records WHERE kind='ontology-projects' AND id=?", (owner,)).fetchone()
            assigned = json.loads(row[0]) if row else None
            if assigned is not None and project not in assigned:
                continue
        for key in docs.keys() & set(graph['docs']):
            allowed.setdefault(key, set()).update(c['id'] for c in chunks(db, graph, key))
    return {key: dict(doc, chunks=[c for c in doc['chunks'] if c['id'] in allowed[key]])
            for key, doc in docs.items() if allowed.get(key)}
