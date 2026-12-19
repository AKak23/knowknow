#!/usr/bin/env python3
"""Local entry point. Serves only the static application and its JSON API."""
import argparse
import base64
import json
import mimetypes
import re
import socket
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit
from backend import compat, ontology_exchange
from backend import answer_methods, encyclopedia, file_operations, build_reviews, evidence, store, documents, ontology, retrieval, ontology_service, native_build, vector_index, wiki_library, library_management, source_removal, chat_updates, chat_context

WEB=store.ROOT/'web'
FILE_LIMIT=16*1024**2
LOCAL_DOMAIN = 'knowknow.cmit.cmcc'


def browser_url(port):
    try:
        if set(socket.gethostbyname_ex(LOCAL_DOMAIN)[2]) == {'127.0.0.1'}:
            return f'http://{LOCAL_DOMAIN}:{port}/'
    except OSError:
        pass
    return f'http://127.0.0.1:{port}/'


class Handler(BaseHTTPRequestHandler):
    def query_event(self, event):
        self.wfile.write((store.dumps(event)+'\n').encode())
        self.wfile.flush()

    def start_query_stream(self):
        self.send_response(200)
        self.send_header('Content-Type','application/x-ndjson; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Connection','close')
        self.end_headers()
        self.close_connection = True
        self.query_stream = True

    def query_progress(self, stage, **detail):
        if self.query_stream:
            self.query_event(dict(type='progress', stage=stage, **detail))

    def reply(self, status, raw, mime='application/json; charset=utf-8', **headers):
        if self.query_stream:
            data = json.loads(raw)
            return self.query_event(dict(type='error', error=data['error']))
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(raw)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        for k,v in headers.items():
            self.send_header(k,v)
        self.end_headers()
        self.wfile.write(raw)

    def handle_one(self, post=False):
        self.query_stream = False
        path=unquote(urlsplit(self.path).path)
        if self.headers.get('Host','').split(':')[0].lower() not in ('127.0.0.1','localhost',LOCAL_DOMAIN):
            return self.reply(403,b'Local host required','text/plain')
        try:
            if not post and not path.startswith('/api/'):
                file=(WEB/(path.lstrip('/') or 'index.html')).resolve()
                if WEB not in file.parents or not file.is_file() or any(p.startswith('.') for p in file.relative_to(WEB).parts):
                    return self.reply(404,b'Not found','text/plain')
                return self.reply(200,file.read_bytes(),mimetypes.guess_type(file.name)[0] or 'application/octet-stream')
            if post:
                origin=self.headers.get('Origin')
                if origin and origin!='http://'+self.headers['Host']:
                    return self.reply(403,b'Origin mismatch','text/plain')
                size=int(self.headers.get('Content-Length','0'))
                if size<1 or size>FILE_LIMIT*4//3+65536:
                    return self.reply(413,b'{"error":"Request size exceeds limit"}')
                if self.headers.get_content_type()!='application/json':
                    return self.reply(415,b'{"error":"JSON required"}')
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict):
                    raise ValueError('请求体必须是对象')
            if post and path=='/api/ontology-import':
                result=ontology_exchange.run(self.server.db,data)
                return self.reply(200,store.dumps(result).encode())
            if not post and path=='/api/ontology-export':
                query=parse_qs(urlsplit(self.path).query)
                fmt=query.get('format',['json'])[0]
                with store.connection(self.server.db) as db:
                    name,raw=ontology_exchange.export(db,query['owner'][0],int(query['version'][0]),fmt)
                mime='application/rdf+xml' if fmt=='owl' else 'application/json'
                return self.reply(200,raw,mime+'; charset=utf-8',
                                  **{'Content-Disposition':"attachment; filename*=UTF-8''"+quote(name,safe='')})
            if post and path in ('/api/upload','/api/inspect-attachment'):
                raw=base64.b64decode(data['content'],validate=True)
                name=Path(data['name']).name.strip()
                if not name or len(raw)>FILE_LIMIT:
                    raise ValueError('每个文件最大 16 MiB')
                doc=documents.parse(name,raw)
                if path=='/api/inspect-attachment':
                    return self.reply(200,store.dumps(dict(chunks=doc['chunks'])).encode())
                doc.update(projects=data.get('projects',[]),updated=store.now(),
                           directory=str(data.get('directory',''))[:400])
            if post and path=='/api/recut':
                return self.reply(200, store.dumps(file_operations.recut(self.server.db,data)).encode())
            if post and path in ('/api/upload','/api/reindex'):
                if path == '/api/reindex':
                    with store.connection(self.server.db) as db:
                        doc = store.document(db, data['id'])
                cfg = vector_index.config()
                vector_error = ''
                try:
                    embeddings = vector_index.prepare(doc,cfg)
                except vector_index.VectorError as err:
                    vector_error = str(err)
            if post and path=='/api/edit-intent':
                from backend.model_changes import edit_intent
                return self.reply(200,store.dumps(edit_intent(data)).encode())
            if post and path=='/api/material':
                if data.get('preview') is not True:
                    raise store.Conflict('请先生成候选，再通过核对接口确认发布')
                return self.reply(200,store.dumps(build_reviews.material_preview(self.server.db,data)).encode())
            if post and path in ('/api/model-build','/api/model-status'):
                result=(self.server.jobs.submit(data) if path.endswith('build') else self.server.jobs.status(data['token']))
                return self.reply(200,store.dumps(result).encode())
            with store.connection(self.server.db,post and path not in ('/api/query','/api/reviews','/api/review','/api/trial','/api/vector-search','/api/wiki','/api/project-search','/api/compare-retrieval','/api/file-impact')) as db:
                if not post and path=='/api/health':
                    result={'status':'ok','app':'knowknow-workbench','database':str(self.server.db.resolve())}
                elif not post and path=='/api/catalog':
                    result=store.catalog(db)
                    result['previousName'] = compat.PREVIOUS_NAME
                    result['workspace'],result['previousWorkspace']=compat.workspace_tokens(self.server.db)
                    result['experience']=getattr(self.server,'experience',False)
                    result['chatDrafts']=[dict(id=r['id'],owner=r['owner'],chat=r['chat'],base=r['base'],active=bool(r['active']),graph=json.loads(r['graph'])) for r in db.execute('SELECT * FROM chat_edits')]
                    cfg = vector_index.config()
                    counts, errors = vector_index.status(db,cfg)
                    for doc_info in result['docs']:
                        key = doc_info['id']
                        doc_info['index'] = dict(count=counts.get(key,0),error=cfg.get('error') or errors.get(key,''),model=cfg['model'],
                                                 dimension=cfg['dimension'])
                    result['serviceBuild']=bool(ontology_service.configured_url())
                    result['modelBuild']=native_build.ready()
                    result['demoFallback']=self.server.jobs.use_demos
                    if self.server.jobs.use_demos:
                        from backend.demo_support import sample_questions
                        result['demoQuestions']=sample_questions(db)
                        template=result['graphs'].get('o1',store.SEED['graphs']['o1'])
                        result['broadbandScopes']=[[n['id'],n['name'],True] for n in template['instances'] if n['type']=='scenario']
                elif not post and path.startswith('/api/original/'):
                    r=db.execute('SELECT data,original FROM docs WHERE id=?',(path.split('/')[-1],)).fetchone()
                    if not r or r['original'] is None:
                        return self.reply(404,b'Original unavailable','text/plain')
                    return self.reply(200,r['original'],'application/octet-stream',**{'Content-Disposition':"attachment; filename*=UTF-8''"+quote(json.loads(r['data'])['name'])})
                elif not post and path.startswith('/api/document-text/'):
                    row = db.execute('SELECT data,original FROM docs WHERE id=?',(path.split('/')[-1],)).fetchone()
                    if not row:
                        raise ValueError('文件不存在')
                    source = json.loads(row['data'])
                    pages = documents.read_pages(source['name'],row['original'],format_triples=False) if row['original'] is not None else []
                    result = dict(pages=pages)
                elif post and path in ('/api/upload','/api/reindex'):
                    if path=='/api/upload':
                        store.check_projects(db,doc['projects'])
                        db.execute('INSERT INTO docs VALUES(?,?,?)',(doc['id'],store.dumps(doc),raw))
                    store.document(db,doc['id'])
                    if vector_error:
                        db.execute('INSERT OR REPLACE INTO vector_errors VALUES(?,?)',(doc['id'],vector_error))
                    else:
                        vector_index.save(db,doc,cfg,embeddings)
                    result={'id':doc['id'],'indexed':not vector_error,'error':vector_error}
                elif post and path=='/api/file-assign':
                    result=file_operations.assign(db,data)
                elif post and path=='/api/file-lineage':
                    result=file_operations.lineage(db,data)
                elif post and path=='/api/wiki-revise':
                    result=encyclopedia.revise(db,data)
                elif post and path=='/api/wiki':
                    result=wiki_library.pages(db,data['project'])
                elif post and path=='/api/compare-retrieval':
                    result=retrieval.compare_published(db,data)
                elif post and path=='/api/project-search':
                    result=retrieval.project_search(db,data)
                elif post and path=='/api/vector-search':
                    docs = data['docs']
                    q = data['question'].strip()
                    if not isinstance(docs,list) or not q or len(q)>3000:
                        raise ValueError('请选择文件并输入查询')
                    visible=evidence.published_documents(db,{key:store.document(db,key) for key in docs})
                    manifest={key:[c['id'] for c in d['chunks']] for key,d in visible.items()}
                    result=vector_index.search(db,list(visible),q,vector_index.config(),manifest=manifest)
                elif post and path=='/api/service-build':
                    result=ontology_service.submit(db,data)
                elif post and path=='/api/service-status':
                    result=ontology_service.poll(db,data['token'])
                elif post and path=='/api/query':
                    if self.headers.get('Accept') == 'application/x-ndjson':
                        self.start_query_stream()
                    data['project']=evidence.project_for_request(db,data)
                    self.query_progress('context')
                    private=chat_updates.snapshots(db,data.get('chat'),data['scopes'],data.get('drafts')) if data.get('chat') else {}
                    query,history=chat_context.prepare(db,data,private)
                    self.query_progress('retrieving')
                    result=retrieval.query(db,dict(data,question=query),private)
                    answer_methods.metric(data['question'],result,history,query)
                    method=answer_methods.method(db, data)
                    answer_methods.apply(result, method)
                    if query!=data['question'].strip():
                        result['contextQuery']=query
                    result['private']=bool(private)
                    self.query_progress('evidence',count=len({r['chunk'] for r in result['results']}),
                                        preview=result if data.get('previewEvidence') else None)
                elif post and path=='/api/trial':
                    result=build_reviews.BuildReviews(db).trial(data)
                elif post and path=='/api/reviews':
                    result=build_reviews.listing(db,data)
                elif post and path=='/api/review':
                    result=build_reviews.BuildReviews(db).detail(data['proposal'])[1]
                elif post and path in ('/api/review-decision','/api/version','/api/chat-update'):
                    action={'/api/review-decision':build_reviews.decide,'/api/version':ontology.edit,'/api/chat-update':chat_updates.change}[path]
                    key=data.get('requestId')
                    if path=='/api/review-decision':
                        if not isinstance(key,str) or not key or len(key)>200:
                            raise ValueError('请提供核对提交标识')
                        key='review:'+key
                    prior=db.execute('SELECT body,result FROM requests WHERE id=?',(key,)).fetchone() if key else None
                    if prior:
                        if json.loads(prior['body'])!=data:
                            raise store.Conflict('同一次提交已使用不同内容保存')
                        result=json.loads(prior['result'])
                        if db.execute("SELECT 1 FROM records WHERE kind='deleted-ontology' AND id=?",(result.get('id'),)).fetchone():
                            raise store.Conflict('该提交创建或更新的本体已删除')
                    else:
                        result=action(db,data)
                        if key:
                            db.execute('INSERT INTO requests VALUES(?,?,?)',(key,store.dumps(data),store.dumps(result)))
                elif post and path=='/api/file-impact':
                    result=source_removal.impact(db,data['id'])
                elif post and path=='/api/project-files':
                    result=library_management.add_files(db,data['project'],data['docs'])
                elif post and path=='/api/file-delete':
                    result=source_removal.delete(db,data['id'],data['expected'])
                elif post and path=='/api/library-delete':
                    result=library_management.delete(db,data['kind'],data['id'],data['revision'])
                elif post and path=='/api/ontology-name':
                    result=library_management.rename(db,data)
                elif post and path=='/api/record':
                    if data['kind'] not in ('chat','project','agent','membership','wiki','ontology-projects') or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',data['id']):
                        raise ValueError('无效记录')
                    result={'rev':store.record(db,data['kind'],data['id'],data['rev'],data['data'])}
                else:
                    return self.reply(404,b'{"error":"Unknown endpoint"}')
            if path=='/api/query':
                from backend.model_qa import synthesize
                if data.get('trialMethod') is not None:
                    result['source']='read-only-trial'
                elif result.get('metric'):
                    result['source']='checked-ratio'
                else:
                    result['source']=synthesize(data['question'],result,timeout=60,history=history,progress=self.query_progress)
                if result['source']=='gateway-failed' and self.server.jobs.use_demos and not private and not data.get('drafts') and not data.get('project'):
                    from backend.demo_support import preset_answer
                    with store.connection(self.server.db) as db:
                        backup=preset_answer(db,query,data['scopes'])
                    if backup and backup['versions']==result['versions']:
                        result=dict(backup,preset=True,source='reviewed-fallback',private=False,
                                    modelNotice='模型网关访问失败，本次显示已核验回答及其原文。')
                        answer_methods.apply(result, method)
                        if query!=data['question'].strip():
                            result['contextQuery']=query
            if self.query_stream:
                return self.query_event(dict(type='answer', answer=result))
            self.reply(200,store.dumps(result).encode())
        except (BrokenPipeError, ConnectionResetError):
            return
        except ontology_service.Unavailable as e:
            self.reply(503,store.dumps({'error':str(e)}).encode())
        except store.Conflict as e:
            self.reply(409,store.dumps({'error':str(e)}).encode())
        except (ValueError,KeyError,TypeError,IndexError) as e:
            self.reply(400,store.dumps({'error':str(e)}).encode())
        except Exception:
            traceback.print_exc()
            self.reply(500,store.dumps({'error':'服务处理失败，请查看启动终端日志'}).encode())

    def do_GET(self):
        self.handle_one()

    def do_POST(self):
        self.handle_one(True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--data-dir',type=Path)
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument('--samples',action='store_true',help='双本体样例库')
    modes.add_argument('--with-demos',action='store_true',help='场景演示库')
    parser.add_argument('--check',action='store_true',help='离线检查开发环境，不创建工作库')
    modes.add_argument('--experience',action='store_true',help='离线体验库，独立存储模拟数据')
    parser.add_argument('--open',action='store_true')
    args=parser.parse_args()
    mode='experience' if args.experience else 'demo' if args.with_demos else 'samples' if args.samples else 'work'
    folder=args.data_dir or store.ROOT/'data'/dict(experience='experience-1.0',demo='demos',samples='samples',work='')[mode]
    path=folder/'workbench.sqlite3'
    if args.check:
        from backend.preflight import check
        raise SystemExit(check(folder))
    demos=args.with_demos
    try:
        if args.experience:
            from backend.experience import initialize
            initialize(path)
        else:
            store.init(path,seed=mode!='work',profile=mode)
            if demos:
                from backend.demo_support import install
                install(path)
    except ValueError as error:
        parser.error(str(error))
    try:
        httpd=ThreadingHTTPServer(('127.0.0.1',args.port),Handler)
    except OSError as error:
        import errno
        if error.errno!=errno.EADDRINUSE:
            raise
        url=f'http://127.0.0.1:{args.port}/'
        if args.open:
            from urllib.request import urlopen
            try:
                with urlopen(url+'api/health',timeout=2) as response:
                    health=json.load(response)
                if health.get('app')=='knowknow-workbench' and health.get('database')==str(path.resolve()):
                    import webbrowser
                    webbrowser.open(url if args.experience else browser_url(args.port))
                    return
            except (OSError,ValueError):
                pass
        parser.exit(1,f'端口 {args.port} 已被占用，可使用 --port 指定其他端口。\n')
    with httpd as server:
        server.db=path
        server.jobs=native_build.Jobs(path,demos)
        server.jobs.resume_pending()
        server.experience=args.experience
        url=f'http://127.0.0.1:{server.server_port}/' if args.experience else browser_url(server.server_port)
        print(f'KnowKnow 工作台 {url}\n数据文件 {path}\n按 Ctrl+C 停止。',flush=True)
        if args.open:
            import webbrowser
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass

if __name__=='__main__':
    main()
