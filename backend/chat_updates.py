"""Apply reviewed updates to a private chat graph or a published ontology."""
import json

from . import ontology, store, review_store


def active(db, chat, owner):
    return db.execute(
        'SELECT * FROM chat_edits WHERE chat=? AND owner=? AND active=1',
        (chat, owner),
    ).fetchone()


def save_trial(db, chat, info, graph, previous):
    owner = info['id']
    if not db.execute("SELECT 1 FROM records WHERE kind='chat' AND id=?", (chat,)).fetchone():
        raise ValueError('会话不存在，请重新打开')
    head = active(db, chat, owner)
    if (head['id'] if head else None) != previous:
        raise store.Conflict('试用版本已变化，请重新核对')
    key = ontology.ident('trial')
    if head:
        db.execute('UPDATE chat_edits SET active=0 WHERE id=?', (previous,))
        review_store.move_trial(db, previous, new=key)
    db.execute('INSERT INTO chat_edits(id,chat,owner,base,graph,active) VALUES(?,?,?,?,?,1)',
               (key, chat, owner, info['version'], store.dumps(graph)))
    return {'id': key, 'owner': owner, 'version': info['version']}


def change(db, data):
    chat, owner = data['chat'], data['owner']
    if not db.execute("SELECT 1 FROM records WHERE kind='chat' AND id=?", (chat,)).fetchone():
        raise ValueError('会话不存在，请重新打开')
    info, graph = store.published(db, owner)
    head = active(db, chat, owner)
    if (head['id'] if head else None) != data.get('previous'):
        raise store.Conflict('本会话的试用版本已变化，请重新核对提案')

    deactivate = 'UPDATE chat_edits SET active=0 WHERE chat=? AND owner=? AND active=1'
    mode = data['mode']
    if mode == 'discard':
        if head:
            review_store.move_trial(db, head['id'])
        db.execute(deactivate, (chat, owner))
        return {'owner': owner}

    store.check_version(info, data['version'])
    if head:
        store.check_version(info, head['base'])
        graph = json.loads(head['graph'])
        review_store.verify_trial(db, head['id'])

    def stage(conn, meta, updated, title, diff):
        return save_trial(conn, chat, meta, updated, data.get('previous'))

    if mode == 'publish-draft':
        if not head:
            raise ValueError('没有可发布的试用版本')
        result = store.publish(db, info, graph, '发布会话更新', [['~', '本体', '已核对的会话草稿']])
    elif mode in ('local', 'publish'):
        if data['api'] != 'version' or data.get('preview'):
            raise ValueError('材料变更请通过核对接口提交')
        result = ontology.edit(db, data, base=(info, graph), writer=stage if mode == 'local' else store.publish)
    else:
        raise ValueError('未知会话更新操作')
    if mode != 'local':
        if head:
            review_store.move_trial(db, head['id'], published=result)
        db.execute(deactivate, (chat, owner))
    return result


def snapshots(db, chat, scopes, expected=None):
    result, ids = {}, {}
    for owner in scopes:
        row = active(db, chat, owner)
        if row:
            ids[owner] = row['id']
            info, _ = store.published(db, owner)
            if row['base'] != info['version']:
                raise store.Conflict('发布版本已更新，请结束试用后重新核对本体')
            result[owner] = (info, json.loads(row['graph']))
    if expected is not None and expected != ids:
        raise store.Conflict('本会话的试用版本已变化，请刷新后重新提问')
    return result
