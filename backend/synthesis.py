"""Select evidence for open comparisons and recommendations in the active graph."""
import re
from collections import defaultdict


def requested(question):
    return bool(re.search(r'侧重点|有何不同|有什么不同|有什么区别|异同|比较|对比|建议|推荐|怎么选|如何选择', question))


def plan(graph, question, chunks, sources, ordered, terms):
    nodes = {n['id']: n for n in graph['instances']}
    concepts = {c['id']: c['name'] for c in graph['concepts']}
    outgoing = defaultdict(list)
    for edge in graph['edges']:
        outgoing[edge['source']].append(edge)
    roots = []
    if re.search(r'省份|各省|[两二三四五六七八九十0-9]+地|各地|各个地区|每个地区|不同地区', question):
        roots = [n for n in nodes.values() if re.fullmatch(r'[\u3400-\u9fff]{2,12}(?:省|市|自治区|特别行政区)', n['name'])]
    else:
        for n in nodes.values():
            concept = concepts.get(n.get('concept'))
            if n['name'] in question or (concept and concept in question and re.search('各|每|比较|对比|不同', question)):
                roots.append(n)
    grouped = len(roots) >= 2
    paths, tags = defaultdict(dict), defaultdict(list)
    selected = []
    use_examples = bool(re.search('模拟|虚构|演算|算例',question))
    simulated_docs = {sources[k].doc_id for k,c in chunks.items()
                      if re.search(r'(?:本文件|本例).{0,20}(?:均为人工构造|均为模拟|均为虚构)',c.get('text',''))}

    def add(k, subject=None, role=None, chain=()):
        if k not in chunks or not (chunks[k].get('text') or chunks[k].get('quote','')).strip():
            return
        if not use_examples and (sources[k].doc_id in simulated_docs or
                re.match(r'^\W*.{0,9}(?:演算|示例|案例)[（(]虚构',chunks[k].get('text',''))):
            return
        if k not in selected:
            selected.append(k)
        if subject and (subject,role) not in tags[k]:
            tags[k].append((subject,role))
        if chain:
            paths[k].setdefault(subject,chain)
    if grouped:
        for node in roots:
            name = node['name']
            queue = [(node['id'], [], set([node['id']]))]
            primary_docs = set()
            expanded_nodes = set()
            for here, chain, visited in queue:
                if here in expanded_nodes: continue
                expanded_nodes.add(here)
                for edge in outgoing[here]:
                    target = nodes.get(edge['target'])
                    if not target or target['id'] in visited:
                        continue
                    route = chain + [edge]
                    label = edge['label']
                    if re.search('模拟|假设',label) or re.search('模拟|演算',target['name']):
                        continue
                    refs = edge.get('chunks', []) + target.get('chunks', [])
                    if not chain:
                        baseline = bool(re.search('基线|统计|背景|基础数据',label))
                        if baseline and re.search('人口|年龄',target['name']) and not re.search('人口|年龄',question):
                            continue
                        role = '背景' if baseline else '正文'
                        if not baseline:
                            primary_docs.update(sources[k].doc_id for k in refs if k in sources)
                    else:
                        if not re.search('分流|情形|指标|考核|规则|行动|步骤|条件|措施|目标|方法',label):
                            continue
                        role = '指标' if re.search('指标|考核',label) else '正文'
                    for k in refs:
                        if chain and (k not in sources or sources[k].doc_id not in primary_docs):
                            continue
                        add(k,name,role,route)
                    if len(route)<4 and (chain or not baseline):
                        queue.append((target['id'],route,visited|{target['id']}))
            # Context of a primary document often records the statistics, unit and limits together.
            for doc in sorted(primary_docs):
                substantive = [k for k,c in chunks.items() if sources[k].doc_id==doc and len(c.get('text',''))>=60]
                if substantive:
                    add(substantive[0],name,'正文')
        # Balance the evidence budget across objects before applying rank-based backfill.
        full = selected[:]
        selected.clear()
        pools = []
        for n in roots:
            name=n['name']
            buckets=[[k for k in full if (name,role) in tags[k]] for role in ('正文','指标','背景')]
            pools.append(list(dict.fromkeys(k for i in range(max(map(len,buckets),default=0))
                                            for bucket in buckets for k in bucket[i:i+1])))
        for i in range(max(map(len,pools), default=0)):
            for pool in pools:
                if i<len(pool): add(pool[i])
    # Broaden a thematic request by evidence type and document, without relying on filenames or IDs.
    else:
        counts = {w: sum(w in c.get('text','') for c in chunks.values()) for w in terms(question) if len(w)>1}
        salient = sorted((w for w in counts if counts[w]), key=lambda w: (counts[w],w))
        from difflib import SequenceMatcher
        matches = {n['id']: SequenceMatcher(None,n['name'],question).find_longest_match().size for n in nodes.values()}
        best = max(matches.values(), default=0)
        expanded = set(salient[:4])
        for n in nodes.values():
            if matches[n['id']] >= max(3,best-1):
                expanded.update(terms(n['name']))
                for k in n.get('chunks',[]):
                    add(k)
                for edge in outgoing[n['id']]:
                    for k in edge.get('chunks',[]): add(k)
        by_doc = defaultdict(list)
        for k in dict.fromkeys([*ordered,*chunks]):
            text=chunks[k].get('text','')
            score=len(expanded & terms(text))
            if score and len(text)>=40:
                by_doc[sources[k].doc_id].append((score,k))
        for rows in by_doc.values():
            for _, k in sorted(rows,key=lambda pair:-pair[0])[:2]: add(k)
    if not grouped or not selected:
        for k in ordered: add(k)
    return selected[:32], paths, tags, [n['name'] for n in roots] if grouped else []
