"""SQLite owns published graphs, their immutable snapshots, originals and UI records."""
import json
from copy import deepcopy
import sqlite3
from datetime import datetime
from pathlib import Path
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[1]
SEED = json.loads((ROOT / 'seed/catalog.json').read_text())
SEED_MEMBERSHIPS = {'d1':['p1'],'d2':['p1','p2'],'d3':['p1'],'d4':['p2'],'d6':['p2']}


class Conflict(ValueError):
    pass


def now():
    return datetime.now().astimezone().isoformat(timespec='seconds')


def dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


@contextmanager
def connection(path, write=False):
    db = sqlite3.connect(path, timeout=30)
    db.row_factory = sqlite3.Row
    try:
        db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        yield db
        db.commit()
    finally:
        db.close()


def seed_graph(owner):
    graph = deepcopy(SEED['graphs'][owner])
    graph['docs'] = [d['id'] for d in SEED['docs'] if owner in d['onts'] and d['id'] != 'd5' and d['chunks']]
    return graph


def init(path, *, seed=True, profile=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    # Queries hold a consistent snapshot during retrieval. Allow chat saves and
    # background publication to commit while another request reads it.
    db = sqlite3.connect(path, timeout=30)
    try:
        db.execute('PRAGMA journal_mode=WAL')
    finally:
        db.close()
    with connection(path, True) as db:
        for ddl in [
            'CREATE TABLE IF NOT EXISTS wiki_topics(owner TEXT,v INTEGER,data TEXT NOT NULL,PRIMARY KEY(owner,v))',
            'CREATE TABLE IF NOT EXISTS wiki_edits(project TEXT,slug TEXT,rev INTEGER,data TEXT NOT NULL,PRIMARY KEY(project,slug,rev))',
            'CREATE TABLE IF NOT EXISTS chat_edits(id TEXT PRIMARY KEY,chat TEXT NOT NULL,owner TEXT NOT NULL,base INTEGER NOT NULL,graph TEXT NOT NULL,active INTEGER NOT NULL)',
            'CREATE UNIQUE INDEX IF NOT EXISTS chat_edit_head ON chat_edits(chat,owner) WHERE active=1',
            'CREATE TABLE IF NOT EXISTS material_proposals(id TEXT PRIMARY KEY,binding TEXT NOT NULL,facts TEXT NOT NULL)',
            'CREATE TABLE IF NOT EXISTS model_jobs(token TEXT PRIMARY KEY,request TEXT NOT NULL,state TEXT NOT NULL)',
            'CREATE TABLE IF NOT EXISTS service_jobs(token TEXT PRIMARY KEY,job TEXT NOT NULL,docs TEXT NOT NULL,status TEXT NOT NULL,result TEXT)',
            'CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,body TEXT NOT NULL,result TEXT NOT NULL)',
            'CREATE TABLE IF NOT EXISTS chunk_vectors(doc TEXT,chunk TEXT PRIMARY KEY,space TEXT NOT NULL,vector BLOB NOT NULL)',
            'CREATE INDEX IF NOT EXISTS vectors_scope ON chunk_vectors(doc,space)',
            'CREATE TABLE IF NOT EXISTS vector_errors(doc TEXT PRIMARY KEY,message TEXT NOT NULL)',
            'CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY,data TEXT NOT NULL,original BLOB)',
            'CREATE TABLE IF NOT EXISTS versions(owner TEXT,v INTEGER,info TEXT NOT NULL,graph TEXT NOT NULL,entry TEXT NOT NULL,PRIMARY KEY(owner,v))',
            'CREATE TABLE IF NOT EXISTS records(kind TEXT,id TEXT,rev INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id))',
        ]:
            db.execute(ddl)
        from . import review_store
        review_store.init(db)
        if profile:
            db.execute('CREATE TABLE IF NOT EXISTS workspace_profile (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL)')
            existing = db.execute('SELECT name FROM workspace_profile WHERE id=1').fetchone()
            if existing and existing[0] != profile:
                raise ValueError('该目录已用于其他运行模式，请指定独立的 --data-dir')
            if not existing:
                if db.execute("SELECT 1 FROM records WHERE kind='experience' LIMIT 1").fetchone():
                    raise ValueError('体验库只能通过 --experience 打开')
                if profile != 'work' and db.execute('SELECT 1 FROM docs UNION ALL SELECT 1 FROM records UNION ALL SELECT 1 FROM versions LIMIT 1').fetchone():
                    from . import demo_support
                    if profile != 'demo' or not any(demo_support.reviewed(db, r[0]) for r in demo_support.snapshot()[0]):
                        raise ValueError('不能向现有工作库注入示例，请另选空目录')
                db.execute('INSERT INTO workspace_profile VALUES(1,?)', (profile,))
        if not seed:
            return
        if db.execute('SELECT 1 FROM versions LIMIT 1').fetchone() or db.execute("SELECT 1 FROM records WHERE kind='deleted-ontology' LIMIT 1").fetchone():
            return
        for d in SEED['docs']:
            if d['chunks']:
                db.execute('INSERT INTO docs VALUES(?,?,NULL)', (d['id'], dumps(d)))
        for o in SEED['ontologies']:
            g = seed_graph(o['id'])
            publish(db, o, g, '导入工作台原始元数据', [], version=o['version'])
        for p in SEED['projects']:
            record(db,'project',p['id'],0,p)


def published(db, owner, version=None):
    sql = 'SELECT * FROM versions WHERE owner=?'
    args = [owner]
    if version is not None:
        sql += ' AND v=?'
        args.append(version)
    row = db.execute(sql+' ORDER BY v DESC LIMIT 1', args).fetchone()
    if not row:
        raise ValueError('找不到指定本体或版本')
    return json.loads(row['info']), json.loads(row['graph'])


def check_version(info, expected):
    if expected != info['version']:
        raise Conflict('本体版本已更新，请刷新后核对最新版本')


def publish(db, info, graph, title, diff, version=None, operation=None):
    v = version if version is not None else info['version']+1
    for source in graph['docs']:
        if not db.execute('SELECT 1 FROM docs WHERE id=?',(source,)).fetchone():
            raise Conflict('来源文件已删除，请重新选择材料')
    stamp = now()
    info = dict(info, version=v, updated=stamp, concepts=len(graph['concepts']), instances=len(graph['instances']),
                relations=len(graph['edges']), docs=len(graph['docs']), status='ready')
    entry = dict(v=v, at=stamp, by='本地工作台', via='本地版本库', title=title, diff=diff)
    if operation:
        entry['operation']=operation
    db.execute('INSERT INTO versions VALUES(?,?,?,?,?)', (info['id'], v, dumps(info), dumps(graph), dumps(entry)))
    from . import encyclopedia
    encyclopedia.prepare(db, info['id'], v, graph)
    return info


def document(db, key):
    row = db.execute('SELECT data FROM docs WHERE id=?', (key,)).fetchone()
    if not row:
        raise ValueError('文件不存在')
    return json.loads(row[0])


def check_projects(db, data):
    if not isinstance(data,list) or any(not isinstance(p,str) for p in data):
        raise ValueError('项目归属格式错误')
    projects={r[0] for r in db.execute("SELECT id FROM records WHERE kind='project'")}
    if not projects.issuperset(data):
        raise Conflict('项目已变更，请刷新')


def record(db, kind, key, revision, data):
    if kind=='chat' and db.execute("SELECT 1 FROM records WHERE kind='deleted-chat' AND id=?",(key,)).fetchone():
        raise Conflict('会话已删除')
    if kind=='project' and db.execute("SELECT 1 FROM records WHERE kind='deleted-project' AND id=?",(key,)).fetchone():
        raise Conflict('项目已删除')
    if kind in ('membership','ontology-projects'):
        if kind=='membership':
            document(db,key)
        else:
            published(db,key)
        if not (kind=='ontology-projects' and data is None):
            check_projects(db,data)
    if kind in ('chat','wiki') and data.get('project') and not db.execute(
            "SELECT 1 FROM records WHERE kind='project' AND id=?",(data['project'],)).fetchone():
        raise Conflict('项目已变更，请刷新')
    row = db.execute('SELECT rev FROM records WHERE kind=? AND id=?', (kind,key)).fetchone()
    current = row[0] if row else 0
    if current != revision:
        raise Conflict('该记录已在其他窗口更新，请刷新后重试')
    if kind=='membership':
        from .file_operations import prune_receipts
        prune_receipts(db, key, data)
    db.execute('INSERT OR REPLACE INTO records VALUES(?,?,?,?)', (kind,key,current+1,dumps(data)))
    return current+1


def project_documents(db, project):
    if not db.execute("SELECT 1 FROM records WHERE kind='project' AND id=?", (project,)).fetchone():
        raise ValueError('项目库不存在')
    membership = {r[0]:json.loads(r[1]) for r in db.execute("SELECT id,data FROM records WHERE kind='membership'")}
    docs = {}
    for key, raw in db.execute('SELECT id,data FROM docs'):
        doc = json.loads(raw)
        if project in membership.get(key, doc.get('projects',SEED_MEMBERSHIPS.get(key,[]))):
            docs[key] = doc
    return docs


def catalog(db):
    result = dict(ontologies=[], graphs={}, versions={}, docs=[], records=[])
    associations, entities, doc_nodes = {}, {}, {}
    for row in db.execute('SELECT DISTINCT owner FROM versions ORDER BY rowid'):
        owner = row[0]
        info,g = published(db,owner)
        result['ontologies'].append(info)
        result['graphs'][owner] = g
        result['versions'][owner] = [json.loads(r[0]) for r in db.execute('SELECT entry FROM versions WHERE owner=? ORDER BY v DESC',(owner,))]
        for key in g['docs']:
            associations.setdefault(key,[]).append(owner)
            doc_nodes.setdefault(key,set()).update(n['id'] for n in g['instances'])
        for n in g['instances']:
            for cid in n.get('chunks',[]):
                entities.setdefault(cid,set()).add(n['id'])
        for e in g['edges']:
            for cid in e.get('chunks',[]):
                entities.setdefault(cid,set()).update((e['source'],e['target']))
    for row in db.execute('SELECT data FROM docs ORDER BY rowid DESC'):
        d = json.loads(row[0])
        d.setdefault('projects', SEED_MEMBERSHIPS.get(d['id'],[]))
        d['onts'] = associations.get(d['id'],[])
        for c in d['chunks']:
            c['ents'] = sorted((set(c.get('ents',[])) | entities.get(c['id'],set())) & doc_nodes.get(d['id'],set()))
        d.update(status='ready' if d['onts'] else 'idle', chunkCount=len(d['chunks']),
                 entities=len({n for c in d['chunks'] for n in c['ents']}))
        result['docs'].append(d)
    result['records'] = [dict(kind=r['kind'],id=r['id'],rev=r['rev'],data=json.loads(r['data']))
                         for r in db.execute("SELECT * FROM records WHERE kind!='file-receipt'")]
    return result
