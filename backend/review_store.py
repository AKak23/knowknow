"""SQLite adapter for durable build reviews. Callers own the transaction."""
import json
from uuid import uuid4

from . import evidence, store
from .human_review import ReviewItem


def init(db):
    db.execute("""CREATE TABLE IF NOT EXISTS build_reviews(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, base INTEGER NOT NULL,
        status TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
        trial TEXT, job TEXT UNIQUE, result TEXT)""")
    db.execute('CREATE INDEX IF NOT EXISTS review_subject ON build_reviews(status, owner)')
    db.execute("""CREATE TABLE IF NOT EXISTS review_events(
        review TEXT NOT NULL, revision INTEGER NOT NULL, at TEXT NOT NULL,
        action TEXT NOT NULL, details TEXT NOT NULL, PRIMARY KEY(review,revision))""")


def create(db, owner, title, base, payload, *, job=None, status='PENDING'):
    key = 'review_' + uuid4().hex
    db.execute('INSERT INTO build_reviews VALUES(?,?,?,?,?,1,?,NULL,?,NULL)',
               (key, owner, title, base, status, store.dumps(payload), job))
    event(db, key, 1, 'created', dict(base=base, status=status, source=payload['source']))
    return key


def event(db, key, revision, action, details):
    db.execute('INSERT INTO review_events VALUES(?,?,?,?,?)',
               (key, revision, store.now(), action, store.dumps(details)))


def items(db, subject_id=None, status=None, *, cursor=None, limit=50):
    clauses, args = [], []
    for column, value in [('owner', subject_id), ('status', status)]:
        if value:
            clauses.append(column+'=?')
            args.append(value)
    if not status:
        clauses.append("status IN ('PENDING','DEFERRED')")
    if cursor is not None:
        clauses.append('rowid < ?')
        args.append(int(cursor))
    if type(limit) is not int or not 1 <= limit <= 200:
        raise ValueError('每页应查询 1 到 200 项')
    sql = 'SELECT rowid,id,owner,title,status,revision,base FROM build_reviews WHERE '
    rows = db.execute(sql+' AND '.join(clauses)+' ORDER BY rowid DESC LIMIT ?', args+[limit+1]).fetchall()
    return [ReviewItem(*r[1:]) for r in rows[:limit]], str(rows[limit-1][0]) if len(rows)>limit else None


def item(row):
    return ReviewItem(row['id'], row['owner'], row['title'], row['status'], row['revision'], row['base'])


def task_status(db, state):
    # A task completes once. Subsequent human decisions live in the review ledger.
    if state.get('proposal'):
        row = db.execute('SELECT status,result FROM build_reviews WHERE id=?', (state['proposal'],)).fetchone()
        if row and row['status'] == 'PUBLISHED':
            info = json.loads(row['result'])
            if db.execute("SELECT 1 FROM records WHERE kind='deleted-ontology' AND id=?", (info['id'],)).fetchone():
                return dict(status='FAILED', stage='结果已删除', error='该任务构建的本体已删除', deleted=True)
            return dict(state, status='COMPLETED', stage='已发布', ontology=info)
        if row and row['status'] in ('DEFERRED','DISCARDED'):
            return dict(state, status=row['status'], stage='已暂缓' if row['status']=='DEFERRED' else '已放弃')
    return state


def get(db, key):
    row = db.execute('SELECT * FROM build_reviews WHERE id=?', (key,)).fetchone()
    if not row:
        raise store.Conflict('未找到核对记录，请重新生成提案')
    return dict(row, payload=json.loads(row['payload']), result=json.loads(row['result'] or 'null'))


def transition(db, row, status, action, details, *, trial=None, result=None):
    revision = row['revision'] + 1
    updated = db.execute("""UPDATE build_reviews SET status=?,revision=?,trial=?,result=?,base=?,payload=?,title=?
                           WHERE id=? AND revision=?""",
                         (status, revision, trial, store.dumps(result), row['base'], store.dumps(row['payload']), row['title'],
                          row['id'], row['revision']))
    if updated.rowcount != 1:
        raise store.Conflict('核对记录已更新，请刷新')
    event(db, row['id'], revision, action, details)


def verify_trial(db, trial):
    for owner, payload in db.execute('SELECT owner,payload FROM build_reviews WHERE trial=?', (trial,)):
        evidence.verify(db, owner, json.loads(payload)['context'])


def move_trial(db, old, new=None, published=None):
    """Track the entire sequence of reviewed changes through subsequent manual edits."""
    if new:
        db.execute('UPDATE build_reviews SET trial=? WHERE trial=?', (new, old))
        return
    for (key,) in db.execute('SELECT id FROM build_reviews WHERE trial=?', (old,)).fetchall():
        row = get(db, key)
        if published:
            transition(db, row, 'PUBLISHED', 'publish-draft', dict(version=published['version']), result=published)
        else:
            transition(db, row, 'DISCARDED', 'exit-trial', {})
