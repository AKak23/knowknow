"""Local-only diagnostics. Never send prompts or print model configuration."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
from tempfile import TemporaryFile

from . import native_build, store, vector_index


def fingerprint(root):
    digest = hashlib.sha256()
    for directory in ('src', 'prompts'):
        for f in sorted((root/directory).rglob('*')):
            if not f.is_file() or any(part.startswith('.') or part == '__pycache__' for part in f.relative_to(root).parts):
                continue
            digest.update(f.relative_to(root).as_posix().encode() + b'\0')
            digest.update(hashlib.sha256(f.read_bytes()).digest())
    for f in ('pyproject.toml', 'uv.lock'):
        digest.update(hashlib.sha256((root/f).read_bytes()).digest())
    return digest.hexdigest()


def check(folder):
    failed = []
    def report(name, ok, label, required=False):
        if required and not ok:
            failed.append(name)
        status = '通过' if ok else '失败' if required else '提示'
        print(f'[{status}] {name}  {label}')

    report('Python', sys.version_info >= (3, 9), sys.version.split()[0], True)
    with sqlite3.connect(':memory:') as db:
        try:
            db.execute("SELECT json_valid('{}')")
            ok = True
        except sqlite3.Error:
            ok = False
    report('SQLite JSON', ok, sqlite3.sqlite_version, True)
    files = ('seed/catalog.json', 'web/index.html', 'web/js/service.js', 'config/vector.json')
    absent = [name for name in files if not (store.ROOT/name).is_file()]
    report('工作台资源', not absent, ', '.join(absent) or '就绪', True)
    dest = folder.resolve()
    while not dest.exists() and dest.parent != dest:
        dest = dest.parent
    try:
        with TemporaryFile(dir=dest) as f:
            f.write(b'test')
        path = folder/'workbench.sqlite3'
        writable = not path.exists() or (path.is_file() and os.access(path, os.W_OK))
    except OSError:
        writable = False
    report('数据目录', writable, str(folder), True)
    pdf = shutil.which('pdftotext')
    report('PDF', bool(pdf), pdf or '未安装 pdftotext，可使用 TXT 或 DOCX')
    try:
        cfg = native_build.settings()
        ready = native_build.ready()
        report('模型网关', ready, '已配置，未联网验证' if ready else '未配置，使用本地问答')
    except ValueError:
        cfg = {}
        report('模型网关', False, '配置格式错误')
    try:
        path = Path(cfg.get('engine_dir') or native_build.DEFAULT_ENGINE).expanduser().resolve()
        executable, _ = native_build.runtime(dict(cfg, base_url='http://127.0.0.1', model='offline-check'))
        expected = json.loads((store.ROOT/'config/engine.lock.json').read_text())['sha256']
        same = fingerprint(path) == expected
        report('原生引擎', same, executable + ('，源码与锁文件一致' if same else '，与基线版本不一致'))
    except (OSError, ValueError, subprocess.TimeoutExpired):
        report('原生引擎', False, '源码、依赖或锁文件不可用，请核对 engine_dir 和 python')
    try:
        vector = vector_index.config()
        if vector['provider'] == 'local':
            sample, = vector_index.encode(['工作台离线自检'], vector)
            report('向量', len(sample) == vector['dimension'], f'本地编码 {len(sample)} 维')
        else:
            report('向量', False, '远程向量配置，未联网验证' if vector['provider']=='http' else '配置错误')
    except (OSError, ValueError, vector_index.VectorError):
        report('向量', False, '未通过本地编码，保留文本与图谱检索')
    return int(bool(failed))
