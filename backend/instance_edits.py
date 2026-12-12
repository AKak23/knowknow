"""Reviewed changes to instances and their relationships."""


def named(graph, name, node=None):
    matches=[n for n in graph['instances'] if n['name']==name and (not node or n['id']==node)]
    if len(matches)!=1:
        raise ValueError(f'未找到唯一实例「{name}」，请核对本体和名称')
    return matches[0]


def apply(graph, body):
    op=body['operation']
    n=named(graph,body['old'],body.get('node'))
    if op=='property':
        key,value=body['key'].strip(),body['value'].strip()
        if not key or not value or len(key)>80 or len(value)>1000:
            raise ValueError('属性名或属性值为空或过长')
        n.setdefault('props',{})[key]=value
        n['editedProps']=sorted(set(n.get('editedProps',[]))|{key})
        n.get('propChunks',{}).pop(key,None)
        return f"{n['name']} · {key} = {value}"
    if op=='delete-node':
        graph['instances'].remove(n)
        graph['edges']=[e for e in graph['edges'] if n['id'] not in (e['source'],e['target'])]
        return '删除实例及相连关系：'+n['name']
    target=named(graph,body['name'])
    if target==n:
        raise ValueError('请选择两个不同的实例')
    if op=='delete-edge':
        matches=[e for e in graph['edges'] if (e['source'],e['label'],e['target'])==(n['id'],body['label'],target['id'])]
        if not matches:
            raise ValueError('没有找到指定方向的关系')
        graph['edges']=[e for e in graph['edges'] if e not in matches]
        return f"移除关系：{n['name']} —{body['label']}→ {target['name']}"
    if n.get('concept',n['type'])!=target.get('concept',target['type']):
        raise ValueError('仅能合并类型相同的实例')
    target['aliases']=sorted(set(target.get('aliases',[])+n.get('aliases',[])+[n['name']]))
    inherited={k:v for k,v in n.get('propChunks',{}).items() if k not in target.get('props',{})}
    target['propChunks']={**inherited,**target.get('propChunks',{})}
    target['chunks']=list(dict.fromkeys(target.get('chunks',[])+n.get('chunks',[])))
    edited=set(target.get('editedProps',[])) | (set(n.get('editedProps',[]))-set(target.get('props',{})))
    if edited:
        target['editedProps']=sorted(edited)
    target['props']={**n.get('props',{}),**target.get('props',{})}
    graph['instances'].remove(n)
    merged={}
    for edge in graph['edges']:
        for field in ('source','target'):
            if edge[field]==n['id']:
                edge[field]=target['id']
        key=(edge['source'],edge['label'],edge['target'])
        if key in merged:
            merged[key]['chunks']=list(dict.fromkeys(merged[key].get('chunks',[])+edge.get('chunks',[])))
        else:
            merged[key]=edge
    graph['edges']=list(merged.values())
    return f"合并 {n['name']} → {target['name']}"
