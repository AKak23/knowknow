"""Review adapter for scoped clauses. Edges are explicit references in one graph version."""
import re
from collections import defaultdict
from datetime import date, timedelta

from . import store


REGIONS = '北京 天津 上海 重庆 河北 河南 云南 辽宁 黑龙江 湖南 安徽 山东 新疆 江苏 浙江 江西 湖北 广西 甘肃 山西 内蒙古 陕西 吉林 福建 贵州 广东 青海 西藏 四川 宁夏 海南 香港 澳门 台湾'.split()
DAY = r'\d{4}(?:年\d{1,2}月\d{1,2}日|[-/.]\d{1,2}[-/.]\d{1,2})'
CODE = r'[A-Za-z0-9一-龥_-]{1,32}'
ISSUER = r'(?P<issuer>集团|(?:' + '|'.join(REGIONS) + r')(?:省|市|自治区)?)(?:公司)?(?:通则|规范|细则|规定)\s*'
HEADER = ISSUER + r'[〔（【(](?P<code>' + CODE + r')[〕）】)]'
ARTICLE = r'第[零一二三四五六七八九十百千〇\d]{1,12}条'
ARTICLE_HEADER = ISSUER + rf'(?P<code>{ARTICLE})'
PROSE = re.compile(
    ARTICLE_HEADER + r'[：:]?'
    rf'(?:依据集团(?:规范|通则|规定)(?P<parent>{ARTICLE})[，,])?'
    rf'自(?P<start>{DAY})起(?:至(?P<end>{DAY})止)?[，,]'
    r'(?P<audience>[\w·]{2,24}?)办理(?P<service>[\w·]{2,32})(?:[（(](?:简称|又称)(?P<alias>[\w·]{2,16})[）)])?[，,]'
    r'(?:自|从)?(?P<value>[\w·]{2,32}?)(?:开始|起)(?:计费|收费)'
    r'(?:[，,](?P<grant>允许[一-龥、]+细化|不得细化|不允许各省细化|禁止各省细化))?'
    rf'(?:[，,](?:替代|取代|代替)(?P<replaces>{ARTICLE}))?[。.]?'
)
ARTICLE_START = re.compile(ARTICLE_HEADER)
START = re.compile(HEADER)
CLAUSE = re.compile(
    HEADER + r'[：:，,]?'
    rf'(?:依据[〔（【(](?P<parent>{CODE})[〕）】)][，,]?)?'
    rf'自(?P<start>{DAY})起(?:至(?P<end>{DAY})止)?[，,]'
    r'(?P<service>[\w·]{2,32})(?:[（(](?:简称|又称)(?P<alias>[\w·]{2,16})[）)])?'
    r'(?:面向|适用于|针对)(?P<audience>[\w·]{2,24})[，,]'
    r'(?P<topic>[\w·]{2,24}?)(?:为|是|按)(?P<value>[^，,。；;\n]{1,80})'
    r'(?:[，,](?P<grant>允许[一-龥、]+细化|不得细化|不允许各省细化|禁止各省细化))?'
    rf'(?:[，,](?:替代|取代|代替)[〔（【(](?P<replaces>{CODE})[〕）】)])?[。.]?'
)


def iso(text):
    return date(*map(int, re.findall(r'\d+', text))).isoformat()


def parse_clause(quote):
    """Only a complete sentence can grant or supersede. Never infer from a file path."""
    text = re.sub(r'\s+', '', quote)
    match = CLAUSE.fullmatch(text) or PROSE.fullmatch(text)
    if not match:
        raise ValueError('需核对编号、有效期、业务、对象、口径及授权原句')
    fields = match.groupdict('')
    issuer = fields.pop('issuer')
    fields['region'] = next((r for r in REGIONS if issuer.startswith(r)), '')
    if match.re is PROSE:
        fields['topic'] = '起费时间'
        prefix = fields['region'] or '集团'
        fields['code'] = prefix + fields['code']
        if fields['parent']:
            fields['parent'] = '集团' + fields['parent']
        if fields['replaces']:
            fields['replaces'] = prefix + fields['replaces']
        if re.search('不|未|不得|禁止|另行|除外|仅限', fields['value']):
            raise ValueError('含否定或附加条件，需核对起费条件')
    grant = fields.pop('grant')
    regions = []
    if grant.startswith('允许'):
        regions = grant[2:-2].split('、')
        if regions != ['各省'] and any(r not in REGIONS for r in regions):
            raise ValueError('无法核定授权地区')
    if (fields['region'] and regions) or (not fields['region'] and fields['parent']):
        raise ValueError('授权层级不明确')
    fields['delegates'] = regions
    try:
        fields['start'] = iso(fields['start'])
        fields['end'] = iso(fields['end']) if fields['end'] else ''
    except ValueError:
        raise ValueError('条款日期无效') from None
    if fields['end'] and fields['end'] < fields['start']:
        raise ValueError('条款有效期倒置')
    return fields


def describe(rule):
    if rule.get('error'):
        return rule['code'] + ' · ' + rule['error']
    scope = ' / '.join([rule['region'] or '集团', rule['service'], rule['audience'], rule['topic']])
    authority = ('依据 ' + (rule['parent'] or '待核对') if rule['region'] else
                 ('允许' + '、'.join(rule['delegates']) + '细化' if rule['delegates'] else '未获细化授权'))
    change = ' · 替代 ' + rule['replaces'] if rule['replaces'] else ''
    return f"{rule['code']} · {scope} · {rule['start']} 至 {rule['end'] or '未注明'} · {authority}{change}"


# Only accept a complete, unqualified adjustment in one continuous passage.
# The descriptive key is not a document number and cannot grant authority.
NOTICE = re.compile(
    rf'(?:根据|依据)集团(?:通则|规范|规定)[〔【](?P<parent>{CODE})[〕】](?:的)?授权[，,]'
    r'(?P<region>' + '|'.join(REGIONS) + r')(?:省|市|自治区)?(?:分公司|公司)'
    r'对(?P<audience>个人客户|企业客户|政企客户|新客户|老客户)'
    r'(?P<service>[\w·]{2,24}?)业务(?:作|做)如下调整[。：:]'
    rf'自(?P<start>{DAY})起[，,](?:用户)?(?P<event>激活|开通|竣工|签收|验收)(?:后(?:的)?)?'
    r'(?P<offset>次日|当日)开始(?:计费|收费)[。.]?'
)


def notice_regions(text):
    if not re.search('补充通知|如下调整|分公司.{0,30}(?:授权|修订|调整|例外)', text):
        return []
    if not re.search('起费|计费|收费', text):
        return []
    # A title above an already numbered clause is not a second rule.
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if lines and lines[0].endswith('补充通知') and len(lines)>1 and all(
            START.match(line) or ARTICLE_START.match(line) for line in lines[1:]):
        return []
    return [r for r in REGIONS if r in text]


def local_notice(text, regions):
    lines = text.strip().splitlines()
    quote = text.strip()
    if (len(lines) > 1 and re.fullmatch(r'关于[^。]{1,80}补充通知', lines[0].strip())
            and not re.search('除外|例外|仅|暂|不|特殊|试行|征求意见|草案', lines[0])):
        quote = quote[len(lines[0]):].strip()
    match = NOTICE.fullmatch(re.sub(r'\s+', '', quote))
    if match and len(regions) == 1:
        try:
            start = iso(match['start'])
        except ValueError:
            pass
        else:
            return quote, dict(code=f"{match['region']}补充通知（未编号，{start}，依据{match['parent']}）",
                               parent=match['parent'], region=match['region'], service=match['service'],
                               audience=match['audience'], topic='起费时间', value=match['event']+match['offset'],
                               start=start, end='', alias='', replaces='', delegates=[])
    return text.strip(), dict(code='、'.join(regions)+'补充通知', error='未能核实地方计费调整，请核对原文、授权、日期、对象及例外条件')


def candidates(docs):
    for doc in docs:
        for chunk in doc['chunks']:
            text = chunk.get('quote') or chunk.get('text', '')
            regions = notice_regions(text)
            if regions:
                quote, rule = local_notice(text, regions)
                yield dict(a=describe(rule), aType=rule.get('value','暂缓'), quote=quote,
                           chunk=chunk['id'], policy=rule)
                if not rule.get('error'):
                    continue
            for line in re.findall(r'[^。\n]+。?', text):
                quote = line.strip()
                header = START.match(quote) or ARTICLE_START.match(quote)
                # Ordinary prose articles stay in the regular extraction path.
                if header and header.re is ARTICLE_START and not re.search('起费|计费|收费', quote):
                    continue
                if not header:
                    continue
                try:
                    rule = parse_clause(quote)
                except ValueError as exc:
                    rule = dict(code=header['code'], error=str(exc))
                yield dict(a=describe(rule), aType=rule.get('value', '暂缓'), quote=quote,
                           chunk=chunk['id'], policy=rule)


def attach(graph, facts):
    """Keep rule nodes and their parent/replacement edges out of untyped text triples."""
    seen = {(r['chunk'], r['quote']) for r in graph.get('policies', [])}
    for fact in facts:
        if 'policy' in fact and (fact['chunk'], fact['quote']) not in seen:
            rule = dict(fact['policy'], chunk=fact['chunk'], quote=fact['quote'])
            graph.setdefault('policies', []).append(rule)
            seen.add((rule['chunk'], rule['quote']))


def domain(rule):
    return rule['service'], rule['audience'], rule['topic']


def scope(rule):
    return (*domain(rule), rule['region'])


def authorized(parent, child):
    return (parent and not parent['region'] and domain(parent) == domain(child)
            and parent['code'] == child['parent']
            and any(r in ('各省', child['region']) for r in parent['delegates']))


def intervals(rules):
    """Inclusive original dates. A successor ends its predecessor permanently."""
    ends = {r['code']: r['end'] or '9999-12-31' for r in rules}
    for r in rules:
        old = r['replaces']
        if old in ends:
            last = date.fromisoformat(r['start']) - timedelta(days=1)
            ends[old] = min(ends[old], last.isoformat())
    return ends


def problems(rules):
    """Check the selected subset, including the impact of a new parent on existing children."""
    errors = [f"{r['code']} {r['error']}" for r in rules if r.get('error')]
    if errors:
        return errors
    by_code = {r['code']: r for r in rules}
    if len(by_code) != len(rules):
        return ['条款编号重复，请核对版本和来源']
    for r in rules:
        if r['replaces']:
            old = by_code.get(r['replaces'])
            if not old or scope(old) != scope(r) or old['start'] >= r['start']:
                errors.append(r['code'] + ' 缺少同范围、较早生效的被替代条款')
    if errors:
        return errors
    ends = intervals(rules)
    groups = defaultdict(list)
    for r in rules:
        groups[scope(r)].append(r)
        if r['region']:
            parent = by_code.get(r['parent'])
            if not authorized(parent, r):
                errors.append(r['code'] + ' 缺少同一业务、对象和口径的集团授权，请一起核对上位条款')
            elif parent['start'] > r['start'] or ends[parent['code']] < ends[r['code']]:
                errors.append(r['code'] + ' 超出上位条款有效期，请核对授权或同步修订细则')
    for rows in groups.values():
        ordered = sorted(rows, key=lambda r: r['start'])
        for a, b in zip(ordered, ordered[1:]):
            if ends[a['code']] >= b['start']:
                errors.append(f"{a['code']} 与 {b['code']} 同范围有效期重叠，需核对明确替代关系")
    return errors


def validate(graph):
    issues = problems(graph.get('policies', []))
    if issues:
        raise store.Conflict('请暂缓相关条款。' + '。'.join(issues))
