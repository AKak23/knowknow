"""Apply reviewed updates to a private chat graph or a published ontology."""
import json

from . import ontology, store


def active(db, chat, owner):
    return db.execute(
        'SELECT * FROM chat_edits WHERE chat=? AND owner=? AND active=1',
        (chat, owner),
    ).fetchone()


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
        db.execute(deactivate, (chat, owner))
        return {'owner': owner}

    store.check_version(info, data['version'])
    if head:
        store.check_version(info, head['base'])
        graph = json.loads(head['graph'])

    def stage(conn, meta, updated, title, diff):
        # Keep previous snapshots addressable for citations in earlier turns.
        key = ontology.ident('trial')
        conn.execute(deactivate, (chat, owner))
        conn.execute('INSERT INTO chat_edits(id,chat,owner,base,graph,active) VALUES(?,?,?,?,?,1)',
                     (key, chat, owner, meta['version'], store.dumps(updated)))
        return {'id': key, 'owner': owner, 'version': meta['version']}

    if mode == 'publish-draft':
        if not head:
            raise ValueError('没有可发布的试用版本')
        result = store.publish(db, info, graph, '发布会话更新', [['~', '本体', '已核对的会话草稿']])
    elif mode in ('local', 'publish'):
        action = {'material': ontology.material_change, 'version': ontology.edit}[data['api']]
        result = action(db, data, base=(info, graph), writer=stage if mode == 'local' else store.publish)
    else:
        raise ValueError('未知会话更新操作')
    if mode != 'local':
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
