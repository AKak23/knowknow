"""Project a local project into the upstream Wiki page/link/source graph contract."""
from collections import defaultdict
import json
import re

from . import encyclopedia, evidence, store

WIKILINK = re.compile(r'\[\[([^\[\]\n]+)\]\]')


def pages(db, project):
    docs = evidence.published_documents(db, store.project_documents(db,project), project)
    source = {c['id']:key for key,d in docs.items() for c in d['chunks']}
    rows = {}

    def add(slug,title,kind,content,refs):
        refs = list(dict.fromkeys(k for k in refs if k in source))
        rows[slug] = dict(slug=slug,title=title,page_type=kind,content=content,chunks=refs,
                          sources=list(dict.fromkeys(source[k] for k in refs)),out_links=[])

    for key,d in docs.items():
        add('doc/'+key,d['name'],'summary','\n\n'.join(c.get('quote') or c.get('text','') for c in d['chunks']),[c['id'] for c in d['chunks']])
    for (owner,) in db.execute('SELECT DISTINCT owner FROM versions'):
        info,g = store.published(db,owner)
        membership = db.execute("SELECT data FROM records WHERE kind='ontology-projects' AND id=?", (owner,)).fetchone()
        assigned = json.loads(membership[0]) if membership else None
        if (assigned is not None and project not in assigned) or not docs.keys() & set(g['docs']):
            continue
        visible = {c['id'] for key in docs.keys() & set(g['docs']) for c in evidence.chunks(db,g,key)} & source.keys()
        encyclopedia.topics(db, owner, info['version'], g, visible, add)
        for c in g['concepts']:
            if any(k in visible for k in c.get('chunks',[])):
                add(owner+'/'+c['id'],c['name'],'concept',c.get('def',''),[k for k in c['chunks'] if k in visible])
        for n in g['instances']:
            if not any(k in visible for k in n.get('chunks',[])):
                continue
            facts = [f"{k} · {v}" for k,v in n.get('props',{}).items()
                     if any(cid in visible for cid in n.get('propChunks',{}).get(k,[]))]
            slug = owner+'/'+n['id']
            add(slug,n['name'],'entity','\n'.join(facts),[k for k in n['chunks'] if k in visible])
            parent = owner+'/'+n.get('concept','')
            if parent in rows:
                rows[slug]['out_links'].append(parent)
    for key, raw in db.execute("SELECT id,data FROM records WHERE kind='wiki'"):
        n = json.loads(raw)
        if n.get('project') == project:
            add(key,n['title'],'note',n['text'],[])
    encyclopedia.overlay(db, project, rows)
    # Resolve only exact, unambiguous project-local titles or an explicit page slug.
    titles = defaultdict(list)
    for key,page in rows.items():
        titles[page['title']].append(key)
    edges = {}
    for key,page in rows.items():
        text = page['content']
        if page['page_type']=='summary' and not page.get('revision'):
            text = '\n'.join(c.get('text') or c.get('quote','') for c in docs[key[4:]]['chunks'])
        link_map = {}
        for token in WIKILINK.findall(text):
            name = token.split('|',1)[0].strip()
            hits = [name] if name in rows else titles.get(name,[])
            if len(hits)==1 and hits[0]!=key:
                link_map[token] = hits[0]
        page['link_map'] = link_map
        page['out_links'] = list(dict.fromkeys([*page['out_links'],*link_map.values()]))
        for dest in page['out_links']:
            edges.setdefault(tuple(sorted((key,dest))), dict(source=key,target=dest,kind='link'))
    # Same-source edges connect the dossier page to each derived page (no clique).
    for key,page in rows.items():
        if page['page_type']=='summary':
            continue
        for d in page['sources']:
            src = 'doc/'+d
            edges.setdefault(tuple(sorted((src,key))),dict(source=src,target=key,kind='source'))
    return dict(pages=list(rows.values()),edges=list(edges.values()))
