"""Scope-bound graph traversal and evidence retrieval, merged using KnowKnow RRF."""
import re
from collections import Counter, defaultdict, deque, namedtuple
from math import fsum, log
from . import vector_index, synthesis, evidence, policy_retrieval
from .business_terms import abbreviated_names
from .graph_query import grounded_routes
from .store import published, project_documents
from .knowknow_engine.fusion import rrf_fuse, dedupe_by_doc

Hit = namedtuple('Hit','chunk_id rank')
Source = namedtuple('Source','doc_id')
STOP = re.compile(r'请问|哪些|什么|怎么|如何|是否|需要|可以|它们|这个|这些|本体|一下|相关|以及|有关|分别|经过|告诉我')
FEES = re.compile('收费|费用|多少钱|资费|价格')
# Device and batch IDs often appear inside a longer Chinese display name.
ENTITY_CODE = re.compile(r'(?<![a-z0-9_-])[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?![a-z0-9_-])', re.I)

def identifiers(text):
    return {code for code in ENTITY_CODE.findall(text.casefold()) if re.search(r'\d',code)}


def mentions(node, text):
    codes = None
    for label in (node['name'], *node.get('aliases', [])):
        if not label:
            continue
        if not ENTITY_CODE.search(label) and label.casefold() in text.casefold():
            return True
        if any(alias in text for alias in abbreviated_names(label)):
            return True
        if codes is None:
            codes = set(ENTITY_CODE.findall(text.casefold()))
        if codes.intersection(ENTITY_CODE.findall(label.casefold())):
            return True
    return False


def terms(text):
    pieces = re.findall(r'[a-z0-9_]+|[\u3400-\u9fff]+', STOP.sub(' ',text.lower()))
    return {t for p in pieces for t in ([p] if p.isascii() or len(p)<2 else [p[i:i+2] for i in range(len(p)-1)])}


def lexical_scorer(question, texts):
    """Shared by project baselines and scoped QA. Stable across Python hash seeds."""
    q = terms(question)
    words = {key: terms(text) for key, text in texts.items()}
    df = Counter(t for ts in words.values() for t in ts)
    weights = {t: 1 + log((len(words)+1)/(df[t]+1)) for t in q}

    def relevance(ws):
        return fsum(weights[t] for t in ws & q)

    return {key: relevance(ws) for key, ws in words.items()}, relevance


def search_one(db, owner, question, dense=None, weights=None, snapshot=None):
    dense = dense or {}
    info,g = snapshot or published(db,owner)
    nodes={n['id']:n for n in g['instances']}
    chunks, sources, texts, paths = {}, {}, {}, {}
    for key in g['docs']:
        for c in evidence.chunks(db,g,key):
            k=c['id']
            chunks[k]=c
            sources[k]=Source(key)
            texts[k]=' '.join(str(c.get(f,'')) for f in ('section','before','quote','text','after'))
    if not chunks:
        return [],info
    requested_codes=identifiers(question)
    code_hits=set()
    if requested_codes:
        # Keep general policy passages, but never substitute the record for
        # another device/batch just because it has a high cosine score.
        codes={k:identifiers(text) for k,text in texts.items()}
        code_hits={k for k,found in codes.items() if found & requested_codes}
        for n in nodes.values():
            if identifiers(n['name']) & requested_codes:
                code_hits.update(k for k in n.get('chunks',[]) if k in chunks)
        if not code_hits:
            return [],info
    lexical, relevance = lexical_scorer(question, texts)
    edges=g['edges']
    anchors=[n['id'] for n in nodes.values() if mentions(n,question)]
    if not anchors and re.search('异同|比较|对比|共同',question):
        anchors=[n['id'] for n in nodes.values() if n['type']=='scenario']
    subject=re.match(r'^(?:请问)?(.{2,40}?)(?:还?依赖|需要调用|调用|使用|支撑|的前置条件)',question.strip())
    if subject and not anchors and not re.search('谁|哪些|什么|哪个',subject[1]) and not any(subject[1] in text for text in texts.values()):
        return [],info
    outgoing=defaultdict(list)
    for e in edges:
        outgoing[e['source']].append(e)
    routes={}
    queue=deque((a,[a],[]) for a in anchors)
    while queue:
        here,ns,es=queue.popleft()
        if here in routes or len(es)>3:
            continue
        routes[here]=(ns,es)
        for e in outgoing[here]:
            queue.append((e['target'],ns+[e['target']],es+[e['id']]))
    graph_scores={}
    for e in edges:
        a,b=e['source'],e['target']
        if a not in nodes or b not in nodes:
            continue
        ns,es=routes.get(a,([a],[]))
        if b in ns:
            ns,es=[a],[]
        label=e['label']
        score=relevance(terms(nodes[a]['name']+' '+nodes[b]['name']))+2*(label in question)
        if a in anchors or b in anchors:
            score+=10
        elif a in routes:
            score+=4/(len(es) or 1)
        if b in anchors and re.search('支撑|哪些环节|反向',question):
            score+=6
        if re.search('条件|前置|满足',question) and nodes[a]['type']=='rule' and (a in routes or b in routes):
            score+=12
        for k in e.get('chunks',[]):
            if score > 0 and k in chunks and (k not in paths or score>graph_scores[k]):
                graph_scores[k]=score
                paths[k]=dict(id='path_'+owner+'_'+e['id']+'_'+k,nodes=ns+[b],edges=es+[e['id']],chunks=[k],title=label)
    # Do not use a general installation excerpt as evidence of a price.
    allowed={k for k in chunks if not FEES.search(question) or re.search(r'收费|费用|计费|资费|价格|免费|[¥￥]|\d\s*元',texts[k])}
    if requested_codes:
        families={code.rsplit('-',1)[0] for code in requested_codes}
        allowed={k for k in allowed if k in code_hits or not any(
            code.rsplit('-',1)[0] in families for code in codes[k])}
    eligible = allowed
    mode, direct = grounded_routes(nodes,edges,question,anchors,chunks)
    direct = [row for row in direct if row[0] in allowed]
    direct_paths = defaultdict(list)
    if direct:
        allowed = {row[0] for row in direct}
        for k,ns,es,title in direct:
            path = dict(id='path_'+owner+'_'+'_'.join(es)+'_'+k,nodes=ns,edges=es,chunks=[k],title=title)
            if path not in direct_paths[k]:
                direct_paths[k].append(path)
    elif anchors:
        specific = {k for k in allowed if any(a in chunks[k].get('ents',[]) or mentions(nodes[a],texts[k]) for a in anchors)}
        if specific or FEES.search(question):
            allowed = specific
    def ranked(scores, candidates):
        ordered = sorted((k for k in candidates if scores.get(k,0)>0), key=lambda k: (-scores[k],k))
        return [Hit(k,i) for i,k in enumerate(ordered,1)]
    text_pool = allowed
    if info.get('engine') == 'evidence_first' and not direct:
        # Attribute matches belong to the graph channel; keep lexical scores observable.
        if not FEES.search(question):
            text_pool = eligible
        concepts = {c['id']: c['name'] for c in g['concepts']}
        for node in nodes.values():
            for field, refs in node.get('propChunks', {}).items():
                value = str(node.get('props', {}).get(field, ''))
                score = relevance(terms(' '.join([concepts.get(node.get('concept'), ''), node['name'], field, value])))
                for k in refs:
                    if k in eligible:
                        graph_scores[k] = max(graph_scores.get(k,0), score)
    channels = {'text':ranked(lexical,text_pool), 'graph':ranked(graph_scores,text_pool),
                'dense':ranked(dense,text_pool)}
    blend = rrf_fuse(channels, weights or {})
    ranks = {name:{h.chunk_id:h.rank for h in hits} for name,hits in channels.items()}
    ordered = dedupe_by_doc(sorted(blend,key=lambda k:(k not in code_hits,-blend[k],k)),sources,6)
    forced = list(dict.fromkeys(row[0] for row in direct))[:12]
    selected = list(dict.fromkeys([*forced,*ordered[:8]]))
    tags, subjects, coverage_paths = {}, [], {}
    if info.get('engine') == 'evidence_first' and not direct and synthesis.requested(question):
        pool = {k:c for k,c in chunks.items() if k in text_pool}
        selected, routes, tags, subjects = synthesis.plan(g, question, pool, sources, ordered, terms)
        for k, by_subject in routes.items():
            coverage_paths[k] = []
            for name, chain in by_subject.items():
                path = dict(id='path_'+owner+'_'+chain[0]['source']+'_'+k,
                            nodes=[chain[0]['source']]+[e['target'] for e in chain],
                            edges=[e['id'] for e in chain], chunks=[k], title=chain[-1]['label'])
                coverage_paths[k].append(dict(subject=name,path=path))
            paths[k] = coverage_paths[k][0]['path']
    results=[]
    edge_labels = {e['id']:e['label'] for e in edges}
    # One passage can substantiate multiple edges. Keep each path while the
    # citation still refers to the original, immutable chunk.
    paths_by_chunk = [(k,path) for k in selected for path in direct_paths.get(k,[paths.get(k)])]
    for k,path in paths_by_chunk:
        c=chunks[k]
        results.append(dict(owner=owner,chunk=k,doc=sources[k].doc_id,excerpt=c.get('quote') or c.get('text',''),
                            coverage=tags.get(k,[]), coveragePaths=coverage_paths.get(k,[]), subjects=subjects, retrieval=dict(ranks={name:r[k] for name,r in ranks.items() if k in r},
                                           cosine=round(dense[k],6) if k in dense else None,
                                           rrf=round(blend.get(k,0),6)),
                            path=path,mode=mode if k in forced else '',labels=[nodes[n]['name'] for n in path['nodes']] if path else [],
                            relations=[edge_labels[i] for i in path['edges']] if path else []))
    return results, info


def query(db, body, snapshots=None):
    q=body['question'].strip()
    scopes=list(dict.fromkeys(body['scopes']))
    if not q or len(q)>3000 or not 1<=len(scopes)<=12:
        raise ValueError('请填写问题并选择查询本体')
    results=[]
    versions={}
    fields=[]
    model_graph=False
    cfg = vector_index.config()
    notices = []
    project = evidence.project_for_request(db, body)
    docs = project_documents(db, project) if project else None
    selected = {}
    for owner in scopes:
        snapshot=(snapshots or {}).get(owner) or published(db,owner)
        snapshot=evidence.project_snapshot(db, owner, snapshot, project, docs)
        selected[owner]=snapshot
        _,graph=snapshot
        try:
            dense = vector_index.search(db,graph['docs'],q,cfg,manifest=graph.get('evidence'))
        except vector_index.VectorError as err:
            dense = {}
            notices.append(str(err))
        hits,info=search_one(db,owner,q,dense,cfg['weights'],snapshot)
        versions[owner]=info['version']
        codes=identifiers(q)
        # Hand-entered and imported links have no implied documentary support. Return them
        # as reviewed facts separately from retrieval paths and original quotes.
        nodes = {n['id']: n for n in graph['instances']}
        types = {c['id']: c['name'] for c in graph['concepts']}
        # Imported records may be the only available evidence. An exact equipment
        # code can identify one even when the display name omits that code.
        imported_matches = set()
        if codes and info.get('imported'):
            for node in nodes.values():
                labels = [node['name'], *node.get('aliases', [])]
                labels.extend(str(value) for k,value in node.get('props',{}).items()
                              if re.search(r'编号|编码|标识|^(?:id|code)$',k,re.I))
                if any(identifiers(label) & codes for label in labels):
                    imported_matches.add(node['id'])
        for edge in graph['edges']:
            if not (edge.get('manual') or edge.get('imported')):
                continue
            a, b = nodes[edge['source']], nodes[edge['target']]
            for left, right in ((a,b), (b,a)):
                if codes and info.get('imported'):
                    if left['id'] not in imported_matches:
                        continue
                elif not mentions(left, q):
                    continue
                if not (edge['label'] in q or right['name'] in q or
                        types.get(right.get('concept'), '_missing_') in q or
                        re.search('关联|关系|相关|记录|连接', q)):
                    continue
                fields.append(dict(owner=owner, node=left['id'], name=left['name'], kind='instance',
                                   key=edge['label'] if left is a else '反向 · '+edge['label'],
                                   value=right['name'], edited=bool(edge.get('manual')), chunks=[]))
                break
        if codes and not hits and not imported_matches and not any(n.get('editedProps') and mentions(n, q) for n in nodes.values()):
            continue
        model_graph |= info.get('engine')=='evidence_first'
        evidence_fields = []
        def add_field(node,kind,key,value,refs):
            item=dict(owner=owner,node=node['id'],kind=kind,name=node['name'],key=key,value=value)
            if key in node.get('editedProps',[]) or (key in ('概念定义','规则说明') and node.get('definitionEdited')):
                item['edited']=True
                refs=[]
            fields.append(item)
            if refs:
                evidence_fields.append((item,refs))
        for n in graph['instances']:
            if n['id'] not in imported_matches and (not mentions(n,q) or (codes and not identifiers(n['name']) & codes)):
                continue
            for key,value in n.get('props',{}).items():
                field=re.sub(r'（记录 \d+）·*$','',key)
                if field in q or '属性' in q or (codes and any(len(t)>=2 for t in terms(field)&terms(q))):
                    add_field(n,'instance',key,value,n.get('propChunks',{}).get(key,[]))
        if info.get('engine') == 'evidence_first' and re.search('条件|前置|要求|规则|资格', q):
            concepts = {c['id']: c for c in graph['concepts']}
            scoped_rules = {e['target'] for e in graph['schema'] if e['label'] == '适用规则'
                            and terms(concepts[e['source']]['name']) & terms(q)}
            for rule in graph['instances']:
                if rule['type'] == 'rule' and '说明' in rule.get('props', {}):
                    matches = any(terms(concepts[k]['name']) & terms(q) for k in rule.get('scopeConcepts', []) if k in concepts)
                    if matches or rule['name'] in q:
                        if '说明' in rule.get('editedProps',[]):
                            if not any(f['node']==rule['id'] and f['owner']==owner and f['key']=='说明' for f in fields):
                                add_field(rule, 'instance', '说明', rule['props']['说明'], [])
                        else:
                            add_field(rule, 'instance', '规则说明', rule['props']['说明'], rule.get('chunks', []))
            for rule in graph['concepts']:
                if rule['type'] == 'rule' and (rule['id'] in scoped_rules or rule['name'] in q):
                    add_field(rule, 'concept', '规则说明', rule['def'], rule.get('chunks', []))
        for c in graph['concepts']:
            if (c['name'] in q and re.search('定义|概念|含义|是什么|属性',q) and not codes) or (info.get('engine')=='evidence_first' and re.search('有哪些概念|哪些类型|列出.*概念',q)):
                add_field(c,'concept','概念定义',c['def'] or c['name'],[] if c.get('definitionEdited') else c.get('chunks',[]))
                if c['attrs']:
                    add_field(c,'concept','属性','、'.join(c['attrs']),c.get('chunks',[]))
        if evidence_fields:
            source={c['id']:(key,c) for key in graph['docs'] for c in evidence.chunks(db,graph,key)}
            seen={r['chunk'] for r in hits}
            for item,refs in evidence_fields:
                item['chunks']=[k for k in refs if k in source]
                for k in item['chunks']:
                    if k not in seen:
                        key,c=source[k]
                        hits.append(dict(owner=owner,doc=key,chunk=k,excerpt=c.get('quote') or c.get('text',''),labels=[],relations=[],path=None,mode=''))
                        seen.add(k)
        results.extend(hits)
    summary=[]
    for owner in scopes:
        hits=[r for r in results if r['owner']==owner]
        if not hits:
            continue
        mode=hits[0]['mode']
        chains=[r['labels'] for r in hits if r['labels'] and r['mode']==mode]
        def names(values):
            return '、'.join(dict.fromkeys(values))
        if mode=='前置条件':
            summary.append('前置规则为'+names(c[0] for c in chains)+'。')
        elif mode=='下游影响':
            summary.append('沿后续关系可到达'+names(n for r in hits for n,label in zip(r['labels'][1:],r['relations']) if label=='后续')+'。')
        elif mode=='反向查询':
            summary.append(names(c[-1] for c in chains)+'支撑'+names(c[0] for c in chains)+'。')
        elif mode=='依赖路径':
            summary.append('关联的支撑系统有'+names(c[-1] for c in chains)+'。')
        elif mode=='指定关系':
            summary.append(names(r['labels'][0]+r['relations'][0]+r['labels'][-1]
                                 for r in hits if r['relations'] and r['mode']==mode)+'。')
    if len(scopes)>1:
        groups=[]
        for owner in scopes:
            hits=[r for r in results if r['owner']==owner]
            labels={name for r in hits for name in r['labels']}
            if labels:
                groups.append(labels)
        if len(groups)==len(scopes):
            shared=set.intersection(*groups)
            summary.append('在命中路径中共同出现的实例有'+'、'.join(sorted(shared))+'。' if shared else '这些本体的命中路径中没有同名实例。')
    answer = dict(results=results, versions=versions, fields=fields, summary=' '.join(summary),
                  modelGraph=model_graph, vectorModel=cfg['model'], vectorNotice='；'.join(dict.fromkeys(notices)))
    if project:
        answer.update(project=project, scopeStamp=evidence.scope_stamp(project, selected.values()))
    return policy_retrieval.apply(db, q, selected, answer)


def project_search(db, data):
    """The upstream search inspector compares dense, lexical and fused chunk rankings."""
    docs = project_documents(db,data['project'])
    if not data.get('inspectLibrary'):
        docs = evidence.published_documents(db, docs, data['project'])
    return rank_documents(db, docs, data)


def rank_documents(db, docs, data):
    question = data['question'].strip()
    limit = int(data.get('limit',8))
    if not question or len(question)>3000 or not 1<=limit<=30:
        raise ValueError('请输入问题，返回条数范围为 1 到 30')
    cfg = dict(vector_index.config(),top_k=limit)
    notice = ''
    try:
        manifest = {k: [c['id'] for c in d['chunks']] for k,d in docs.items()}
        dense = vector_index.search(db,list(docs),question,cfg,manifest=manifest)
    except vector_index.VectorError as err:
        dense, notice = {}, str(err)
    texts = {c['id']: ' '.join(str(c.get(k, '')) for k in ('section','before','quote','text','after'))
             for d in docs.values() for c in d['chunks']}
    lexical, _ = lexical_scorer(question, texts)
    channels = {}
    for name,scores in [('dense',dense),('text',lexical)]:
        ordered = sorted((k for k in scores if scores[k]>0),key=lambda k:(-scores[k],k))[:limit]
        channels[name] = [dict(id=k,rank=i,score=scores[k]) for i,k in enumerate(ordered,1)]
    blend = rrf_fuse({name:[Hit(r['id'],r['rank']) for r in rows] for name,rows in channels.items()},cfg['weights'])
    fused = [dict(id=k,rank=i,score=blend[k]) for i,k in enumerate(sorted(blend,key=lambda k:(-blend[k], k))[:limit],1)]
    return dict(channels=channels,fused=fused,notice=notice)


def compare_published(db, data):
    """Compare rankings over one version's evidence. Never expand to the project."""
    owner = data['owner']
    info, graph = published(db, owner, data['version'])
    project = evidence.project_for_request(db, data)
    if project:
        info, graph = evidence.project_snapshot(db, owner, (info, graph), project, project_documents(db, project))
    docs = {k: dict(chunks=evidence.chunks(db, graph, k)) for k in graph['docs']}
    ranking = rank_documents(db, docs, dict(question=data['question'], limit=vector_index.config()['top_k']))
    body = dict(question=data['question'], scopes=[owner])
    def ids(snapshot):
        rows = query(db, body, {owner: (info, snapshot)})['results']
        return list(dict.fromkeys(hit['chunk'] for hit in rows))[:3]
    return dict(version=info['version'], notice=ranking['notice'],
                text=[r['id'] for r in ranking['channels']['text'][:3]],
                dense=[r['id'] for r in ranking['channels']['dense'][:3]],
                rrf=[r['id'] for r in ranking['fused'][:3]],
                graph=ids(dict(graph, policies=[])), ontology=ids(graph))
