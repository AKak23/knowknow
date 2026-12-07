"""Load only reviewed demo data and serve same-screen, evidence-bound fallbacks."""
import gzip
import json
import re
import shutil
import tempfile
from functools import lru_cache
from hashlib import sha256

from . import store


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


def build_backup(db, doc_ids):
    signature = fingerprints(db, doc_ids)
    for owner, expected in snapshot()[3].items():
        if signature and signature == expected:
            info = reviewed(db, owner)
            if info:
                return dict(status='COMPLETED',stage='使用已核验版本',ontology=info,
                            reused=True,chunks=sum(len(store.document(db,k)['chunks']) for k in doc_ids))
    return None


def answer_backup(db, question, result):
    if len(result['versions']) != 1: return None
    owner = next(iter(result['versions']))
    info, graph = store.published(db,owner)
    ref = reference_owner(db,owner,info,graph)
    if not ref: return None
    def normalize(q):
        return re.sub(r'\s+', ' ', q.strip()).rstrip('？?。').casefold()
    for _, _, _, data in snapshot()[2]:
        chat = json.loads(data)
        if chat.get('scope') != ref: continue
        for turn in chat['turns']:
            cached = turn.get('answer',{})
            if normalize(turn['q']) != normalize(question) or not cached.get('claims'): continue
            if ref == owner and cached['versions'].get(owner)==graph_version(db,owner):
                return dict(cached,versions=result['versions'])
            if ref != owner:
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
        for c in json.loads(row[0])['chunks']:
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
