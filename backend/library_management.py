"""Transactional management of published ontologies and project libraries."""
import json
from . import review_store, store


def add_files(db, project, files):
    """Read current memberships inside the write transaction, preserving other projects."""
    store.check_projects(db,[project])
    if not isinstance(files,list) or not files or not all(isinstance(k,str) for k in files):
        raise ValueError('请先选择要添加的文件')
    for key in dict.fromkeys(files):
        doc=store.document(db,key)
        row=db.execute("SELECT rev,data FROM records WHERE kind='membership' AND id=?",(key,)).fetchone()
        current=json.loads(row['data']) if row else doc.get('projects',store.SEED_MEMBERSHIPS.get(key,[]))
        if project not in current:
            store.record(db,'membership',key,row['rev'] if row else 0,current+[project])
    return {'count':len(set(files))}


def delete(db, kind, key, revision):
    if kind == 'chat':
        row=db.execute("SELECT rev FROM records WHERE kind='chat' AND id=?",(key,)).fetchone()
        if (row[0] if row else 0)!=revision:
            raise store.Conflict('会话已更新，请刷新重试')
        for (trial,) in db.execute('SELECT id FROM chat_edits WHERE chat=? AND active=1',(key,)):
            review_store.move_trial(db,trial)
        db.execute('DELETE FROM chat_edits WHERE chat=?',(key,))
        db.execute("DELETE FROM records WHERE kind='chat' AND id=?",(key,))
    elif kind == 'ontology':
        db.execute('DELETE FROM chat_edits WHERE owner=?',(key,))
        info,_ = store.published(db,key)
        store.check_version(info,revision)
        db.execute("UPDATE model_jobs SET state=? WHERE json_extract(state,'$.ontology.id')=?",
                   (store.dumps(dict(status='FAILED',stage='结果已删除',error='该任务构建的本体已删除',deleted=True)),key))
        db.execute("DELETE FROM material_proposals WHERE json_extract(binding,'$[0]')=?",(key,))
        db.execute('DELETE FROM wiki_topics WHERE owner=?',(key,))
        db.execute('DELETE FROM versions WHERE owner=?',(key,))
        db.execute("DELETE FROM records WHERE kind='ontology-projects' AND id=?",(key,))
    elif kind == 'project':
        row = db.execute("SELECT rev FROM records WHERE kind='project' AND id=?",(key,)).fetchone()
        if not row or row[0]!=revision:
            raise store.Conflict('项目已变更，请刷新后重试')
        for doc_id,doc in store.project_documents(db,key).items():
            row = db.execute("SELECT rev,data FROM records WHERE kind='membership' AND id=?",(doc_id,)).fetchone()
            members = json.loads(row['data']) if row else doc.get('projects',store.SEED_MEMBERSHIPS.get(doc_id,[]))
            store.record(db,'membership',doc_id,row['rev'] if row else 0,[p for p in members if p!=key])
        for row in db.execute("SELECT * FROM records WHERE kind IN ('ontology-projects','wiki','chat')").fetchall():
            data = json.loads(row['data'])
            if row['kind']=='ontology-projects':
                if data is None or key not in data:
                    continue
                data=[p for p in data if p!=key]
            elif data.get('project')!=key:
                continue
            elif row['kind']=='wiki':
                db.execute("DELETE FROM records WHERE kind='wiki' AND id=?",(row['id'],))
                continue
            else:
                data['project']=None
            store.record(db,row['kind'],row['id'],row['rev'],data)
        db.execute('DELETE FROM wiki_edits WHERE project=?',(key,))
        db.execute("DELETE FROM records WHERE kind='project' AND id=?",(key,))
    else:
        raise ValueError('不支持的删除类型')
    # Demo installation and stale tabs must not recreate deleted objects.
    db.execute('INSERT OR IGNORE INTO records VALUES(?,?,1,?)',('deleted-'+kind,key,'{}'))
    return {'deleted':key}


def rename(db, body):
    info,graph = store.published(db,body['owner'])
    store.check_version(info,body['version'])
    name=body['name'].strip()
    if not 1<=len(name)<=80:
        raise ValueError('本体名称须为 1 至 80 个字符')
    if name==info['name']:
        return info
    before=info['name']
    return store.publish(db,dict(info,name=name),graph,'修改本体名称',[['~','本体名称',before+' → '+name]],operation='rename-ontology')
