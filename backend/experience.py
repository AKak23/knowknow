"""Offline sample profile. Only pre-approved fixture data enters these snapshots."""
from hashlib import sha256
import fcntl
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from . import build_reviews, documents, store, vector_index


def publish_batch(path, batch, cfg, sources, previous, *, optional_index=False):
    keys = []
    for label, text in batch.items():
        doc = documents.parse(label + '.txt', text.encode())
        chunk, = doc['chunks']
        # Stable tie breaks depend on raw bytes, never on the answer key.
        uid = sha256(text.encode()).hexdigest()[:16]
        doc.update(id='d_'+uid, projects=['t25'])
        chunk['id'] = 'c_'+uid
        sources[chunk['id']] = (label, chunk['text'])
        try:
            vectors = vector_index.prepare(doc, cfg)
            failure = ''
        except vector_index.VectorError as error:
            if not optional_index:
                raise
            failure = str(error)
        with store.connection(path, True) as db:
            db.execute('INSERT INTO docs VALUES(?,?,?)', (doc['id'], store.dumps(doc), text.encode()))
            if failure:
                db.execute('INSERT INTO vector_errors VALUES(?,?)', (doc['id'], failure))
            else:
                vector_index.save(db, doc, cfg, vectors)
        keys.append(doc['id'])
    spec = dict(docs=keys, name='模拟适用规范', mode='local', template='blank')
    if previous:
        spec.update(owner=previous['id'], version=previous['version'])
    review = build_reviews.material_preview(path, spec)
    with store.connection(path, True) as db:
        return build_reviews.decide(db, dict(action='publish', revision=review['revision'],
                                             proposal=review['proposal'], selected=list(range(len(review['facts'])))))


def initialize(path):
    os.environ.update(KNOWKNOW_MODEL_CONFIG=os.devnull, KNOWKNOW_VECTOR_CONFIG=os.devnull,
                      KNOWKNOW_ONTOLOGY_URL='', HF_HUB_OFFLINE='1')
    cfg = vector_index.config()
    if cfg['provider'] != 'local':
        raise ValueError('体验版仅允许使用本机向量模型')
    path.parent.mkdir(parents=True, exist_ok=True)
    with (path.parent / '.experience.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not path.exists():
            _install(path, cfg)
        else:
            with store.connection(path) as db:
                if not db.execute("SELECT 1 FROM records WHERE kind='experience' AND id='v1'").fetchone():
                    raise ValueError('此目录已有非体验版数据库，请使用独立目录')


def _install(path, cfg):
    # Only install into an empty, independent profile. A second launch cannot
    # clobber a concurrent first run or re-insert records the user has removed.
    with TemporaryDirectory(dir=path.parent) as folder:
        tmp = Path(folder) / path.name
        store.init(tmp)
        with store.connection(tmp, True) as db:
            store.record(db, 'experience', 'v1', 0, {})
            store.record(db, 'project', 't25', 0,
                         dict(id='t25', name='集团与省级规范（模拟）', desc='家宽、专线与交付率'))
        batches = json.loads((store.ROOT/'tests/fixtures/t25.json').read_text())['batches']
        batches[1]['广西家宽交付率算例'] = ('广西家庭宽带交付率算例。100 户有需求，60 户可装，48 户完工。'
                                   '全需求交付率按全部需求户数计算，可装户交付率按可装户数计算。')
        previous = None
        for batch in batches:
            previous = publish_batch(tmp, batch, cfg, {}, previous, optional_index=True)
        tmp.rename(path)
