"""Deterministic, read-only answer adapters. No instruction or code execution."""
import json
import re

from . import store
from .policy_rules import REGIONS


def metric(question, answer, history, context=None):
    if answer.get('policyDecision'):
        return
    query = context or question
    explicit = '交付率' in query
    if not explicit and not (history and '交付率' in history[-1]['question'] and
                             re.search('可装|全部需求|环比|上月|本月|同比', question)):
        return
    # Do not substitute a precomputed example for figures given by the user.
    if re.search(r'\d+\s*户', question) or re.search('完工标准|什么时候计|什么条件', question):
        return
    regions = [r for r in REGIONS if r in query]
    matches = []
    for r in answer['results']:
        text = r['excerpt']
        if regions and not any(region in text for region in regions):
            continue
        if ('专线' in query and '专线' not in text) or ('家宽' in query and not re.search('家宽|家庭宽带', text)):
            continue
        m = re.search(r'(\d+)\s*户有需求[，,、]\s*(\d+)\s*户可装[，,、]\s*(\d+)\s*户完工', text)
        if not m or '交付率' not in text or '可装户' not in text or '全需求' not in text:
            continue
        total, possible, done = map(int, m.groups())
        if 0 < possible <= total and 0 <= done <= possible:
            matches.append((r, total, possible, done))
    if not matches:
        return
    sections = []
    for r, total, possible, done in matches:
        clauses = [('全需求', total), ('可装户', possible)]
        scope = question if re.search('可装|全需求|全部需求',question) else query
        if '可装' in scope and '全' not in scope:
            clauses = clauses[1:]
        elif '全' in scope and '可装' not in scope:
            clauses = clauses[:1]
        text = '材料算例中，' + '，'.join(f'{label}交付率为 {done} ÷ {n} = {done/n*100:.2f}'.rstrip('0').rstrip('.')+'%'
                                  for label,n in clauses) + '。'
        if re.search('环比|同比|上月|本月|实际|实绩', question):
            text += '算例不能证明实际变化，需要两期同口径的需求、可装和完工户数。'
        elif len(clauses)>1:
            text += '前者衡量全部需求的满足程度，后者衡量可装后的执行效果。要按哪种口径继续？'
        sections.append(dict(text=text, refs=[dict(source=r['chunk'],quote=r['excerpt'])]))
    answer.update(metric=True, summary='', fields=[], sections=sections,results=[m[0] for m in matches])


def method(db, data):
    """A persisted agent is resolved in the same request snapshot as the documents."""
    if data.get('trialMethod') is not None:
        return dict(method=data['trialMethod'], version='试跑')
    key = data.get('agent')
    if not key or key in ('qa', 'build', 'update'):
        return None
    row = db.execute("SELECT data FROM records WHERE kind='agent' AND id=?", (key,)).fetchone()
    if not row:
        raise ValueError('助手不存在，请刷新后重试')
    agent = json.loads(row[0])
    if agent.get('enabled') is False:
        raise store.Conflict('助手已停用')
    if data.get('agentVersion',1) != agent.get('version',1):
        raise store.Conflict('助手方法有更新，请刷新后重新选择')
    return agent


def apply(answer, agent):
    if not agent or not agent.get('method'):
        return
    cfg = agent['method']
    if not isinstance(cfg,dict) or cfg.get('format') not in ('brief','check','evidence'):
        raise ValueError('助手输出方式无效')
    rows = answer['results']
    decision = answer.get('policyDecision', {})
    choices = decision.get('choices', [])
    notes = []
    if cfg.get('scope'):
        if choices:
            notes.extend(' / '.join([c['region'] or '集团', c['service'], c['audience'], ' → '.join(c['basis'])])
                         for c in choices)
        else:
            notes.append('尚无已核对的地区授权链。请核实适用对象和有效期。')
    if cfg.get('exceptions'):
        items = [c['region']+' · '+c['topic']+'为'+c['value'] for c in choices if c['level']=='province']
        notes.append('地方例外 · '+('、'.join(items) or '当前未核实地方例外'))
    if cfg.get('units'):
        notes.append('已列出分母和计算过程。' if answer.get('metric') else '比较前请核实单位、起点和统计周期。')
    if cfg.get('gaps') and (not rows or decision.get('status') in ('unsupported','clarify','conflict')):
        notes.append(('疑似冲突' if cfg.get('gaps')=='conflict' and decision.get('status')=='conflict' else '待核实')
                     +' · '+(decision.get('message') or '缺少直接原文'))
    fmt = cfg['format']
    answer['methodRun'] = dict(version=agent.get('version',1), format=fmt, notes=notes)
    if fmt == 'evidence':
        # Include direct, local quotations without altering the authoritative ruling.
        answer['methodRun']['quotes'] = [dict(source=r['chunk'], quote=r['excerpt']) for r in rows[:6]]
    if fmt=='check' and not notes:
        notes.append('本轮已定位 '+str(len({r['chunk'] for r in rows}))+' 段原文，请逐项核实依据。')
