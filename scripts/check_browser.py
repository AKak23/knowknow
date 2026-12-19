"""Run the browser regressions on disposable databases and loopback fixtures."""
import os
import re
import subprocess
import sys
from tempfile import TemporaryDirectory


def run():
    env = dict(os.environ, KNOWKNOW_MODEL_CONFIG=os.devnull, KNOWKNOW_VECTOR_CONFIG=os.devnull,
               KNOWKNOW_ONTOLOGY_URL='', HF_HUB_OFFLINE='1', PYTHONDONTWRITEBYTECODE='1',
               no_proxy='localhost,127.0.0.1', NO_PROXY='localhost,127.0.0.1')
    for suite in ('workbench', 'browser', 'model_flow', 'demo_fallback'):
        print('Running', suite, flush=True)
        subprocess.run(['node', 'tests/'+suite+'.cjs'], check=True, env=env)
    with TemporaryDirectory() as tmp:
        server = subprocess.Popen([sys.executable, 'run.py', '--with-demos', '--data-dir', tmp, '--port', '0'],
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env)
        try:
            port = re.search(r':([0-9]+)/', server.stdout.readline())
            if not port:
                raise RuntimeError('Demo server did not start')
            env['KNOWKNOW_REPLAY_URL'] = f'http://127.0.0.1:{port[1]}/'
            subprocess.run(['node', 'tests/demo_replay.cjs'], check=True, env=env)
        finally:
            server.terminate()
            server.wait()


if __name__ == '__main__':
    run()
