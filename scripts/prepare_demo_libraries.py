"""Organize the reviewed agriculture and pharmacy sources and index their historical uploads."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import demo_support, store, vector_index

LIBRARIES = {
    '农业演示 · 温室水肥与设备联动': '农业 · 温室水肥与设备联动',
    '医药演示 · 江湾仓批次效期与处置': '医药 · 江湾仓批次效期与处置',
}


def prepare(path):
    cfg = vector_index.config()
    for owner, _, meta, snapshot_graph, _ in demo_support.snapshot()[0]:
        title = LIBRARIES.get(json.loads(meta)['name'])
        if not title:
            continue
        originals = json.loads(snapshot_graph)['docs']
        with store.connection(path, True) as db:
            project = next((r[0] for r in db.execute("SELECT id,data FROM records WHERE kind='project'")
                            if json.loads(r[1])['name'] == title), 'project_'+owner)
            db.execute('INSERT OR IGNORE INTO records VALUES(?,?,?,?)',
                       ('project',project,1,store.dumps(dict(id=project,name=title,open=True))))
            digests = set()
            for doc_id in originals:
                doc = store.document(db,doc_id)
                row = db.execute("SELECT rev,data FROM records WHERE kind='membership' AND id=?", (doc_id,)).fetchone()
                members = json.loads(row[1]) if row else doc.get('projects',[])
                if project not in members:
                    store.record(db,'membership',doc_id,row[0] if row else 0,[*members,project])
                raw = db.execute('SELECT original FROM docs WHERE id=?',(doc_id,)).fetchone()[0]
                digests.add(sha256(raw).digest())
            # An earlier rebuild has different chunk IDs. Index it for its own citations
            # without adding duplicate files to the curated library.
            targets = [r[0] for r in db.execute('SELECT id,original FROM docs WHERE original IS NOT NULL')
                       if sha256(r[1]).digest() in digests]
            counts,_ = vector_index.status(db,cfg)
        for doc_id in targets:
            with store.connection(path) as db:
                doc = store.document(db,doc_id)
            if counts.get(doc_id,0) != len(doc['chunks']):
                vectors = vector_index.prepare(doc,cfg)
                with store.connection(path,True) as db:
                    vector_index.save(db,doc,cfg,vectors)
            print(title, '项目原件' if doc_id in originals else '历史上传',doc['name'],len(doc['chunks']),flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--data-dir',type=Path,default=store.ROOT/'data')
    args = parser.parse_args()
    prepare(args.data_dir/'workbench.sqlite3')
