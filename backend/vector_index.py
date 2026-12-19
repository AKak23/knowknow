"""Local chunk index using KnowKnow's encoder, enriched inputs and original chunk IDs."""
from array import array
import atexit
from concurrent.futures import Future, TimeoutError as WorkerTimeout
from functools import lru_cache
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import threading
from http.client import HTTPException
from types import SimpleNamespace
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from . import compat, store
from .knowknow_engine.blocks import embed_input


class VectorError(ValueError):
    pass


def config():
    base = json.loads((store.ROOT / 'config/vector.json').read_text())
    custom = Path(compat.setting('VECTOR_CONFIG', store.ROOT / 'config/vector.local.json'))
    if custom.is_file():
        try:
            cfg = dict(base, **json.loads(custom.read_text()))
            if (cfg['provider'] not in ('local','http') or not isinstance(cfg['weights'], dict)
                    or any(not isinstance(cfg[k],str) for k in ('model','revision','python','model_dir','base_url','api_key'))
                    or any(type(cfg[k]) is not int or cfg[k]<1 for k in ('batch_size','dimension','top_k'))
                    or not -1<=cfg['min_cosine']<=1
                    or not all(math.isfinite(v) and v>=0 for v in cfg['weights'].values())):
                raise ValueError()
            return cfg
        except (ValueError, TypeError, OSError, OverflowError):
            # Never silently encode into another vector space on a config error.
            base.update(provider='disabled',error='向量配置有误，已停用向量检索。请检查向量配置文件')
    return base


def space(cfg):
    # A change to the retrieval weights does not invalidate stored vectors.
    keys = ['provider', 'base_url', 'model', 'revision', 'dimension', 'model_dir']
    return hashlib.sha256(store.dumps([cfg[k] for k in keys]).encode()).hexdigest()


class LocalSession:
    """Reuse one local encoder, with serialized pipe access and bounded waits."""
    def __init__(self):
        self.lock = threading.Lock()
        self.process = None
        self.key = None

    def close(self):
        process, self.process = self.process, None
        if process is not None:
            if process.poll() is None:
                process.kill()
            process.wait()
            process.stdin.close()
            process.stdout.close()

    def encode(self, command, env, key, texts, batch):
        if not self.lock.acquire(timeout=5):
            raise VectorError('本地编码器正忙，请稍后重试')
        try:
            if self.key!=key or not self.process or self.process.poll() is not None:
                self.close()
                self.process=subprocess.Popen(command, env=env, text=True, stdin=subprocess.PIPE,
                                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
                self.key=key
            process=self.process
            result=Future()
            def exchange():
                try:
                    process.stdin.write(json.dumps(dict(texts=texts,batch_size=batch))+'\n')
                    process.stdin.flush()
                    result.set_result(json.loads(process.stdout.readline()))
                except Exception as exc:
                    result.set_exception(exc)
            threading.Thread(target=exchange,daemon=True).start()
            return result.result(timeout=max(30,len(texts)*2))
        except (WorkerTimeout, OSError, ValueError) as exc:
            self.close()
            raise VectorError('本地编码器未完成，本次使用词项与图谱，下次请求将重新加载模型') from exc
        finally:
            self.lock.release()


_local = LocalSession()
atexit.register(_local.close)


def encode(texts, cfg):
    if cfg.get('error'):
        raise VectorError(cfg['error'])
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
            env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', HF_HUB_OFFLINE='1',
                       PYTHONPATH=str(store.ROOT/'data/embedding-runtime'))
            command=[python,str(store.ROOT/'backend/vector_worker.py'),str(folder)]
            vectors=_local.encode(command,env,(python,space(cfg)),texts,batch)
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
    except (OSError, ValueError, KeyError, TypeError, OverflowError, HTTPException, subprocess.SubprocessError) as exc:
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


def search(db, docs, question, cfg, *, manifest=None):
    if cfg.get('error'):
        raise VectorError(cfg['error'])
    scores = {}
    if not docs:
        return scores
    vector = None
    # Each lookup uses the (doc, space) index and only reads the selected sources.
    for doc in dict.fromkeys(docs):
        allowed = set(manifest.get(doc, [])) if manifest is not None else None
        for cid, buf in db.execute('SELECT chunk,vector FROM chunk_vectors WHERE doc=? AND space=?', (doc,space(cfg))):
            if allowed is not None and cid not in allowed:
                continue
            if vector is None:
                vector = question_vector(question, store.dumps(cfg))
            values = array('f')
            if len(buf)!=len(vector)*values.itemsize:
                raise VectorError('向量索引不完整，请在文件库重建索引')
            values.frombytes(buf)
            if len(values) != len(vector):
                continue
            cosine = sum(a*b for a,b in zip(vector,values))
            if cosine >= cfg['min_cosine']:
                scores[cid] = min(1., cosine)
    return dict(sorted(scores.items(), key=lambda row: (-row[1],row[0]))[:int(cfg['top_k'])])
