"""Published topic outlines and independent, project-local editorial revisions."""
from collections import defaultdict
import hashlib
import json
import re

from . import store


def outline(db, graph):
    topics = defaultdict(list)
    names = {n['id']: n['name'] for n in graph['instances']}
    def add(title, chunk, text):
        if chunk and text and (chunk, text) not in topics[title]:
            topics[title].append((chunk, text))
    for row in graph.get('policies', []):
        dates = row['start'] + (' 至 '+row['end'] if row['end'] else ' 起')
        line = (row['region'] or '集团')+' · '+row['audience']+' · '+dates+'\n'+row['quote']
        add(row['service']+' · '+row['topic'], row['chunk'], line)
        add(row['service']+' · 业务概览', row['chunk'], line)
    for edge in graph['edges']:
        if edge['source'] not in names or edge['target'] not in names:
            continue
        a, b = names[edge['source']], names[edge['target']]
        for chunk in edge.get('chunks', []):
            add(a, chunk, a+edge['label']+b)
    for key in graph['docs']:
        doc = store.document(db, key)
        allowed = graph.get('evidence', {}).get(key) if 'evidence' in graph else None
        for c in doc['chunks']:
            if 'evidence' in graph and c['id'] not in (allowed or []):
                continue
            text = c.get('quote') or c.get('text', '')
            for title in re.findall(r'(?:^|\n)\s*(?:#{1,4}\s+|【)([^】\n]{2,50})(?:】|\n|$)', text):
                add(title.strip(), c['id'], text)
    return topics


def prepare(db, owner, version, graph):
    """Materialize all topic paragraphs before the version becomes visible."""
    db.execute('INSERT OR REPLACE INTO wiki_topics VALUES(?,?,?)',
               (owner, version, store.dumps(outline(db, graph))))


def topics(db, owner, version, graph, source, add):
    row = db.execute('SELECT data FROM wiki_topics WHERE owner=? AND v=?', (owner, version)).fetchone()
    # Legacy profiles use the same read-only projection without rewriting old versions.
    entries_by_title = json.loads(row[0]) if row else outline(db, graph)
    allowed = set(source)
    if 'evidence' in graph:
        allowed &= {k for refs in graph['evidence'].values() for k in refs}
    for title, entries in entries_by_title.items():
        lines = [(k, text) for k,text in entries if k in allowed]
        if not lines:
            continue
        slug = 'topic/'+owner+'/'+hashlib.sha256(title.encode()).hexdigest()[:20]
        body = '\n\n'.join(dict.fromkeys(text for _,text in lines))
        add(slug, title, 'topic', body, [k for k,_ in lines])


def overlay(db, project, rows):
    edits = defaultdict(list)
    for slug, rev, raw in db.execute('SELECT slug,rev,data FROM wiki_edits WHERE project=? ORDER BY rev DESC', (project,)):
        edits[slug].append(dict(json.loads(raw), revision=rev))
    for slug, page in rows.items():
        if page['page_type'] == 'note':
            continue
        digest = hashlib.sha256(store.dumps([page['content'],page['chunks']]).encode()).hexdigest()
        history = edits.get(slug, [])
        page.update(digest=digest, revision=len(history), history=history)
        if history:
            edit = history[0]
            page.update(generated=page['content'], content=edit['text'], changed=digest != edit['base'],
                        title=edit['title'], category=edit.get('category',''))
    # Keep manual work accessible even if all underlying sources were removed.
    for slug, history in edits.items():
        if slug not in rows:
            edit = history[0]
            rows[slug] = dict(slug=slug, title=edit['title'], page_type='topic', content=edit['text'],
                              chunks=[], sources=[], out_links=[], digest='', generated='', changed=True,
                              revision=len(history), history=history, category=edit.get('category',''))


def revise(db, data):
    from .wiki_library import pages
    project, slug, text = data['project'], data['slug'], data['text'].strip()
    if not text or len(text)>100000:
        raise ValueError('正文须为 1 至 100000 字')
    page = next((p for p in pages(db, project)['pages'] if p['slug']==slug), None)
    if not page or page.get('revision') != data['revision'] or page.get('digest') != data['digest']:
        raise store.Conflict('文章或依据有变化，请刷新后重新核对')
    title = data.get('title', page['title']).strip()
    category = data.get('category',page.get('category','')).strip()
    if not title or len(title)>150 or len(category)>60:
        raise ValueError('请填写标题，目录名不超过 60 字')
    if text == page['content'] and title == page['title'] and category == page.get('category',''):
        raise ValueError('正文没有变化')
    edit = dict(title=title, category=category, text=text, base=page['digest'], at=store.now(),
                chunks=page['chunks'], sources=page['sources'])
    db.execute('INSERT INTO wiki_edits VALUES(?,?,?,?)',
               (project,slug,page['revision']+1,store.dumps(edit)))
    return dict(revision=page['revision']+1)
