"""Start a writable local demo, seeded once from the verified rehearsal."""
import argparse
import fcntl
import gzip
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


def initialize(directory):
    directory.mkdir(parents=True, exist_ok=True)
    db = directory / 'workbench.sqlite3'
    with (directory / '.startup.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if db.exists():
            return
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
            staging = Path(tmp.name)
        try:
            with gzip.open(HERE / '演示快照.sqlite3.gz', 'rb') as src, staging.open('wb') as dest:
                shutil.copyfileobj(src, dest)
            connection = sqlite3.connect(staging)
            try:
                if connection.execute('PRAGMA integrity_check').fetchone() != ('ok',):
                    raise ValueError('演示快照校验失败')
            finally:
                connection.close()
            staging.replace(db)
        finally:
            staging.unlink(missing_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--offline', action='store_true', help='回放已验证的回答，并关闭远程模型')
    parser.add_argument('--no-open', action='store_true')
    args = parser.parse_args()
    directory = ROOT / 'data' / ('scenario-replay' if args.offline else 'scenario-demo')
    initialize(directory)
    env = os.environ.copy()
    if args.offline:
        env['KNOWKNOW_MODEL_CONFIG'] = os.devnull
        env.update(KNOWKNOW_ONTOLOGY_URL='', KNOWKNOW_VECTOR_CONFIG=os.devnull)
    port = '8767' if args.offline else '8766'
    options = [] if args.no_open else ['--open']
    sys.exit(subprocess.call([sys.executable, str(ROOT / 'run.py'), '--data-dir', str(directory),
                              '--with-demos', '--port', port, *options], env=env))
