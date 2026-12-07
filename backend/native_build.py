"""Run the existing KnowKnow NativeBuilder in its own Python runtime."""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit

from . import store

DEFAULT_ENGINE = store.ROOT.parent/'knowknow-local-dev/ontology_ai/app/unstructured/backend'
CONFIG = store.ROOT/'config/model.local.json'


def settings():
    path = Path(os.environ.get('KNOWKNOW_MODEL_CONFIG', CONFIG))
    if not path.is_file():
        return {}
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(value, dict) or any(not isinstance(v,str) for v in value.values()):
            raise ValueError()
    except (ValueError, OSError):
        raise ValueError('模型配置文件格式错误，请核对 config/model.local.json') from None
    return value


def is_kimi_coding(cfg):
    return (urlsplit(cfg.get('base_url', '').strip()).hostname == 'api.kimi.com'
            and cfg.get('model', '').strip() == 'kimi-for-coding')


def ready():
    try:
        cfg = settings()
    except ValueError:
        return False
    return bool(cfg.get('base_url','').strip() and cfg.get('model','').strip())


def runtime(cfg):
    endpoint = urlsplit(cfg.get('base_url','').strip())
    if not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment or (
        endpoint.scheme != 'https' and not (endpoint.scheme == 'http' and endpoint.hostname in ('localhost','127.0.0.1','::1'))
    ):
        raise ValueError('请填写模型网关 HTTPS 根地址（含服务要求的 /v1），本机服务也支持 HTTP')
    if not cfg.get('model','').strip():
        raise ValueError('请在 config/model.local.json 填写模型名称')
    src = Path(cfg.get('engine_dir') or DEFAULT_ENGINE).expanduser().resolve()/'src'
    if not (src/'ontology_construct/construction/builder.py').is_file():
        raise ValueError('未找到 ontology_construct 引擎，请检查 engine_dir')
    candidates = [cfg['python']] if cfg.get('python') else [
        store.ROOT/'.venv/bin/python', Path.home()/'miniconda3/bin/python3', shutil.which('python3.12'), sys.executable]
    env = {**os.environ,'PYTHONPATH':str(src),'PYTHONDONTWRITEBYTECODE':'1'}
    for candidate in candidates:
        if not candidate or not Path(candidate).is_file():
            continue
        test = subprocess.run([str(candidate),'-c','from ontology_construct.construction.builder import NativeBuilder'],env=env,
                              stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
        if test.returncode==0:
            return str(candidate),env
    raise ValueError('构建引擎缺少 Python 运行环境，请按 README 安装依赖并设置 python')


def job_status(path, token):
    with store.connection(path) as db:
        row = db.execute('SELECT state FROM model_jobs WHERE token=?',(token,)).fetchone()
        if not row:
            raise ValueError('找不到模型构建任务')
        return json.loads(row[0])


def write_state(path, token, **state):
    with store.connection(path,True) as db:
        if state['status'] == 'RUNNING':
            row = db.execute('SELECT state FROM model_jobs WHERE token=?', (token,)).fetchone()
            state['started'] = json.loads(row[0]).get('started', time.time())
        db.execute('UPDATE model_jobs SET state=? WHERE token=?',(store.dumps(state),token))


class Jobs:
    def __init__(self, path, use_demos=False):
        self.use_demos = use_demos
        self.path = path
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.active = set()
        self.lock = threading.Lock()

    def submit(self, data):
        token = data['requestId']
        if not isinstance(token,str) or not 1 <= len(token) <= 100:
            raise ValueError('任务标识无效')
        name = data['name'].strip()
        docs = list(dict.fromkeys(data['docs']))
        if not docs or not name or len(name)>80:
            raise ValueError('请填写本体名称并选择文档')
        request = store.dumps(dict(name=name,docs=docs))
        with store.connection(self.path,True) as db:
            existing=db.execute('SELECT request FROM model_jobs WHERE token=?',(token,)).fetchone()
            if existing and existing[0]!=request:
                raise store.Conflict('任务对应的材料已发生变化')
            if not existing:
                state = dict(status='QUEUED',stage='等待构建')
                if not ready():
                    from .demo_support import build_backup
                    state = build_backup(db,docs) if self.use_demos else None
                    if not state:
                        raise ValueError('请先配置模型。当前材料没有匹配到已核验版本。')
                for key in docs:
                    store.document(db,key)
                db.execute('INSERT INTO model_jobs VALUES(?,?,?)',(token,request,store.dumps(state)))
        return self.status(token)

    def status(self,token):
        state=job_status(self.path,token)
        if state['status']=='FAILED' and self.use_demos and not state.get('deleted'):
            from .demo_support import build_backup
            with store.connection(self.path,True) as db:
                request=json.loads(db.execute('SELECT request FROM model_jobs WHERE token=?',(token,)).fetchone()[0])
                backup=build_backup(db,request['docs'])
                if backup:
                    db.execute('UPDATE model_jobs SET state=? WHERE token=?',(store.dumps(backup),token))
                    return backup
        if state['status'] in ('QUEUED','RUNNING'):
            with self.lock:
                if token not in self.active:
                    self.active.add(token)
                    self.pool.submit(self.run,token)
            if self.use_demos and state.get('started', time.time()) <= time.time() - 150:
                from .demo_support import build_backup
                with store.connection(self.path) as db:
                    request = json.loads(db.execute('SELECT request FROM model_jobs WHERE token=?', (token,)).fetchone()[0])
                    backup = build_backup(db, request['docs'])
                    if backup:
                        return dict(backup, background=True)
        return state

    def run(self,token):
        folder=self.path.parent/'model-builds'/hashlib.sha256(token.encode()).hexdigest()
        folder.mkdir(parents=True,exist_ok=True)
        try:
            # A second server opening the same data directory must not dispatch the job twice.
            import fcntl
            with (folder/'worker.lock').open('a') as lock:
                try:
                    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:
                    return
                if job_status(self.path,token)['status'] not in ('QUEUED','RUNNING'):
                    return
                python,env=runtime(settings())
                write_state(self.path,token,status='RUNNING',stage='启动自动构建引擎')
                result=subprocess.run([python,'-m','backend.native_worker',str(self.path.resolve()),token,str(folder.resolve())],
                                      cwd=store.ROOT,env=env,pass_fds=(lock.fileno(),),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=3600)
                if result.returncode:
                    raise ValueError('构建进程异常退出，请检查 Python 运行环境')
        except (OSError,ValueError,subprocess.SubprocessError) as exc:
            write_state(self.path,token,status='FAILED',stage='构建失败',error='模型构建超时，请检查网关、余额或缩小材料范围' if isinstance(exc,subprocess.TimeoutExpired) else str(exc))
        finally:
            with self.lock:
                self.active.discard(token)
