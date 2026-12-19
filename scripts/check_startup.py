"""Exercise the actual CLI, HTTP routes and persistence in temporary profiles."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import ProxyHandler, Request, build_opener


@contextmanager
def launch(folder, *flags):
    env = dict(os.environ, KNOWKNOW_MODEL_CONFIG=os.devnull, KNOWKNOW_VECTOR_CONFIG=os.devnull,
               KNOWKNOW_ONTOLOGY_URL='', HF_HUB_OFFLINE='1')
    proc = subprocess.Popen([sys.executable,'-B','run.py','--port','0','--data-dir',str(folder),*flags],
                            env=env, stdout=subprocess.PIPE, text=True, stderr=subprocess.DEVNULL)
    try:
        output = proc.stdout.readline()
        port = re.search(r':([0-9]+)/',output)
        if not port:
            raise RuntimeError(f'Startup failed for {flags}')
        url = f'http://127.0.0.1:{port[1]}/'
        client = build_opener(ProxyHandler({}))
        def api(route, payload=None):
            data = json.dumps(payload).encode() if payload is not None else None
            req = Request(url+'api/'+route, data=data, headers={'Content-Type':'application/json'})
            with client.open(req,timeout=15) as response:
                return json.load(response)
        assert api('health')['app']=='knowknow-workbench'
        with client.open(url,timeout=5) as page:
            assert 'KnowKnow' in page.read().decode()
        yield api
    finally:
        proc.terminate()
        proc.wait(timeout=15)
        proc.stdout.close()


def run():
    with TemporaryDirectory() as temp:
        root = Path(temp)
        with launch(root/'work') as api:
            empty = api('catalog')
            assert not any(empty[k] for k in ('docs','ontologies','records'))
            api('record', dict(kind='project',id='pilot',rev=0,data=dict(id='pilot',name='试点')))
        with launch(root/'work') as api:
            restored = api('catalog')
            assert [r['id'] for r in restored['records'] if r['kind']=='project']==['pilot']
            assert not restored['docs'] and not restored['ontologies']
        print('Empty workspace and restart verified')
        for mode in ('samples','with-demos','experience'):
            with launch(root/mode, '--'+mode) as api:
                current=api('catalog')
                assert current['experience'] == (mode=='experience')
                assert current['demoFallback'] == (mode=='with-demos')
                assert current['ontologies'] and current['docs']
                assert not any(r['id']=='pilot' for r in current['records'])
                print(mode,len(current['docs']),'files',len(current['ontologies']),'ontologies')


if __name__=='__main__':
    run()
