"""Library commands. A new segmentation is a separate source, never an in-place edit."""
import hashlib
import json
import uuid

from . import documents, store, vector_index


def membership(db, key):
    doc = store.document(db, key)
    row = db.execute("SELECT rev,data FROM records WHERE kind='membership' AND id=?", (key,)).fetchone()
    return (row[0], json.loads(row[1])) if row else (0, doc.get('projects', store.SEED_MEMBERSHIPS.get(key, [])))


def prune_receipts(db, key, projects):
    """A manual removal cannot later undo an unrelated re-addition."""
    for token, raw in db.execute("SELECT id,data FROM records WHERE kind='file-receipt'").fetchall():
        changes = json.loads(raw)
        if key not in changes:
            continue
        remaining = [p for p in changes[key] if p in projects]
        if remaining == changes[key]:
            continue
        if remaining:
            changes[key] = remaining
        else:
            del changes[key]
        db.execute("UPDATE records SET data=? WHERE kind='file-receipt' AND id=?", (store.dumps(changes), token))


def assign(db, data):
    """Server receipts make undo affect only additions made by this operation."""
    token = data.get('undo')
    if token:
        row = db.execute("SELECT data FROM records WHERE kind='file-receipt' AND id=?", (token,)).fetchone()
        if not row:
            raise store.Conflict('该操作已撤销或不存在')
        changes = json.loads(row[0])
        for key, additions in changes.items():
            rev, current = membership(db, key)
            store.record(db, 'membership', key, rev, [p for p in current if p not in additions])
        db.execute("DELETE FROM records WHERE kind='file-receipt' AND id=?", (token,))
        return dict(count=len(changes))
    keys, projects = data['docs'], data['projects']
    if not isinstance(keys, list) or not keys or not projects:
        raise ValueError('请选择文件和项目')
    store.check_projects(db, projects)
    changes = {}
    for key in dict.fromkeys(keys):
        rev, current = membership(db, key)
        updated = list(dict.fromkeys(current + projects))
        if updated != current:
            store.record(db, 'membership', key, rev, updated)
            changes[key] = [p for p in updated if p not in current]
    token = uuid.uuid4().hex if changes else None
    if token:
        store.record(db, 'file-receipt', token, 0, changes)
    return dict(count=len(changes), undo=token)


def lineage(db, data):
    key, prior = data['id'], data['prior']
    doc = store.document(db, key)
    if data.get('revision', 0) != doc.get('lineageRev', 0):
        raise store.Conflict('文件关系已变化，请刷新')
    if prior:
        if data['relation'] not in ('修订版', '并行版本', '副本', '重新切片'):
            raise ValueError('请选择文件关系')
        seen = {key}
        cursor = prior
        while cursor:
            if cursor in seen:
                raise store.Conflict('文件关系不能成环')
            seen.add(cursor)
            cursor = store.document(db, cursor).get('prior')
    doc.update(prior=prior or None, relation=data['relation'] if prior else '', lineageRev=doc.get('lineageRev', 0)+1)
    db.execute('UPDATE docs SET data=? WHERE id=?', (store.dumps(doc), key))
    return dict(id=key)


def recut(path, data):
    """Preview and commit use identical page boundaries. Failed vectors can be retried."""
    width, overlap = data['width'], data['overlap']
    if type(width) != int or type(overlap) != int or not (80 <= width <= 2000 and 0 <= overlap <= width//2):
        raise ValueError('片段长度为 80–2000 字，重叠不得超过片段的一半')
    key = data['id']
    with store.connection(path) as db:
        doc = store.document(db, key)
        raw = db.execute('SELECT original FROM docs WHERE id=?', (key,)).fetchone()[0]
        rev, projects = membership(db, key)
    if not raw:
        raise ValueError('该材料没有可重切的原件')
    proof = hashlib.sha256(raw + store.dumps([key, width, overlap, rev, projects]).encode()).hexdigest()
    chunks = []
    for page, text in enumerate(documents.read_pages(doc['name'], raw), 1):
        for start in range(0, len(text), width-overlap):
            part = text[start:start+width]
            if part.strip():
                chunks.append(dict(id='c_'+uuid.uuid4().hex, page=page, text=part, ents=[],
                                   section=f'第 {page} 页 · 第 {start+1} 字起'))
            if start+width >= len(text):
                break
    if not chunks:
        raise ValueError('无法从原件读取文字')
    if not data.get('confirm'):
        return dict(count=len(chunks), samples=chunks[:3], proof=proof)
    if proof != data.get('proof'):
        raise store.Conflict('参数、来源或归属已变化，请重新预览')
    new = dict(doc, id='d_'+uuid.uuid4().hex, chunks=chunks, projects=projects,
               prior=key, relation='重新切片', lineageRev=1, updated=store.now(),
               segmentation=dict(width=width, overlap=overlap))
    cfg = vector_index.config()
    error = ''
    try:
        vectors = vector_index.prepare(new, cfg)
    except vector_index.VectorError as exc:
        error = str(exc)
    with store.connection(path, True) as db:
        if membership(db, key) != (rev, projects):
            raise store.Conflict('文件归属已变化，请重新预览')
        db.execute('INSERT INTO docs VALUES(?,?,?)', (new['id'], store.dumps(new), raw))
        if error:
            db.execute('INSERT INTO vector_errors VALUES(?,?)', (new['id'], error))
        else:
            vector_index.save(db, new, cfg, vectors)
    return dict(id=new['id'], error=error)
