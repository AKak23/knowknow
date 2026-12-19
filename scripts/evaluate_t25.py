"""Offline T25 comparison. Run from knowknow-workbench with python3 -m scripts.evaluate_t25."""
import argparse
from collections import Counter
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

from backend.experience import publish_batch
from backend import (model_qa, policy_rules, policy_query,
                     retrieval, store, vector_index)

FIXTURE = store.ROOT / 'tests/fixtures/t25.json'
K = 3
METHODS = ('text', 'dense', 'rrf', 'graph', 'ontology')


class ExtractiveGateway(BaseHTTPRequestHandler):
    """Blind reader. The only task is copying each supplied passage in rank order."""
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path != '/v1/chat/completions' or data['model'] != 'local-extractive-v1':
            return self.send_error(400)
        prompt = json.loads(data['messages'][-1]['content'])
        claims = [dict(source=s['id'], quote=s['text'], text=s['text']) for s in prompt['sources']]
        reply = dict(choices=[dict(message=dict(content=store.dumps(dict(claims=claims))))])
        self.server.count += 1
        self.send_response(200)
        self.end_headers()
        self.wfile.write(store.dumps(reply).encode())

    def log_message(self, *args):
        pass


@contextmanager
def offline(folder):
    server = ThreadingHTTPServer(('127.0.0.1', 0), ExtractiveGateway)
    server.count = 0
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        cfg = folder / 'gateway.json'
        cfg.write_text(store.dumps(dict(model='local-extractive-v1',
                                        base_url='http://127.0.0.1:%d/v1' % server.server_port)))
        with patch.dict(os.environ, KNOWKNOW_MODEL_CONFIG=str(cfg), KNOWKNOW_VECTOR_CONFIG=os.devnull,
                        HF_HUB_OFFLINE='1', NO_PROXY='127.0.0.1', no_proxy='127.0.0.1'):
            yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def read_passages(question, claims):
    """Controlled ablation. The same reader sees only the k verbatim returned passages.

    This reader has the same vocabulary and date/authorization logic as the app,
    but no access to the graph, gold set, or clauses missing from retrieval.
    """
    docs = [dict(chunks=[dict(id=c['source'], text=c['quote'])]) for c in claims]
    nodes = []
    for fact in policy_rules.candidates(docs):
        if 'error' not in fact['policy']:
            nodes.append(dict(fact['policy'], quote=fact['quote'], chunk=fact['chunk'], owner='reader'))
    return policy_query.resolve(question, nodes)


def compare(db, owner, question, sources):
    # Use the production text scorer, BGE index and RRF. All arms share this
    # project's published corpus; none sees a trial, library draft or gold label.
    ranked = retrieval.project_search(db, dict(project='t25', question=question, limit=vector_index.config()['top_k']))
    if ranked['notice']:
        raise RuntimeError(ranked['notice'])
    request = dict(scopes=[owner], question=question)
    info, graph = store.published(db, owner)
    without_rules = dict(graph, policies=[])
    baseline = retrieval.query(db, request, {owner:(info, without_rules)})
    answer = retrieval.query(db, request, {owner:(info, graph)})
    for result in (baseline, answer):
        if result['vectorNotice']:
            raise RuntimeError(result['vectorNotice'])
    runs = dict(text=ranked['channels']['text'], dense=ranked['channels']['dense'], rrf=ranked['fused'],
                graph=[dict(id=r['chunk']) for r in baseline['results']],
                ontology=[dict(id=r['chunk']) for r in answer['results']])
    outputs, reads = {}, {}
    for method, hits in runs.items():
        ids = list(dict.fromkeys(hit['id'] for hit in hits))[:K]
        rows = [dict(owner=owner, chunk=k, labels=[], relations=[], excerpt=sources[k][1]) for k in ids]
        # Identical template and IDs S1..Sk. No decision, history, labels or graph hints.
        payload = dict(results=rows, fields=[])
        status = model_qa.synthesize(question, payload)
        if ids and (status != 'model' or [c['source'] for c in payload['claims']] != ids):
            raise RuntimeError('本机逐字摘录或引文校验失败 ' + method + ' ' + question)
        if any(c['quote'] != sources[c['source']][1] for c in payload.get('claims', [])):
            raise RuntimeError('引文与原件不符')
        outputs[method] = [sources[c['source']][0] for c in payload.get('claims', [])]
        reads[method] = read_passages(question, payload.get('claims', []))
    return outputs, reads, answer


def score(case, version, outputs, reads, answer, sources, values):
    gold = case[version]
    primary = case.get('primary', gold[:1])
    expected = case.get('status', 'resolved')
    decision = answer.get('policyDecision', {})
    choices = decision.get('choices', [])
    actual = {r['code']: r['value'] for r in choices}
    status = decision.get('status', 'ordinary')
    refs = [r for section in answer.get('sections', []) for r in section['refs']]
    verified = all(ref['quote'] in sources[ref['source']][1] for ref in refs)
    proof = sorted(set(sources[ref['source']][0] for ref in refs))
    if expected == 'ordinary':
        correct = status == expected and outputs['ontology'][:1] == primary
    else:
        correct = (status == expected and actual == {k: values[k] for k in primary}
                   and verified and (proof == sorted(gold) if gold else not actual))
    # In the extra ablation score only answerable policy cases. Missing
    # evidence must never earn credit for a lucky refusal.
    controlled = {}
    if gold and expected != 'ordinary':
        for method, reply in reads.items():
            reply = reply or {}
            chosen = {r['code']: r['value'] for r in reply.get('choices', [])}
            cited = {sources[r['chunk']][0] for r in reply.get('citations', [])}
            controlled[method] = (reply.get('status') == expected and
                                  chosen == {k: values[k] for k in primary} and cited == set(gold))
    return dict(id=case['id'], category=case['category'], version=version, question=case['q'],
                gold=gold, primary=primary, expected=expected, rankings=outputs, controlled=controlled,
                decision=dict(status=status, values=actual, proof=proof, literal=verified, correct=correct))


def metrics(results):
    positives = [r for r in results if r['gold']]
    multi = [r for r in positives if len(r['gold']) > 1]
    scores = {}
    for key in METHODS:
        counts = Counter(controlled=sum(r['controlled'].get(key, False) for r in positives))
        for r in positives:
            got = r['rankings'][key]
            counts['first'] += int(bool(got and got[0] in r['primary']))
            full = set(r['gold']).issubset(got)
            counts['complete'] += int(full)
            counts['multi'] += int(full and len(r['gold']) > 1)
            counts['direct'] += len(set(got) & set(r['gold']))
            counts['returned'] += len(got)
        scores[key] = dict(counts)
    pairs = {}
    for r in results:
        pairs.setdefault(r['id'], []).append(r)
    paired = {k: all(r['decision']['correct'] for r in pair) for k, pair in pairs.items() if len(pair)>1}
    return dict(positive=len(positives), multi=len(multi), controlled=sum(bool(r['controlled']) for r in positives),
                paired=paired, methods=scores,
                failures=[r['version']+'/'+r['id'] for r in results if not r['decision']['correct']])


def evaluate(fixture=FIXTURE):
    content = fixture.read_bytes()
    data = json.loads(content)
    with TemporaryDirectory(prefix='knowknow-t25-') as tmp, offline(Path(tmp)) as gateway:
        cfg = vector_index.config()
        if cfg['provider'] != 'local':
            raise RuntimeError('T25 只允许本地离线向量模型')
        path = Path(tmp) / 'workbench.sqlite3'
        store.init(path)
        with store.connection(path, True) as db:
            store.record(db, 'project', 't25', 0, dict(name='模拟项目'))
        sources, results, previous = {}, [], None
        for batch in data['batches']:
            previous = publish_batch(path, batch, cfg, sources, previous)
            version = 'v' + str(previous['version'])
            with store.connection(path) as db:
                for case in data['cases']:
                    if version in case:
                        outputs, reads, answer = compare(db, previous['id'], case['q'], sources)
                        results.append(score(case, version, outputs, reads, answer, sources, data['values']))
        return dict(fixture=sha256(content).hexdigest(), vector={k:cfg[k] for k in
                    ('model','revision','dimension','weights','top_k','min_cosine')}, k=K,
                    reader='local-extractive-v1', requests=gateway.count, metrics=metrics(results), results=results)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--fixture', type=Path, default=FIXTURE)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--check', action='store_true', help='fail for incorrect decisions or missing gold evidence')
    args = parser.parse_args()
    report = evaluate(args.fixture)
    if args.output:
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n')
    summary = report['metrics']
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    best = summary['methods']['ontology']
    if args.check and (summary['failures'] or not report['results'] or
                       best.get('complete', 0) != summary['positive'] or best['controlled'] != summary['controlled']):
        raise SystemExit(1)
