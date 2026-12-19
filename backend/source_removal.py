"""Remove a source and facts supported exclusively by its passages."""
import json
from . import store, policy_rules


def unlink(g, doc):
    key=doc['id']
    if key not in g['docs']:
        raise ValueError('文件未关联该本体')
    g['docs'].remove(key)
    g.get('evidence', {}).pop(key, None)
    removed={c['id'] for c in doc['chunks']}
    if 'policies' in g:
        g['policies'] = [r for r in g['policies'] if r['chunk'] not in removed]
        policy_rules.validate(g)
    lost=set()
    for collection in ('edges','instances','concepts','schema','pnodes','pedges'):
        for node in g.get(collection,[]):
            refs=node.get('chunks',[])
            if removed.intersection(refs):
                node['chunks']=[k for k in refs if k not in removed]
                if not node['chunks']:
                    lost.add(node['id'])
            for prop, refs in list(node.get('propChunks',{}).items()):
                if not removed.intersection(refs):
                    continue
                remaining=[k for k in refs if k not in removed]
                if remaining:
                    node['propChunks'][prop]=remaining
                else:
                    node['propChunks'].pop(prop)
                    node.get('props',{}).pop(prop,None)
    gone_edges=[e for e in g['edges'] if e['id'] in lost]
    g['edges']=[e for e in g['edges'] if e['id'] not in lost]
    g['pedges']=[e for e in g.get('pedges',[]) if e['id'] not in lost]
    live_edges=g['edges']+g['pedges']
    needed={i for e in live_edges for i in (e['source'],e['target'])}
    # Rule-based builds may store evidence only on edges.
    old_ends={i for e in gone_edges for i in (e['source'],e['target'])}
    for field in ('instances','pnodes'):
        g[field]=[n for n in g.get(field,[]) if n['id'] in needed or n.get('chunks') or
                  any(n.get('propChunks',{}).values()) or n['id'] not in lost|old_ends]
    used_schema={e.get('schema') for e in live_edges}
    dropped_schema={e.get('schema') for e in gone_edges}
    g['schema']=[e for e in g['schema'] if e['id'] in used_schema or e.get('chunks') or e['id'] not in lost|dropped_schema]
    used_types={k for e in g['schema'] for k in (e['source'],e['target'])}
    for n in g['instances']+g['pnodes']:
        used_types.add(n.get('concept') or 'C_'+n['type'])
        used_types.update(n.get('scopeConcepts',[]))
    g['concepts']=[n for n in g['concepts'] if n['id'] not in lost or n['id'] in used_types]


def impact(db, key):
    doc=store.document(db,key)
    row=db.execute("SELECT data FROM records WHERE kind='membership' AND id=?",(key,)).fetchone()
    projects=json.loads(row[0]) if row else doc.get('projects',store.SEED_MEMBERSHIPS.get(key,[]))
    owners={}
    for (owner,) in db.execute('SELECT DISTINCT owner FROM versions'):
        info,g=store.published(db,owner)
        if key in g['docs']:
            owners[owner]=info['version']
    drafts=[r[0] for r in db.execute("SELECT id FROM chat_edits WHERE EXISTS (SELECT 1 FROM json_each(chat_edits.graph,'$.docs') WHERE value=?) ORDER BY id",(key,))]
    return dict(owners=owners,projects=sorted(set(projects)),drafts=drafts)


def delete(db,key,expected):
    actual=impact(db,key)
    if expected!=actual:
        raise store.Conflict('文件的关联已变更，请重新核对后删除')
    doc=store.document(db,key)
    for owner in actual['owners']:
        info,g=store.published(db,owner)
        unlink(g,doc)
        store.publish(db,info,g,'删除来源文件',[['−','来源',doc['name']]])
    db.executemany('DELETE FROM chat_edits WHERE id=?',[(k,) for k in actual['drafts']])
    for table in ('chunk_vectors','vector_errors'):
        db.execute('DELETE FROM '+table+' WHERE doc=?',(key,))
    db.execute("DELETE FROM records WHERE kind='membership' AND id=?",(key,))
    db.execute("DELETE FROM material_proposals WHERE EXISTS (SELECT 1 FROM json_each(binding,'$[3]') WHERE value=?)",(key,))
    for related, raw in db.execute("SELECT id,data FROM docs WHERE json_extract(data,'$.prior')=?", (key,)).fetchall():
        item=json.loads(raw)
        item.update(prior=None,relation='',lineageRev=item.get('lineageRev',0)+1)
        db.execute('UPDATE docs SET data=? WHERE id=?',(store.dumps(item),related))
    from .file_operations import prune_receipts
    prune_receipts(db, key, [])
    db.execute('DELETE FROM docs WHERE id=?',(key,))
    db.execute("INSERT OR IGNORE INTO records VALUES('deleted-file',?,1,'{}')",(key,))
    return {'deleted':key}
