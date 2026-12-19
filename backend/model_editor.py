"""Replay explicitly reviewed operations against one immutable ontology version."""
import hashlib
import math
import re

from . import ontology, store


def text(value, limit, label, optional=False):
    if not isinstance(value, str) or len(value.strip()) > limit or not optional and not value.strip():
        raise ValueError(f'请核对{label}，最多 {limit} 字')
    return value.strip()


def category(n):
    return n.get('concept') or ontology.TYPES[n['type']]['id']


def position(nodes):
    used = [(n['u'], n['v']) for n in nodes]
    for row in range(5):
        for col in range(5):
            u, v = .06 + col * .22, .06 + row * .22
            if all(math.hypot(2.8 * (u-x), v-y) > .20 for x, y in used):
                return dict(u=u, v=v)
    row = max((v for _, v in used), default=0)
    return dict(u=.1, v=row + .22)


def apply(db, info, graph, body, writer):
    steps = body['steps']
    if not isinstance(steps, list) or not 1 <= len(steps) <= 500:
        raise ValueError('请提交 1 到 500 条编辑操作')
    layers = ('concepts', 'schema', 'instances', 'edges')
    lookup = {key: {n['id']: n for n in graph[key]} for key in layers}
    reserved = {n['id'] for key in (*layers, 'pnodes', 'pedges') for n in graph.get(key, [])}
    chunks = None
    diff = []

    def insert(layer, item):
        key = item['id']
        if not re.fullmatch(r'mk_[a-zA-Z0-9_-]{1,80}', key) or key in reserved:
            raise ValueError('对象标识重复或无效，请重新添加')
        reserved.add(key)
        graph[layer].append(item)
        lookup[layer][key] = item

    def reference(item, op):
        nonlocal chunks
        key = op.get('chunk')
        if not key:
            return
        if chunks is None:
            from . import evidence
            chunks = {c['id'] for d in graph['docs'] for c in evidence.chunks(db, graph, d)}
        if key not in chunks:
            raise ValueError('请选择当前本体已有来源中的原文片段')
        if key not in item.setdefault('chunks', []):
            item['chunks'].append(key)
            diff.append(['+', '来源', (item.get('name') or item.get('label')) + ' · ' + key])

    def add_relation(layer, source, target, label, key):
        siblings = [e for e in graph[layer] if {source, target} == {e['source'], e['target']}]
        used = {e.get('curve', 0) * (1 if e['source'] == source else -1) for e in siblings}
        lane = 0
        while lane in used:
            lane = -lane if lane > 0 else 48-lane
        item = dict(id=key, source=source, target=target, label=label, curve=lane, chunks=[], manual=True)
        if source == target:
            item['loopIndex'] = len(siblings)
        insert(layer, item)
        return item

    def pattern(a, b, label, key):
        for e in graph['schema']:
            if (e['source'], e['target'], e['label']) == (a, b, label):
                return e['id']
        # The same edge can change types more than once. Replays must allocate
        # the same pattern ID even when the original edge used a legacy ID.
        pattern_key = 'mk_type_' + hashlib.sha256(store.dumps([key, a, b, label]).encode()).hexdigest()[:32]
        add_relation('schema', a, b, label, pattern_key)
        diff.append(['+', '关系类型', f"{lookup['concepts'][a]['name']} —{label}→ {lookup['concepts'][b]['name']}"])
        return pattern_key

    for op in steps:
        if not isinstance(op, dict) or op.get('layer') not in layers:
            raise ValueError('未知编辑操作')
        layer, key = op['layer'], op['id']
        current = lookup[layer].get(key)
        new = op.get('create') is True
        if new == bool(current):
            raise ValueError('对象已存在或不存在，请核对当前版本')
        before = len(diff)
        if layer in ('concepts', 'instances'):
            concept = layer == 'concepts'
            title = '概念' if concept else '实例'
            name = text(op.get('name', current and current['name']), 80, title + '名称')
            parent = None if concept else (op.get('concept') if new else category(current))
            if not concept and parent not in lookup['concepts']:
                raise ValueError('请选定已有概念')
            if (new or current['name'] != name) and any(n['name'] == name and
                    (concept or category(n) == parent) for n in graph[layer]):
                raise ValueError('同一类型中已有此名称，请选择已有对象或更换名称')
            if new:
                node = dict(id=key, name=name, chunks=[], manual=True, **position(graph[layer]))
                if concept:
                    if op['type'] not in ontology.TYPES:
                        raise ValueError('请选择概念类型')
                    node.update(type=op['type'], attrs=[], **{'def': ''})
                else:
                    node.update(concept=parent, type=lookup['concepts'][parent]['type'], props={})
                insert(layer, node)
                diff.append(['+', title, name if concept else name+' · '+lookup['concepts'][parent]['name']])
            else:
                node = current
                if node['name'] != name:
                    diff.append(['~', title, node['name']+' → '+name])
                    node['name'] = name
            if concept:
                if 'def' in op and op['def'] != node['def']:
                    node['def'] = text(op['def'], 2000, '定义', True)
                    node['definitionEdited'] = True
                    diff.append(['~', '定义', name+' · '+(node['def'] or '清空')])
                if 'attrs' in op and op['attrs'] != node['attrs']:
                    if not isinstance(op['attrs'], list) or len(op['attrs']) > 100:
                        raise ValueError('请核对属性列表')
                    node['attrs'] = list(dict.fromkeys(text(a, 80, '属性') for a in op['attrs']))
                    diff.append(['~', '属性', name+' · '+('、'.join(node['attrs']) or '清空')])
            elif 'key' in op:
                prop = text(op['key'], 80, '属性名')
                value = text(op['value'], 1000, '属性值')
                if node.get('props', {}).get(prop) != value:
                    from . import instance_edits
                    prior = node.get('props', {}).get(prop, '')
                    detail = instance_edits.apply(graph, dict(operation='property', old=name, node=key, key=prop, value=value))
                    diff.append(['~', '实例属性', detail + (f'（原值 {prior}）' if prior else '')])
            reference(node, op)
        else:
            types = layer == 'schema'
            nodes = lookup['concepts' if types else 'instances']
            a, b = (op['source'], op['target']) if new else (current['source'], current['target'])
            if a not in nodes or b not in nodes:
                raise ValueError('请选择同一层的两个端点')
            label = text(op['label'], 32, '关系名称')
            if any(e['id'] != key and (e['source'], e['target'], e['label']) == (a,b,label) for e in graph[layer]):
                raise ValueError('这两个对象已有同方向的同名关系')
            edge = add_relation(layer, a, b, label, key) if new else current
            if new or edge['label'] != label:
                rename = '' if new else edge['label']+' → '
                edge.update(label=label, manual=True)
                if types:
                    linked = [e for e in graph['edges']+graph.get('pedges', []) if e.get('schema') == key]
                    for e in linked:
                        if any(x is not e and x['source']==e['source'] and x['target']==e['target']
                               and x['label']==label for x in graph['edges']):
                            raise ValueError('改名会产生重复实例关系')
                        e.update(label=label, manual=True)
                    if linked:
                        diff.append(['~', '同步关系', str(len(linked))+' 条实例关系将同步改名'])
                else:
                    edge['schema'] = pattern(category(nodes[a]), category(nodes[b]), label, key)
                detail = f"{nodes[a]['name']} —{rename}{label}→ {nodes[b]['name']}"
                diff.append(['+' if new else '~', '关系类型' if types else '实例关系', detail])
            reference(edge, op)
        if len(diff) == before:
            raise ValueError('内容没有变化')
        if op.get('via') == 'agent':
            for row in diff[before:]:
                row[2] += ' · Agent 提议'

    if body.get('preview'):
        if body.get('question'):
            from .retrieval import query
            data = dict(scopes=[info['id']], question=body['question'])
            return dict(published=query(db, data), draft=query(db, data, {info['id']: (info, graph)}))
        return dict(graph=graph, diff=diff)
    note = text(body.get('note', ''), 80, '版本说明', True)
    return writer(db, info, graph, note or '本体管理 · 保存建模草稿', diff)
