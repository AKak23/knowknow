"""Adapter for ontology_ai's local parsePdf/stream job API."""
import json
import os
import re
import uuid
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from . import store

JOBS='/api/v1/ontology_ai/ontology/ai/parsePdf/stream'
FINISHED={'COMPLETED','COMPLETED_WITH_WARNINGS','COMPLETED_WITH_FALLBACK'}
FAILED={'FAILED','EXPIRED','CANCELLED','COMPLETED_NO_RESULT'}


def configured_url():
    value=os.environ.get('KNOWKNOW_ONTOLOGY_URL','').rstrip('/')
    if value:
        parts=urlsplit(value)
        if parts.scheme!='http' or parts.hostname not in ('localhost','127.0.0.1') or parts.path or parts.query or parts.fragment:
            raise ValueError('KNOWKNOW_ONTOLOGY_URL 应是本机服务的 HTTP 根地址')
    return value


def upstream(path, content=None, mime=None):
    url=configured_url()
    if not url:
        raise ValueError('未配置本机 ontology_ai 服务')
    headers={'X-Auth-Tenant-Id':os.environ.get('KNOWKNOW_TENANT_ID','local'),
             'X-Auth-User-Id':os.environ.get('KNOWKNOW_USER_ID','workbench')}
    if mime:
        headers['Content-Type']=mime
    try:
        with urlopen(Request(url+JOBS+path,data=content,headers=headers),timeout=15) as r:
            envelope=json.load(r)
    except HTTPError as e:
        raise ValueError(f'ontology_ai 返回 HTTP {e.code}，请检查服务和租户设置') from e
    except (URLError,TimeoutError,OSError) as e:
        raise ValueError('无法连接本机 ontology_ai，请检查服务地址和进程') from e
    if envelope.get('success') is not True or not isinstance(envelope.get('data'),dict):
        raise ValueError(str(envelope.get('message') or 'ontology_ai 响应缺少 data'))
    return envelope['data']


def submit(db, body):
    token=body['requestId']
    old=db.execute('SELECT status FROM service_jobs WHERE token=?',(token,)).fetchone()
    if old:
        return json.loads(old[0])
    boundary='knowknow-'+uuid.uuid4().hex
    data=bytearray()
    def field(key,value,name=None):
        data.extend(('--'+boundary+'\r\nContent-Disposition: form-data; name="'+key+'"').encode())
        if name:
            data.extend(('; filename="'+name+'"\r\nContent-Type: application/octet-stream').encode())
        data.extend(b'\r\n\r\n'+value+b'\r\n')
    keys=list(dict.fromkeys(body['docs']))
    if not keys or body['mode'] not in ('FAST','DEEP'):
        raise ValueError('请指定构建方式和材料')
    for i,key in enumerate(keys,1):
        d=store.document(db,key)
        # Transport extracted text for every supported source, including seed excerpts.
        text='\n'.join(''.join(c.get(k,'') for k in ('before','quote','text','after')) for c in d['chunks'])
        field('files',(d['name']+'\n'+text).encode(),f'material-{i}.txt')
    field('ontologyName',body['name'].encode())
    field('constructionMode',body['mode'].encode())
    data.extend(('--'+boundary+'--\r\n').encode())
    r=upstream('',bytes(data),'multipart/form-data; boundary='+boundary)
    job=r['jobId']
    if not isinstance(job,str) or not re.fullmatch(r'[a-zA-Z0-9_-]+',job):
        raise ValueError('ontology_ai 返回的任务标识无效')
    status=dict(token=token,status=r['status'],progress=0,stage='queued')
    db.execute('INSERT INTO service_jobs VALUES(?,?,?,?,NULL)',(token,job,store.dumps(keys),store.dumps(status)))
    return status


def poll(db,token):
    row=db.execute('SELECT * FROM service_jobs WHERE token=?',(token,)).fetchone()
    if not row:
        raise ValueError('构建任务不存在')
    status=json.loads(row['status'])
    if row['result'] or status['status'] in FAILED:
        return status
    endpoint='/'+row['job']
    r=upstream(endpoint)
    status=dict(token=token,status=r['status'],stage=r.get('stage',''),progress=r.get('progress',0),error=(r.get('error') or {}).get('message'))
    result=None
    if status['status'] in FINISHED:
        result=upstream(endpoint+'/result')
        status['objects']=[o['objectName'] for o in result.get('objects',[])]
        status['links']=len(result.get('links',[]))
    db.execute('UPDATE service_jobs SET status=?,result=? WHERE token=?',(store.dumps(status),store.dumps(result) if result else None,token))
    return status


def apply_result(db,token,keys,graph):
    row=db.execute('SELECT docs,result FROM service_jobs WHERE token=?',(token,)).fetchone()
    if not row or not row['result'] or set(json.loads(row['docs']))!=set(keys):
        raise ValueError('构建结果尚未就绪或来源材料已变更')
    result=json.loads(row['result'])
    by_name={c['name']:c for c in graph['concepts']}
    for obj in result.get('objects',[]):
        name=obj['objectName']
        if name not in by_name:
            i=len(by_name)
            c=dict(id='concept_'+uuid.uuid4().hex,type='data',name=name,attrs=[],u=.07+.20*(i%5),v=.12+.28*(i//5))
            c['def']=obj.get('objectDesc','')
            graph['concepts'].append(c)
            by_name[name]=c
        node=by_name[name]
        node['attrs']=list(dict.fromkeys(node['attrs']+[a['attributeName'] for a in obj.get('attributes',[]) if a.get('attributeName')]))
    known={(e['source'],e['label'],e['target']) for e in graph['schema']}
    for link in result.get('links',[]):
        a,b=by_name.get(link.get('sourceName')),by_name.get(link.get('targetName'))
        if a and b:
            key=(a['id'],link.get('linkInfo') or '关联',b['id'])
            if key not in known:
                graph['schema'].append(dict(id='s_'+uuid.uuid4().hex,source=key[0],label=key[1],target=key[2]))
                known.add(key)
