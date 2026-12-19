"""Resolve a question against reviewed rule nodes. No database or generator dependency."""
import calendar
from collections import defaultdict
from datetime import date
import re

from . import policy_rules as rules
from .business_terms import abbreviated_names


# Only used to align words. Authority, scope, dates and values always come from clauses.
TOPICS = {
    '起费时间': ('起费时间', '起费日', '计费起点', '计费时间', '开始计费', '开始收费', '开始扣费', '开始收钱'),
    '装机时限': ('装机要多久', '多久装好', '安装时限', '几天装好', '装机期限'),
    '安装费': ('装机费', '安装多少钱', '安装费用'),
    '退费时限': ('退款时限', '多久退款', '退费期限'),
}
AUDIENCES = {'个人客户': ('个人', '个人用户'), '企业客户': ('企业', '企业用户'),
             '政企客户': ('政企', '政企用户'), '新客户': ('新用户', '新客'), '老客户': ('老用户', '老客')}
BILLING_TIME = re.compile(r'(?:何时|哪天|几号|哪一天|什么时候|啥时候|多久后).{0,8}(?:算钱|收钱|扣费|收费|计费|起费)|起费(?![金额标准价格用])')
AMOUNT = re.compile('多少钱|多少元|费用多少|金额|单价|资费标准')
DATE = re.compile(rules.DAY + r'|\d{4}年(?:\d{1,2}月)?')
UNSPECIFIED_TIME = re.compile(r'去年|前年|明年|下月|上月|上个月|上周|昨天|明天|之前|以后|以前|之后|旧版|老版|新旧|上版|\d+月|\d+日|\d{4}[-/.]\d+')


def vocabulary(rows):
    terms = defaultdict(lambda: defaultdict(set))
    for r in rows:
        for field in ('service', 'topic', 'audience'):
            terms[field][r[field]].add(r[field])
        if r['alias']:
            terms['service'][r['alias']].add(r['service'])
        for alias in TOPICS.get(r['topic'], ()):
            terms['topic'][alias].add(r['topic'])
        for alias in AUDIENCES.get(r['audience'], ()):
            terms['audience'][alias].add(r['audience'])
    # Keep explicit same-name mappings ambiguous. Do not arbitrarily select
    # one service when two reviewed terms share a short form.
    for service in {r['service'] for r in rows}:
        for alias in abbreviated_names(service):
            terms['service'][alias].add(service)
    for region in rules.REGIONS:
        terms['region'][region].add(region)
    return terms


def extract(question, terms):
    slots = {}
    for field, names in terms.items():
        matched = set()
        text = question
        if field == 'audience':
            for name in terms['service']:
                text = text.replace(name, ' ')
        for token in sorted(names, key=len, reverse=True):
            if token in text:
                matched.update(names[token])
                text = text.replace(token, ' ')
        if matched:
            slots[field] = sorted(matched)
    if '起费时间' in terms['topic'] and BILLING_TIME.search(question) and not AMOUNT.search(question):
        slots['topic'] = sorted(set(slots.get('topic', [])) | {'起费时间'})
    if re.search('集团(?:通则|规范|规定|口径|要求|怎么|如何)|按集团|只看集团|全国通则', question):
        slots['group'] = True
    dates = DATE.findall(question)
    if dates:
        slots['date'] = dates
    return slots


def follow_up(question, previous, graphs):
    """Carry only explicit conditions across a short follow-up within a pinned chat."""
    rows = [r for _, g in graphs for r in g.get('policies', [])]
    if not rows or not previous:
        return None
    slots = extract(question, vocabulary(rows))
    if not slots and not re.search('现在|目前|继续|它|上面|今天|现行', question):
        return None
    if slots.get('topic') and not re.search('^那|改成|换成|呢[？?]?$', question):
        return None
    if len(question) > 60 or re.search('依赖|调用|系统|流程|原因|为什么|地址|电话', question):
        return None
    extra = []
    for field in ('service', 'audience', 'region', 'topic', 'date'):
        if field in slots or (field == 'region' and slots.get('group')):
            continue
        if field == 'date' and (re.search('现在|当前|目前|今天|现行', question) or UNSPECIFIED_TIME.search(question)):
            continue
        values = previous.get(field, [])
        if isinstance(values, list) and len(values) == 1 and isinstance(values[0], str):
            extra.append(values[0])
    if previous.get('group') and 'region' not in slots:
        extra.append('按集团')
    return ' '.join(extra + [question])


def window(question, slots):
    values = slots.get('date', [])
    if (len(values) > 1 or UNSPECIFIED_TIME.search(DATE.sub('', question))
            or any(value + suffix in question for value in values for suffix in ('前', '后', '以来'))):
        return None
    if not values:
        today = date.today().isoformat()
        return today, today
    parts = list(map(int, re.findall(r'\d+', values[0])))
    try:
        if len(parts) == 1:
            return date(parts[0], 1, 1).isoformat(), date(parts[0], 12, 31).isoformat()
        if len(parts) == 2:
            return (date(*parts, 1).isoformat(),
                    date(*parts, calendar.monthrange(*parts)[1]).isoformat())
        return rules.iso(values[0]), rules.iso(values[0])
    except ValueError:
        return None


def resolve(question, rows):
    """Return None to leave ordinary questions to the existing graph/RAG pipeline."""
    if not rows:
        return None
    terms = vocabulary(rows)
    slots = extract(question, terms)
    if 'topic' not in slots:
        return None

    def result(status, message='', choices=(), citations=(), period=None):
        return dict(status=status, context=slots, period=period, message=message,
                    choices=list(choices), citations=list(citations))

    if '起费时间' in slots['topic'] and AMOUNT.search(question) and len(slots['topic']) == 1:
        return result('unsupported', '起费日期不能说明收费金额，请补充资费条款。')
    dates = slots.get('date', [])
    if (len(dates) == 2 and all(re.fullmatch(rules.DAY, d) for d in dates)
            and re.search(re.escape(dates[0]) + r'\s*(?:和|与|、|对比)\s*' + re.escape(dates[1]), question)
            and not re.search('期间|至|之间', question)):
        # Compare two instants, never apply either day's result to a whole period.
        parts = [resolve(question.replace(other, '', 1), rows) for other in reversed(dates)]
        if all(p and p['status'] == 'resolved' for p in parts):
            choices, citations = [], []
            for part in parts:
                choices.extend(dict(c, day=part['period'][0]) for c in part['choices'])
                for r in part['citations']:
                    if r not in citations:
                        citations.append(r)
            return result('resolved', choices=choices, citations=citations)
    period = window(question, slots)
    if not period:
        return result('clarify', '请提供一个有效的办理日期，以便核对当时生效的条款。')
    start, end = period
    # Avoid interpreting explicit unknown objects as known near-neighbours.
    residue = question
    for field in ('service', 'audience'):
        for token in sorted(terms[field], key=len, reverse=True):
            residue = residue.replace(token, '')
    if (re.search('专线|宽带|套餐|客户|用户|业务线|物联网|个人|企业|政企|商户|校园|移动电话', residue)
            or re.search('不含|除了|除外|不适用|不是|非个人|非企业|非政企', question)):
        return result('unsupported', '当前材料无法核实该业务、对象或排除条件，请明确适用范围。')
    candidates = [r for r in rows if all(f not in slots or r[f] in slots[f]
                                         for f in ('topic', 'service', 'audience'))]
    if not candidates:
        return result('unsupported', '没有符合该业务和对象的已核对条款。')
    regions = slots.get('region', [])
    compare_group = slots.get('group') and regions and re.search('分别|比较|对比|各自|差异|区别|和|与', question)
    group_only = slots.get('group') and not compare_group
    relevant = [r for r in candidates if not r['region'] or
                (not group_only and (not regions or r['region'] in regions))]
    # Never pool authorization across ontologies. First determine validity in
    # each graph; then check for contradictions in the user's combined scope.
    by_owner = defaultdict(list)
    for r in relevant:
        by_owner[r['owner']].append(r)
    live = defaultdict(list)
    boundaries = []
    for owner_rows in by_owner.values():
        ends = rules.intervals(owner_rows)
        for r in owner_rows:
            last = ends[r['code']]
            if r['start'] > end or last < start:
                continue
            if r['start'] > start or last < end:
                boundaries.append(r)
            live[rules.scope(r)].append(r)
    if boundaries:
        return result('clarify', '所问时段跨越条款生效或失效日期，请补充具体办理日。', citations=boundaries, period=period)
    if not live:
        return result('unsupported', '所选材料中没有在该日期有效的适用条款。', period=period)
    for alternatives in live.values():
        if len({(r['value'], r['parent'], tuple(r['delegates'])) for r in alternatives}) > 1:
            return result('conflict', '所选本体的有效条款存在分歧，请核对来源和适用范围后再采用。',
                          citations=alternatives, period=period)
    choices = []
    citations = []
    missing = []
    domains = sorted({rules.domain(r) for r in relevant})
    for domain in domains:
        groups = live.get((*domain, ''), [])
        local = {k[-1]: v[0] for k, v in live.items() if k[:-1] == domain and k[-1]}
        targets = [''] if group_only else regions or ['', *sorted(local)]
        if compare_group:
            targets = ['', *regions]
        for region in targets:
            row = local.get(region) or (groups[0] if groups else None)
            if not row:
                missing.append('/'.join(domain))
                continue
            supporting = [row]
            if row['region']:
                parent = next((g for g in groups if g['owner'] == row['owner'] and rules.authorized(g, row)), None)
                if not parent:
                    return result('conflict', '未找到同期、同范围的集团授权，不能采用地方细则。', citations=[row], period=period)
                supporting.append(parent)
            for item in supporting:
                if item not in citations:
                    citations.append(item)
            choices.append(dict(region=region, service=row['service'], audience=row['audience'],
                                topic=row['topic'], value=row['value'], code=row['code'],
                                level='province' if row['region'] else 'group', owner=row['owner'],
                                replaces=row['replaces'], sources=[r['chunk'] for r in supporting],
                                basis=[r['code'] for r in supporting]))
    if not choices:
        return result('unsupported', '所选材料中没有在该日期有效的适用条款。', period=period)
    ask = []
    if not regions and not group_only and any(c['region'] for c in choices):
        ask.append('办理省份')
    for field, label in [('service', '业务'), ('audience', '客户类型')]:
        if (field not in slots and (field == 'service' or len({r[field] for r in candidates}) > 1)
                or (field == 'service' and any(alias in question and len(names)>1
                                               for alias, names in terms['service'].items()))):
            ask.append(label)
    message = '请补充' + '、'.join(ask) + '，以确定采用哪一项。' if ask else ''
    if missing:
        message += '未找到同期有效条款的范围有' + '、'.join(sorted(set(missing))) + '。'
    return result('clarify' if ask or missing else 'resolved', message, choices, citations, period)


def sections(decision):
    period = decision['period']
    when = (' 至 '.join(dict.fromkeys(period))) if period else ''
    refs = {(r['owner'], r['code']): dict(source=r['chunk'], quote=r['quote'])
            for r in decision['citations']}
    paragraphs = []
    for c in decision['choices']:
        if c['level'] == 'province':
            basis = '该省细则有同期集团授权'
        elif c['region']:
            basis = '所选材料未见同期适用的地方细则，按集团通则'
        else:
            basis = '集团通则'
        place = c['region'] or '集团'
        revision = f"。本条已替代 {c['replaces']}" if c['replaces'] else ''
        text = (f"{place} · {c['service']} · {c['audience']}，{c['topic']}为{c['value']}。"
                f"{c.get('day', when)} 适用 {c['code']}，{basis}{revision}。")
        paragraphs.append(dict(text=text, refs=[refs[c['owner'], k] for k in c['basis']]))
    if decision['status'] == 'conflict':
        for r in decision['citations']:
            text = f"待核对 · {r['region'] or '集团'} {r['code']} 记载的{r['topic']}为{r['value']}。"
            paragraphs.append(dict(text=text, refs=[refs[r['owner'], r['code']]]))
    if decision['message']:
        paragraphs.append(dict(text=decision['message'], refs=[] if paragraphs else list(refs.values())))
    return paragraphs
