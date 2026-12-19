"""KnowKnow 1.0 diagnostic cases. No network, customer database or saved model settings.

Run at the workbench root with python3 -B -m scripts.probe_delivery_v1.
The results describe observed behaviour, not an automatic release decision.
"""
import argparse
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend import (answer_methods, build_reviews, documents, model_qa,
                     retrieval, store, vector_index, wiki_library)


def add_source(path, name, text, project=None):
    raw = text.encode()
    doc = documents.parse(name + '.txt', raw)
    doc['projects'] = [project] if project else []
    with store.connection(path, True) as db:
        db.execute('INSERT INTO docs VALUES(?,?,?)', (doc['id'], store.dumps(doc), raw))
    return doc['id']


def publish(path, name, keys):
    review = build_reviews.material_preview(path, dict(docs=keys, name=name, mode='local', template='blank'))
    facts = review['facts']
    with store.connection(path, True) as db:
        info = build_reviews.decide(db, dict(action='publish', revision=review['revision'],
                                             proposal=review['proposal'], selected=list(range(len(facts)))))
    return info, review


def clauses(path):
    group = '集团通则〔K8〕自2025年1月1日起，家庭宽带（简称家宽）面向个人客户，起费时间为竣工当日，允许广西细化。'
    variants = [
        ('标准句式', '广西细则〔R8〕依据〔K8〕，自2026年7月1日起，家庭宽带面向个人客户，起费时间为激活次日。'),
        ('分段通知', '关于个人家宽起费的补充通知\n根据集团通则〔K8〕的授权，广西分公司对个人客户家庭宽带业务作如下调整。自2026年7月1日起，用户激活后的次日开始计费。')
    ]
    q = '2026年7月3日广西个人家宽什么时候起费？'
    results = []
    for label, text in variants:
        docs = [add_source(path, label + '通则', group), add_source(path, label + '细则', text)]
        info, review = publish(path, label, docs)
        with store.connection(path) as db:
            answer = retrieval.query(db, dict(scopes=[info['id']], question=q))
        decision = answer.get('policyDecision', {})
        results.append(dict(case=label, extracted=sum('policy' in f for f in review['facts']),
                            warnings=review.get('policyWarnings'), status=decision.get('status'),
                            values=[r['value'] for r in decision.get('choices', [])],
                            answer=[s['text'] for s in answer.get('sections', [])]))
    return results


def shared_graph(path):
    with store.connection(path, True) as db:
        for project in ('jx1', 'jx2'):
            store.record(db, 'project', project, 0, dict(id=project, name=project))
    a, b = '澄海开通依赖紫竹平台。', '云舟开通依赖天湖网关。'
    first = add_source(path, '澄海', a, 'jx1')
    second = add_source(path, '云舟', b, 'jx2')
    info, _ = publish(path, '共享服务', [first, second])
    with store.connection(path, True) as db:
        store.record(db, 'ontology-projects', info['id'], 0, ['jx1', 'jx2'])
    q = '云舟开通依赖什么？'
    rows = {}
    with store.connection(path) as db:
        chunk = store.document(db, second)['chunks'][0]['id']
        for project in ('jx1', 'jx2'):
            qa = retrieval.query(db, dict(scopes=[info['id']], project=project, question=q))
            search = retrieval.project_search(db, dict(project=project, question=q))
            rows[project] = dict(qa=chunk in store.dumps(qa['results']),
                                 wiki=chunk in store.dumps(wiki_library.pages(db, project)),
                                 project_search=chunk in store.dumps(search))
    duplicates = {}
    for name in ('澄海', '澄海副本'):
        key = add_source(path, name, a, 'jx1')
        review = build_reviews.material_preview(path, dict(owner=info['id'], version=info['version'],
                                                           docs=[key], mode='local'))
        duplicates[name] = review['status']
    return rows, duplicates


def claim_check():
    original = '春山工单依赖千岛平台。'
    question = '春山工单依赖什么？'
    outcomes = []
    for text, quote in ((original, original), ('春山工单不依赖千岛平台。', original), (original, '不存在的原句')):
        answer = dict(fields=[], results=[dict(chunk='chunk-a', labels=[], relations=[], excerpt=original)])
        content = store.dumps(dict(claims=[dict(source='S1', quote=quote, text=text)]))
        reply = dict(choices=[dict(message=dict(content=content))])
        config = dict(base_url='http://127.0.0.1:1/v1', model='fixture')
        with patch.object(model_qa, 'settings', return_value=config), \
                patch.object(model_qa, 'urlopen', return_value=io.BytesIO(store.dumps(reply).encode())):
            status = model_qa.synthesize(question, answer)
        outcomes.append(dict(model_text=text, quote=quote, status=status, accepted=bool(answer.get('claims'))))
    return outcomes


def run():
    with TemporaryDirectory(prefix='knowknow-probe-') as folder, \
            patch.dict(os.environ, KNOWKNOW_MODEL_CONFIG=os.devnull, KNOWKNOW_VECTOR_CONFIG=os.devnull,
                       KNOWKNOW_ONTOLOGY_URL='', HF_HUB_OFFLINE='1'), \
            patch.object(vector_index, 'search', return_value={}):
        path = Path(folder) / 'probe.sqlite3'
        store.init(path, seed=False, profile="work")
        with store.connection(path) as db:
            catalog = store.catalog(db)
            initial = dict(docs=len(catalog['docs']), graphs=len(catalog['graphs']),
                           projects=sum(r['kind'] == 'project' for r in catalog['records']))
        rules = clauses(path)
        scopes, duplicates = shared_graph(path)
        return dict(fresh_catalog=initial, rules=rules, shared_source_jx2_hits=scopes,
                    same_content=duplicates, claim_validation=claim_check())


def example_files():
    """Optional local BGE run. Reparse the ten repository examples, not a saved graph."""
    with TemporaryDirectory(prefix='knowknow-examples-') as folder, \
            patch.dict(os.environ, KNOWKNOW_MODEL_CONFIG=os.devnull, KNOWKNOW_VECTOR_CONFIG=os.devnull,
                       KNOWKNOW_ONTOLOGY_URL='', HF_HUB_OFFLINE='1'):
        path = Path(folder) / 'examples.sqlite3'
        store.init(path)
        cfg = vector_index.config()
        if cfg['provider'] != 'local':
            raise ValueError('此项只允许本地向量模型')
        keys = []
        chunks = 0
        source = store.ROOT / 'examples/营销方案材料'
        files = sorted(source.glob('[0-9][0-9]-*.md'))
        if len(files) != 10:
            raise ValueError('请核对营销方案材料样本，基线使用 00 至 09 共十份文件')
        with store.connection(path, True) as db:
            store.record(db, 'project', 'p_test', 0, dict(name='样本', id='p_test'))
            for file in files:
                raw = file.read_bytes()
                doc = documents.parse(file.name, raw)
                doc.update(projects=['p_test'])
                db.execute('INSERT INTO docs VALUES(?,?,?)', (doc['id'], store.dumps(doc), raw))
                vector_index.save(db, doc, cfg, vector_index.prepare(doc, cfg))
                keys.append(doc['id'])
                chunks += len(doc['chunks'])
        info, review = publish(path, '重建示例', keys)
        facts = review['facts']
        questions = []
        with store.connection(path) as db:
            for question in ('广西登记候装算完工吗？', '广西家宽交付率怎么算？',
                             '按可装户的口径算，广西家宽交付率为多少？'):
                a = retrieval.query(db, dict(scopes=[info['id']], question=question))
                answer_methods.metric(question, a, [], question)
                questions.append(dict(question=question, metric=bool(a.get('metric')),
                                      has_definition=any('才计完工' in r['excerpt'] for r in a['results']),
                                      has_example=any('48 户完工' in r['excerpt'] for r in a['results'])))
        return dict(files=len(keys), chunks=chunks, candidates=len(facts),
                    policies=sum('policy' in f for f in facts),
                    first_candidate={k: facts[0].get(k) for k in ('a','label','b')} if facts else None,
                    questions=questions)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--examples', action='store_true', help='另用本地向量重跑十份营销样本')
    args = cli.parse_args()
    report = run()
    if args.examples:
        report['examples'] = example_files()
    print(json.dumps(report, ensure_ascii=False, indent=2))
