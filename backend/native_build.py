"""Run the existing KnowKnow NativeBuilder in its own Python runtime."""
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

from . import compat, review_store, store

DEFAULT_ENGINE = compat.engine_path()
CONFIG = store.ROOT/'config/model.local.json'


def settings():
    path = Path(compat.setting('MODEL_CONFIG', CONFIG))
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


def is_mimo_flash(cfg):
    return (urlsplit(cfg.get('base_url','').strip()).hostname == 'api.xiaomimimo.com'
            and cfg.get('model','').strip().lower() == 'mimo-v2.6-flash')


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
        return review_store.task_status(db, json.loads(row[0]))


def extraction_failure(path,token):
    tracker = path.parent/'model-builds'/hashlib.sha256(token.encode()).hexdigest()/'progress.sqlite'
    if not tracker.is_file():
        return None
    try:
        with closing(sqlite3.connect(tracker.resolve().as_uri()+'?mode=ro',uri=True)) as progress:
            total,done,limited = progress.execute("""SELECT COUNT(*),
                COUNT(CASE WHEN status='done' THEN 1 END),
                COUNT(CASE WHEN status='failed' AND error_message LIKE '%输出达到长度上限%' THEN 1 END)
                FROM chunk_progress""").fetchone()
        if limited:
            return f'本次共 {total} 个分块，{done} 个已完成，{limited} 个因模型输出达到长度上限而失败。请缩小单次抽取范围后重试。'
    except sqlite3.Error:
        pass
    return None


def write_state(path, token, **state):
    with store.connection(path,True) as db:
        row = db.execute('SELECT state FROM model_jobs WHERE token=?', (token,)).fetchone()
        old=json.loads(row[0])
        if old.get('deleted') or old['status'] in ('PENDING_REVIEW','COMPLETED'):
            return
        if state['status'] == 'RUNNING':
            state['started'] = old.get('started', time.time())
        if old.get('templateSnapshot') and (state['status']=='RUNNING' or state.get('gatewayFailed')):
            state['templateSnapshot']=old['templateSnapshot']
        db.execute('UPDATE model_jobs SET state=? WHERE token=?',(store.dumps(state),token))


class Jobs:
    def __init__(self, path, use_demos=False):
        self.use_demos = use_demos
        self.path = path
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.active = set()
        self.lock = threading.Lock()

    def submit(self, data):
        if data.get('owner'):
            raise ValueError('更新已有本体请从材料更新入口提交')
        token = data['requestId']
        if not isinstance(token,str) or not 1 <= len(token) <= 100:
            raise ValueError('任务标识无效')
        name = data['name'].strip()
        docs = list(dict.fromkeys(data['docs']))
        if not docs or not name or len(name)>80:
            raise ValueError('请填写本体名称并选择文档')
        fixed = dict(name=name,docs=docs)
        if data.get('preset') == 'broadband':
            fixed = dict(name=name,docs=docs,preset='broadband')
            if 'scope' in data:
                scope = data['scope']
                if not isinstance(scope,list) or not scope or not all(isinstance(k,str) for k in scope):
                    raise ValueError('请选择业务范围')
                fixed['scope'] = sorted(set(scope))
            if data.get('note'):
                fixed['note'] = str(data['note']).strip()
        if data.get('chat'):
            fixed['origin'] = dict(chat=data['chat'], turn=data.get('turn'))
        request = store.dumps(fixed)
        with store.connection(self.path,True) as db:
            existing=db.execute('SELECT request FROM model_jobs WHERE token=?',(token,)).fetchone()
            # Pre-review server versions persisted native requests without an origin.
            if existing and 'origin' not in json.loads(existing[0]):
                fixed.pop('origin', None)
                request = store.dumps(fixed)
            if existing and existing[0]!=request:
                raise store.Conflict('任务对应的材料已发生变化')
            if not existing:
                for key in docs:
                    store.document(db,key)
                if not ready():
                    raise ValueError('请先在 config/model.local.json 配置可访问的模型网关与模型名称')
                state = dict(status='QUEUED',stage='等待模型构建')
                if self.use_demos and data.get('preset')=='broadband':
                    from .demo_support import broadband_business_template
                    state['templateSnapshot']=broadband_business_template(db)
                db.execute('INSERT INTO model_jobs VALUES(?,?,?)',(token,request,store.dumps(state)))
        return self.status(token)

    def resume_pending(self):
        with store.connection(self.path) as db:
            pending = list(db.execute(
                "SELECT token,state FROM model_jobs WHERE json_extract(state,'$.status') IN ('QUEUED','RUNNING') ORDER BY rowid"))
        for token,raw in pending:
            self.schedule(token)

    def schedule(self,token):
        with self.lock:
            if token not in self.active:
                self.active.add(token)
                self.pool.submit(self.run,token)

    def status(self,token):
        state=job_status(self.path,token)
        state.pop('templateSnapshot',None)
        if state['status']=='FAILED' and state.get('gatewayFailed') and self.use_demos:
            return self.recover(token)
        if state['status'] in ('QUEUED','RUNNING'):
            self.schedule(token)
        if state['status']=='FAILED' and not state.get('deleted'):
            detail = extraction_failure(self.path,token)
            if detail:
                state = dict(state,error=detail)
        return state

    def recover(self,token):
        from . import demo_support
        with store.connection(self.path,True) as db:
            row=db.execute('SELECT request,state FROM model_jobs WHERE token=?',(token,)).fetchone()
            request,state=map(json.loads,row)
            if state['status']!='FAILED' or not state.get('gatewayFailed') or state.get('deleted'):
                return state
            docs=request['docs']
            if any(not db.execute('SELECT 1 FROM docs WHERE id=?',(key,)).fetchone() for key in docs):
                return dict(status='FAILED',stage='构建失败',error='来源材料已删除')
            backup=demo_support.build_backup(db,docs)
            if not backup and (request.get('preset')=='broadband' or
                    (len(docs)==1 and demo_support.fingerprints(db,docs)==[demo_support.broadband_template()[3]])):
                snapshot=state.get('templateSnapshot') or demo_support.broadband_business_template(db)
                backup=demo_support.stage_broadband(db,request['name'],docs,snapshot[0]['version'],
                                                       request.get('scope'),request.get('note',''),snapshot,
                                                       job='native:'+token,origin=request.get('origin'))
            if backup:
                backup.update(source='reviewed-fallback',fallbackReason=state['error'])
                db.execute('UPDATE model_jobs SET state=? WHERE token=?',(store.dumps(backup),token))
                return backup
            state.pop('templateSnapshot',None)
            return state

    def run(self,token):
        folder=self.path.parent/'model-builds'/hashlib.sha256(token.encode()).hexdigest()
        try:
            folder.mkdir(parents=True,exist_ok=True)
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
            try:
                if self.use_demos and job_status(self.path,token).get('gatewayFailed'):
                    self.recover(token)
            finally:
                with self.lock:
                    self.active.discard(token)
