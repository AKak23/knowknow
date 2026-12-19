"""Version-scoped exports and explicit preview → create-new imports."""
import base64
from hashlib import sha256
import json
import math
from pathlib import Path
import re

from . import evidence, native_projection, ontology, ontology_formats, policy_rules, store, vector_index

FORMAT = 'knowknow-ontology/1'
LIMIT = 16 * 1024**2
LAYERS = ('concepts','schema','instances','edges','policies')


def export(db, owner, version, fmt):
    info, graph = store.published(db,owner)
    store.check_version(info,version)
    # Older workbench graphs use implicit type links.
    for item in graph['instances']:
        if not item.get('concept'):
            item['concept'] = ontology.TYPES[item['type']]['id']
    stem = re.sub(r'[\x00-\x1f/\\:*?"<>|]', '_', info['name'])[:64]+'-v'+str(version)
    if fmt=='owl':
        return stem+'.owl', ontology_formats.write_owl(info,graph)
    if fmt!='json':
        raise ValueError('请选择 JSON 或 OWL')
    sources, manifest = {}, {}
    instance_ids = {n['id'] for n in graph['instances']}
    for key in graph['docs']:
        name = store.document(db,key)['name']
        manifest[key] = []
        for c in evidence.chunks(db,graph,key):
            manifest[key].append(c['id'])
            sources[c['id']] = dict(file=name, doc=key, section=c.get('section',''), page=c.get('page',1),
                                    text=c.get('quote') or c.get('text',''),
                                    ents=[i for i in c.get('ents',[]) if i in instance_ids])
    # Do not serialize a DB row wholesale: no job payloads, proposals, source
    # binaries, local paths, model settings, drafts or external project links.
    body = {key:graph.get(key,[]) for key in LAYERS}
    body.update(nativeLayout=bool(graph.get('nativeLayout')), docs=list(manifest), evidence=manifest)
    metadata = {k:info[k] for k in ('name','version','desc','template','engine') if k in info}
    archive = dict(format=FORMAT,ontology=metadata,graph=body,sourceChunks=sources)
    return stem+'.json', store.dumps(archive).encode()


def string(value, field, limit=400, empty=False):
    if (not isinstance(value,str) or len(value)>limit or (not empty and not value.strip())
            or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]',value)):
        raise ValueError(f'请检查{field}，应为不超过 {limit} 字的文本')
    return value


def array(value, field):
    if not isinstance(value,list):
        raise ValueError(f'{field} 必须为数组')
    return value


def identity(key):
    if type(key) is int:
        return str(key)
    return string(key,'对象标识',2048)


def resolve(mapping,key,field):
    val = mapping.get(identity(key))
    if val is None:
        raise ValueError(f'{field}引用不存在：{str(key)[:80]}')
    return val


def import_sources(sources):
    if not isinstance(sources,dict) or len(sources)>30000:
        raise ValueError('sourceChunks 应为按片段编号组织的对象，最多 30000 段')
    docs, chunks = {}, {}
    for key,c in sources.items():
        if not isinstance(c,dict):
            raise ValueError('片段内容无效')
        name = string(c.get('file'),'来源名称',500).replace('\\','/').split('/')[-1]
        if not name.strip() or name in ('.','..'):
            raise ValueError('缺少有效的来源文件名')
        group = identity(c.get('doc',name))
        if group not in docs:
            docs[group] = dict(id=ontology.ident('d'), name=name, kind='TXT', chunks=[], pages=0,
                               uploaded=False, updated=store.now(), imported=True)
        doc = docs[group]
        page = c.get('page',1)
        if doc['name']!=name or type(page) is not int or not 1<=page<=1000000:
            raise ValueError('同一文件编号的名称不一致或片段页码无效')
        text = string(c.get('text'),'原文片段',3000000)
        chunk = dict(id=ontology.ident('c'),page=page,text=text,ents=[],
                     section=string(c.get('section',''),'原文章节',2000,True))
        doc['chunks'].append(chunk)
        doc['pages'] = max(doc['pages'],page)
        chunks[identity(key)] = chunk
    for doc in docs.values():
        doc['size'] = f"{sum(len(c['text'].encode()) for c in doc['chunks']):,} B"
    return list(docs.values()), chunks


def normalize(data, warnings):
    g = data.get('graph',data)
    if not isinstance(g,dict):
        raise ValueError('缺少有效 graph')
    if g.get('pnodes') or g.get('pedges'):
        raise ValueError('文件中含待核对对象，请先在来源工作台发布再导入')
    sources = data.get('sourceChunks',{})
    if 'evidence' in g:
        manifest = g['evidence']
        if not isinstance(manifest,dict) or not isinstance(sources,dict):
            raise ValueError('来源清单无效')
        allowed = {}
        for doc,keys in manifest.items():
            for key in array(keys,'来源清单'):
                key = identity(key)
                if key in allowed:
                    raise ValueError('来源清单中有重复的片段')
                allowed[key] = identity(doc)
        if set(sources)!=set(allowed) or any(identity(c.get('doc',allowed[k]))!=allowed[k] for k,c in sources.items()):
            raise ValueError('来源片段与该版本允许的范围不一致')
    docs, chunks = import_sources(sources)
    if g.get('docs') and not docs:
        raise ValueError('文件只包含来源编号，缺少 sourceChunks 原文，无法安全恢复')
    graph = dict(concepts=[],schema=[],instances=[],edges=[],policies=[],pnodes=[],pedges=[],
                 nativeLayout=True, docs=[d['id'] for d in docs])
    graph['evidence'] = {d['id']:[c['id'] for c in d['chunks']] for d in docs}
    rows = {k:ontology_formats.rows(g.get(k,[]),k) for k in LAYERS}
    if sum(map(len,rows.values()))>30000:
        raise ValueError('单次导入最多 30000 个对象和关系，请拆分本体')
    if not rows['concepts'] and not rows['policies'] and not docs and data.get('format')!=FORMAT:
        raise ValueError('未找到可导入的概念或适用条款')
    lookup = {k:{} for k in LAYERS}

    def refs(values):
        return [resolve(chunks,key,'原文片段')['id'] for key in array(values,'片段引用')]

    def add(layer,row,item):
        if 'id' in row:
            key = identity(row['id'])
            if key in lookup[layer]:
                raise ValueError(f'{layer} 编号重复：{key[:80]}')
            lookup[layer][key] = item
        elif layer in ('concepts','instances'):
            raise ValueError(f'{layer} 缺少 id')
        item.update(id=ontology.ident('item'),chunks=refs(row.get('chunks',[])))
        if row.get('manual') is True:
            item['manual'] = True
        elif layer=='edges' and not item['chunks']:
            item['imported'] = True
        for flag in ('ctx','quiet','definitionEdited'):
            if row.get(flag) is True:
                item[flag] = True
        for key in ('curve','loopIndex','u','v'):
            n = row.get(key)
            if type(n) in (float,int) and -100000<n<100000:
                item[key]=n
        graph[layer].append(item)

    for c in rows['concepts']:
        kind = c.get('type','data')
        if kind not in ontology.TYPES:
            raise ValueError(f'未知概念类型 {str(kind)[:60]}，可用 data 表示通用对象')
        attrs = [string(a,'属性名') for a in array(c.get('attrs',[]),'概念属性')]
        add('concepts',c,{'name':string(c.get('name'),'概念名称'), 'type':kind, 'attrs':attrs,
                          'def':string(c.get('def',''),'概念定义',50000,True)})
    for n in rows['instances']:
        ref = n['concept'] if 'concept' in n else 'C_'+n.get('type','data')
        parent = resolve(lookup['concepts'],ref,'实例所属概念')
        props = n.get('props',{})
        if not isinstance(props,dict):
            raise ValueError('实例 props 必须为属性对象')
        for key,value in props.items():
            string(key,'属性名')
            if isinstance(value,str):
                string(value,'属性值',1000000,True)
            elif type(value) not in (int,float,bool) or not math.isfinite(value):
                raise ValueError('属性值须为文本、数字或布尔值')
        item = dict(name=string(n.get('name'),'实例名称'),type=parent['type'],concept=parent['id'],props=props)
        item['propChunks'] = {string(key,'属性名'):refs(keys) for key,keys in n.get('propChunks',{}).items()}
        item['scopeConcepts'] = [resolve(lookup['concepts'],k,'规则范围')['id']
                                 for k in array(n.get('scopeConcepts',[]),'规则范围')]
        for field in ('aliases','editedProps'):
            item[field] = [string(v,field) for v in array(n.get(field,[]),field)]
        add('instances',n,item)
    for layer in ('concepts','instances'):
        if any('u' not in n or 'v' not in n for n in graph[layer]):
            native_projection.layout(graph[layer])
    patterns = {}
    for layer,nodes in [('schema','concepts'),('edges','instances')]:
        for e in rows[layer]:
            a,b = [resolve(lookup[nodes],e.get(k),'关系端点') for k in ('source','target')]
            label = string(e.get('label'),'关系名称')
            item = dict(source=a['id'],target=b['id'],label=label)
            if layer=='edges':
                if e.get('schema') is not None:
                    pattern = resolve(lookup['schema'],e['schema'],'关系类型')
                    if pattern['label']!=label:
                        raise ValueError('实例关系与关系类型名称不一致：'+label)
                    if (a['concept'],b['concept'])!=(pattern['source'],pattern['target']):
                        warnings.append('部分实例关系的端点类型与原定义不同，已保留文件中的显式关系，请核对。')
                else:
                    key = (a['concept'],label,b['concept'])
                    if key not in patterns:
                        patterns[key]=dict(source=key[0],target=key[2],label=label)
                        add('schema',{},patterns[key])
                    pattern=patterns[key]
                item['schema']=pattern['id']
            add(layer,e,item)
            if layer=='schema':
                patterns[a['id'],label,b['id']]=item
    for key,raw in sources.items():
        chunks[key]['ents'] = [lookup['instances'][identity(k)]['id'] for k in array(raw.get('ents',[]),'片段对象')
                               if identity(k) in lookup['instances']]
    # Only a complete source sentence may grant permission or supersede a clause.
    clauses = {(r['chunk'],r['quote']):r['policy'] for r in policy_rules.candidates(docs)
               if not r['policy'].get('error')} if rows['policies'] else {}
    for row in rows['policies']:
        chunk = resolve(chunks,row.get('chunk'),'条款依据')
        quote = string(row.get('quote'),'条款原文',10000)
        rule = clauses.get((chunk['id'],quote))
        if rule is None:
            raise ValueError('条款与来源片段不一致，请核对原文')
        if any(k in row and row[k]!=v for k,v in rule.items()):
            raise ValueError('条款字段与原文不一致：'+rule['code'])
        graph['policies'].append(dict(rule,chunk=chunk['id'],quote=quote))
    policy_rules.validate(graph)
    if not docs:
        warnings.append('没有随附原文。可浏览和编辑本体，问答仅提供可核对的本体记录。')
    return graph,docs


def preview_rows(graph,docs):
    names = {n['id']:n['name'] for key in ('concepts','instances') for n in graph[key]}
    return dict(concepts=[' · '.join(filter(None,[c['name'],'、'.join(c['attrs']),c['def']])) for c in graph['concepts']],
                schema=[f"{names[e['source']]} —{e['label']}→ {names[e['target']]}" for e in graph['schema']],
                instances=[' · '.join([names[n['concept']],n['name'],*(f'{k} = {v}' for k,v in n['props'].items())])
                           for n in graph['instances']],
                edges=[f"{names[e['source']]} —{e['label']}→ {names[e['target']]}" for e in graph['edges']],
                policies=[p['quote'] for p in graph['policies']],
                docs=[f"{d['name']} · {len(d['chunks'])} 段\n"+'\n'.join(c['text'] for c in d['chunks']) for d in docs])


def previous(db,token,body):
    prior = db.execute('SELECT body,result FROM requests WHERE id=?',(token,)).fetchone()
    if prior:
        result = json.loads(prior['result'])
        if prior['body']!=body:
            raise store.Conflict('该导入请求已用于其他内容，请重新预览')
        if not db.execute('SELECT 1 FROM versions WHERE owner=?',(result['id'],)).fetchone():
            raise store.Conflict('本次导入的本体已删除，请重新预览')
        return result


def run(path,data):
    if data.get('action') not in ('preview','confirm'):
        raise ValueError('请先预览本体，再确认导入')
    raw = base64.b64decode(data['content'],validate=True)
    if not 0<len(raw)<=LIMIT:
        raise ValueError('请选择非空文件，最大 16 MiB')
    proof = sha256(raw).hexdigest()
    try:
        archive,fmt,warnings = ontology_formats.read(raw.decode('utf-8-sig'))
        graph,docs = normalize(archive,warnings)
        meta = archive.get('ontology',archive)
        name = string(meta.get('name') or Path(data['filename']).stem, '本体名称',500).strip()
        desc = string(meta.get('desc',''),'简介',100000,True)
        template = string(meta.get('template') or fmt,'模板名称',500)
        source_version = meta.get('version')
        if type(source_version) is not int or source_version<1:
            source_version = None
    except UnicodeDecodeError:
        raise ValueError('请使用 UTF-8 编码的本体文件') from None
    except (AttributeError,TypeError,KeyError,RecursionError,OverflowError) as exc:
        raise ValueError('本体文件字段缺失或类型不正确，请核对示例格式') from exc
    if data['action']=='preview':
        return dict(proof=proof, name=name[:80], format=fmt, sourceVersion=source_version,
                    desc=desc, rows=preview_rows(graph,docs),
                    warnings=list(dict.fromkeys(warnings)), chunks=sum(len(d['chunks']) for d in docs))
    if data.get('proof')!=proof:
        raise store.Conflict('文件内容已变化，请重新预览')
    title = string(data.get('name'),'本体名称',80).strip()
    projects = data.get('projects',[])
    token = 'ontology-import:'+string(data.get('requestId'),'导入请求标识',120)
    body = store.dumps([proof,title,projects])
    with store.connection(path) as db:
        saved = previous(db,token,body)
        if saved:
            return saved
        store.check_projects(db,projects)
    # Encoding can take time. Keep it outside the write transaction and local only.
    cfg = vector_index.config()
    vectors, errors = {}, {}
    for doc in docs:
        doc['projects']=projects
        if cfg['provider']!='local':
            errors[doc['id']]='导入时只使用本地向量服务，可手动重建索引'
            continue
        try:
            vectors[doc['id']]=vector_index.prepare(doc,cfg)
        except vector_index.VectorError as exc:
            errors[doc['id']]=str(exc)
    with store.connection(path,True) as db:
        saved = previous(db,token,body)
        if saved:
            return saved
        store.check_projects(db,projects)
        if db.execute("""SELECT 1 FROM versions v WHERE json_extract(v.info,'$.name')=?
                          AND v.v=(SELECT MAX(v) FROM versions WHERE owner=v.owner)""",(title,)).fetchone():
            raise store.Conflict('已有同名本体，请调整名称后再导入')
        for doc in docs:
            db.execute('INSERT INTO docs VALUES(?,?,NULL)',(doc['id'],store.dumps(doc)))
            if doc['id'] in errors:
                db.execute('INSERT INTO vector_errors VALUES(?,?)',(doc['id'],errors[doc['id']]))
            else:
                vector_index.save(db,doc,cfg,vectors[doc['id']])
        info = dict(id=ontology.ident('o'), name=title, version=0, owner='本地用户', template=template,
                    desc=desc, imported=True, engine='evidence_first')
        diff = [['+','导入格式',fmt],['+','来源摘录',str(len(docs))+' 份']]
        if source_version:
            diff.append(['+','来源版本',f'{name} v{source_version}'])
        result = store.publish(db,info,graph,'导入本体',diff,operation='import')
        if projects and not docs:
            store.record(db,'ontology-projects',info['id'],0,projects)
        result['indexErrors'] = len(errors)
        db.execute('INSERT INTO requests VALUES(?,?,?)',(token,body,store.dumps(result)))
        return result
