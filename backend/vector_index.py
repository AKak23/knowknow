"""Local chunk index using KnowKnow's encoder, enriched inputs and original chunk IDs."""
from array import array
from functools import lru_cache
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from . import store
from .knowknow_engine.blocks import embed_input


class VectorError(ValueError):
    pass


def config():
    base = json.loads((store.ROOT / 'config/vector.json').read_text())
    custom = Path(os.environ.get('KNOWKNOW_VECTOR_CONFIG', store.ROOT / 'config/vector.local.json'))
    if custom.is_file():
        base.update(json.loads(custom.read_text()))
    return base


def space(cfg):
    # A change to the retrieval weights does not invalidate stored vectors.
    keys = ['provider', 'base_url', 'model', 'revision', 'dimension', 'model_dir']
    return hashlib.sha256(store.dumps([cfg[k] for k in keys]).encode()).hexdigest()


def encode(texts, cfg):
    batch = int(cfg['batch_size'])
    if batch < 1:
        raise VectorError('batch_size 必须为正整数')
    try:
        if cfg['provider'] == 'local':
            folder = store.ROOT / cfg['model_dir']
            if not (folder / 'model.onnx').is_file():
                raise VectorError('本机缺少向量模型，请检查 model_dir')
            default_python = Path.home() / 'miniconda3/bin/python3'
            python = cfg['python'] or (str(default_python) if default_python.exists() else sys.executable)
            engine = store.ROOT.parent / 'knowknow-local-dev/knowknow-knowledge-engineering/embed'
            env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', HF_HUB_OFFLINE='1',
                       PYTHONPATH=os.pathsep.join(map(str, [store.ROOT/'data/embedding-runtime', engine])))
            run = subprocess.run([python, str(store.ROOT/'backend/vector_worker.py'), str(folder)],
                                 input=json.dumps(dict(texts=texts, batch_size=batch)), text=True,
                                 capture_output=True, env=env, timeout=max(90, len(texts)*2), check=True)
            vectors = json.loads(run.stdout)
        elif cfg['provider'] == 'http':
            url = cfg['base_url'].rstrip('/')
            endpoint = urlsplit(url)
            if not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment or (
                endpoint.scheme != 'https' and not (endpoint.scheme == 'http' and endpoint.hostname in ('localhost','127.0.0.1','::1'))):
                raise VectorError('向量网关需要 HTTPS 或本机 HTTP 地址')
            headers = {'Content-Type':'application/json'}
            if cfg.get('api_key'):
                headers['Authorization'] = 'Bearer ' + cfg['api_key']
            vectors = []
            for offset in range(0, len(texts), batch):
                part = texts[offset:offset+batch]
                payload = json.dumps(dict(model=cfg['model'], input=part)).encode()
                with urlopen(Request(url+'/embeddings', data=payload, headers=headers), timeout=60) as resp:
                    rows = sorted(json.load(resp)['data'], key=lambda row: row['index'])
                if [row['index'] for row in rows] != list(range(len(part))):
                    raise VectorError('模型返回的向量序号不完整')
                vectors.extend(row['embedding'] for row in rows)
        else:
            raise VectorError('未知向量模型 provider')
        if len(vectors) != len(texts):
            raise VectorError('返回的向量数与输入不一致')
        output = []
        for v in vectors:
            norm = math.sqrt(sum(x*x for x in v))
            if len(v) != cfg['dimension'] or not math.isfinite(norm) or norm == 0:
                raise VectorError('模型返回了无效维度或零向量')
            output.append(array('f', (x/norm for x in v)))
        return output
    except VectorError:
        raise
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        raise VectorError('向量编码失败，请核对向量模型、运行环境及配置') from exc


def prepare(doc, cfg):
    texts = [embed_input(SimpleNamespace(heading_path=c['section'], text=c.get('text') or
                         ''.join(c.get(k,'') for k in ('before','quote','after')))) for c in doc['chunks']]
    return encode(texts, cfg)


def save(db, doc, cfg, vectors):
    doc_id = doc['id']
    if len(vectors) != len(doc['chunks']):
        raise VectorError('索引片段数量不完整')
    db.execute('DELETE FROM chunk_vectors WHERE doc=?', (doc_id,))
    db.executemany('INSERT INTO chunk_vectors(doc,chunk,space,vector) VALUES(?,?,?,?)',
                   [(doc_id, c['id'], space(cfg), v.tobytes()) for c,v in zip(doc['chunks'], vectors)])
    db.execute('DELETE FROM vector_errors WHERE doc=?', (doc_id,))


def status(db, cfg):
    counts = dict(db.execute('SELECT doc,count(*) FROM chunk_vectors WHERE space=? GROUP BY doc', (space(cfg),)))
    errors = dict(db.execute('SELECT doc,message FROM vector_errors'))
    return counts, errors


@lru_cache(maxsize=64)
def question_vector(question, settings):
    return encode([question], json.loads(settings))[0]


def search(db, docs, question, cfg):
    scores = {}
    if not docs:
        return scores
    vector = None
    # Each lookup uses the (doc, space) index and only reads the selected sources.
    for doc in dict.fromkeys(docs):
        for cid, buf in db.execute('SELECT chunk,vector FROM chunk_vectors WHERE doc=? AND space=?', (doc,space(cfg))):
            if vector is None:
                vector = question_vector(question, store.dumps(cfg))
            values = array('f')
            values.frombytes(buf)
            if len(values) != len(vector):
                continue
            cosine = sum(a*b for a,b in zip(vector,values))
            if cosine >= cfg['min_cosine']:
                scores[cid] = min(1., cosine)
    return dict(sorted(scores.items(), key=lambda row: (-row[1],row[0]))[:int(cfg['top_k'])])
