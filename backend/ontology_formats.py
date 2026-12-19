"""Adapters from external ontology files to the workbench graph interchange shape."""
import json
from . import compat
from collections import defaultdict
from urllib.parse import unquote, urljoin
import xml.etree.ElementTree as ET


def rows(value, label):
    if not isinstance(value, list) or not all(isinstance(x, dict) for x in value):
        raise ValueError(f'{label} 必须是对象数组')
    return value


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('JSON 字段重复：'+key[:80])
        result[key] = value
    return result


def read(text):
    if text.lstrip().startswith('<'):
        return read_owl(text)
    try:
        data = json.loads(text, object_pairs_hook=unique_object)
    except json.JSONDecodeError as exc:
        raise ValueError(f'JSON 格式错误，请检查第 {exc.lineno} 行第 {exc.colno} 列') from None
    if isinstance(data,list):
        if len(data)!=2 or not all(isinstance(d,dict) for d in data):
            raise ValueError('请选一个本体，或同时选入配套的 ontology.json 和 instances.json')
        definition,records = data
        if 'objects' in records:
            definition,records = records,definition
        return read_pair(definition,records)
    if not isinstance(data, dict):
        raise ValueError('请选择本体 JSON 对象或 RDF/XML 文件')
    if isinstance(data.get('ontology'),dict) and isinstance(data.get('instances'),dict):
        return read_pair(data['ontology'],data['instances'])
    if data.get('importFormat')=='JSON' and isinstance(data.get('importData'),dict):
        data=data['importData']
    if 'data' in data and isinstance(data['data'], dict) and 'objects' in data['data']:
        data = data['data']
    if 'objects' in data:
        return read_objects(data)
    if 'instances' in data and 'concepts' not in data and 'graph' not in data:
        raise ValueError('缺少对象定义，请同时选入配套的 ontology.json 和 instances.json')
    if 'graph' in data or 'concepts' in data:
        formats = [None, 'knowknow-ontology/1']
        if compat.PREVIOUS_NAME:
            formats.append(compat.PREVIOUS_NAME + '-ontology/1')
        if data.get('format') not in formats:
            raise ValueError('不支持该本体包格式或版本')
        return data, 'KnowKnow JSON', []
    raise ValueError('未识别本体结构。JSON 应包含 graph、concepts 或 objects，可下载示例核对。')


def read_pair(definition,records):
    if 'objects' not in definition or 'instances' not in records or 'objects' in records:
        raise ValueError('一次只能导入一个本体。双文件需要对象定义和对应的实例集')
    for field in ('ontologyId','ontologyVersion','instanceSetId'):
        if not definition.get(field) or definition[field]!=records.get(field):
            raise ValueError('本体和实例集不匹配，请核对 '+field)
    return read_objects(dict(definition,instances=records['instances'],relations=records.get('relations',[])))


def read_objects(data):
    """Only import named records. Never connect to databases or run action scripts."""
    concepts, schema, instances, edges = [], [], [], []
    names = defaultdict(list)
    attributes, links = {}, {}
    for obj in rows(data['objects'], 'objects'):
        name = obj['objectName']
        key = obj.get('objectId', name)
        names[name].append(key)
        attrs = []
        for field in ('attributes','unstructuredAttributes'):
            for a in rows(obj.get(field) or [], field):
                attrs.append(a['attributeName'])
                if 'attributeId' in a:
                    attributes[key,a['attributeId']] = a['attributeName']
        concepts.append({'id':key, 'name':name, 'def':obj.get('objectDesc') or '', 'attrs':attrs})

    def endpoint(link, side):
        ref = link.get(side+'Id', link.get(side+'ObjectId'))
        if ref is not None:
            return ref
        name = link.get(side+'ObjectName') or link.get(side+'Name')
        if len(names[name]) != 1:
            raise ValueError('关系端点未找到或名称不唯一，请提供对象 ID')
        return names[name][0]

    for link in rows(data.get('links', []), 'links'):
        item = dict(source=endpoint(link,'source'), target=endpoint(link,'target'),
                    label=link.get('linkInfo') or link.get('linkName'))
        if 'linkId' in link:
            item['id'] = link['linkId']
            links[item['id']] = item
        schema.append(item)
    warnings = ['仅导入文件内的定义、记录和规则行动说明。不会连接数据源、执行脚本或加载外部原文。']
    if 'instances' not in data and data.get('instanceSetId'):
        warnings.append('未附带实例集。如需一并导入，请同时选入 ontology.json 和 instances.json。')
    skipped = 0
    for record in rows(data.get('instances',[]),'instances'):
        if record.get('generated'):
            skipped += 1
            continue
        parent = record['objectId']
        props = {}
        for attr in rows(record.get('attributeValues',[]),'attributeValues'):
            key = attributes.get((parent,attr['attributeId']))
            if key is None or key in props:
                raise ValueError('实例属性未定义或存在同名多值，请核对对象定义')
            props[key] = attr['value']
        instances.append(dict(id=record['instanceId'],concept=parent,name=record['instanceName'],props=props))
    for record in rows(data.get('relations',[]),'relations'):
        if record.get('generated'):
            skipped += 1
            continue
        link = links.get(record['linkId'])
        if link is None:
            raise ValueError('实例关系未找到对应的关系类型')
        edges.append(dict(source=record['sourceInstanceId'],target=record['targetInstanceId'],
                          schema=link['id'],label=link['label']))
    if skipped:
        warnings.append(f'已跳过 {skipped} 项标为自动生成的示例实例或关系。')
    for field, prefix, kind, title in [('tags','tag','rule','业务规则'),('actions','action','action','行动定义')]:
        items = rows(data.get(field, []), field)
        if not items:
            continue
        category = 'category_'+field
        concepts.append(dict(id=category, name=title, type=kind, attrs=['说明']))
        for index,item in enumerate(items):
            key = prefix+'_'+str(item.get(prefix+'Id',index))
            instances.append(dict(id=key, name=item[prefix+'Name'], concept=category,
                                  props={'说明':item.get(prefix+'Desc') or ''},
                                  scopeConcepts=item.get('scopeObjectIds') or []))
            for target in item.get('actionIds') or []:
                edges.append(dict(source=key,target='action_'+str(target),label='要求行动'))
    graph = dict(concepts=concepts, schema=schema, instances=instances, edges=edges)
    info = dict(name=data.get('ontologyName'), desc=data.get('ontologyDesc') or '', version=data.get('ontologyVersion'))
    return dict(ontology=info, graph=graph), '对象与关系 JSON', warnings


RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
OWL = 'http://www.w3.org/2002/07/owl#'
XML = 'http://www.w3.org/XML/1998/namespace'
for prefix, uri in [('owl',OWL),('rdf',RDF),('rdfs',RDFS)]:
    ET.register_namespace(prefix, uri)


def tag(ns, key):
    return '{'+ns+'}'+key


def read_owl(text):
    """Named classes, named properties and individuals in a flat RDF/XML document."""
    if '<!DOCTYPE' in text or '<!ENTITY' in text or '\x00' in text:
        raise ValueError('请移除 XML 文档类型及实体声明，使用 UTF-8 的 RDF/XML')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise ValueError('RDF/XML 解析失败：'+str(exc)) from None
    if root.tag != tag(RDF,'RDF'):
        raise ValueError('仅支持以 rdf:RDF 为根的 RDF/XML 格式')
    base = root.get(tag(XML,'base'), 'https://local.invalid/ontology')
    warnings = ['按具名类、属性和个体导入。不会加载外部引用或执行 OWL 推理。']
    classes, properties, individuals = {}, {}, {}
    schema, edges = [], []
    info = {}

    def resource(node):
        uri = node.get(tag(RDF,'resource'))
        return urljoin(base,uri) if uri is not None else None

    def name(node, uri):
        labels = [el for el in node.findall(tag(RDFS,'label')) if el.text]
        labels.sort(key=lambda el:not el.get(tag(XML,'lang'),'').startswith('zh'))
        return labels[0].text if labels else unquote(uri.split('#')[-1].rstrip('/').rsplit('/',1)[-1])

    records = []
    skipped = 0
    for node in root:
        about = node.get(tag(RDF,'about'))
        if about is None and tag(RDF,'ID') in node.attrib:
            about = '#'+node.get(tag(RDF,'ID'))
        if about is None:
            skipped += 1
            continue
        key = urljoin(base,about)
        types = [resource(el) for el in node.findall(tag(RDF,'type'))]
        kind = node.tag[1:].replace('}','',1)
        if kind == RDF+'Description':
            kind = next((x for x in types if x in (OWL+'Class',RDFS+'Class',OWL+'ObjectProperty',
                        OWL+'DatatypeProperty',OWL+'Ontology')),kind)
        label = name(node,key)
        if kind == OWL+'Ontology':
            info['name'] = label
        elif kind in (OWL+'Class',RDFS+'Class'):
            if key in classes:
                raise ValueError('类标识重复：'+key[:80])
            classes[key] = {'id':key, 'name':label, 'def':node.findtext(tag(RDFS,'comment')) or '', 'attrs':[]}
            for parent in node.findall(tag(RDFS,'subClassOf')):
                target = resource(parent)
                if target and target != OWL+'Thing':
                    schema.append(dict(source=key, target=target, label='子类属于'))
                else:
                    skipped += 1
        elif kind in (OWL+'ObjectProperty',OWL+'DatatypeProperty'):
            domains = [resource(el) for el in node.findall(tag(RDFS,'domain'))]
            ranges = [resource(el) for el in node.findall(tag(RDFS,'range'))]
            properties[key] = (label,kind,domains,ranges)
        else:
            records.append((key, label, node, types+[kind]))
    for key,(label,kind,domains,ranges) in properties.items():
        if len(domains)!=1 or domains[0] not in classes:
            skipped += 1
        elif kind == OWL+'DatatypeProperty':
            classes[domains[0]]['attrs'].append(label)
        elif len(ranges)==1 and ranges[0] in classes:
            schema.append(dict(id=key, source=domains[0], target=ranges[0], label=label))
        else:
            skipped += 1
    for key,label,node,types in records:
        parents = list(dict.fromkeys(t for t in types if t in classes))
        if not parents:
            skipped += 1
            continue
        if len(parents)>1:
            raise ValueError('个体属于多个类，请先明确主类：'+label[:80])
        if key in individuals:
            raise ValueError('个体标识重复：'+key[:80])
        item = dict(id=key, name=label, concept=parents[0], props={})
        individuals[key] = item
        for attr in node:
            uri = attr.tag[1:].replace('}','',1)
            if uri.startswith((RDF,RDFS,OWL)):
                continue
            prop = properties[uri][0] if uri in properties else name(attr,uri)
            target = resource(attr)
            if target:
                edges.append(dict(source=key, target=target, label=prop))
            elif attr.text is not None and not len(attr):
                if prop in item['props']:
                    raise ValueError('暂不支持同名属性多个值：'+prop[:80])
                item['props'][prop] = attr.text
            else:
                skipped += 1
    if skipped:
        warnings.append(f'{skipped} 项匿名、复杂或未声明适用类的定义无法完整映射，请核对预览。')
    graph = dict(concepts=list(classes.values()), schema=schema, instances=list(individuals.values()), edges=edges)
    return dict(ontology=info, graph=graph), 'OWL · RDF/XML', warnings


def write_owl(info, graph):
    """Use generated property names as XML names. Business names are labels, never markup."""
    if not graph['concepts']:
        raise ValueError('该本体没有可导出的具名类，请选择 KnowKnow JSON')
    ns = 'urn:knowknow:'+info['id']+':v'+str(info['version'])+'#'
    root = ET.Element(tag(RDF,'RDF'))
    def record(kind, uri, label):
        el = ET.SubElement(root,tag(OWL,kind),{tag(RDF,'about'):uri})
        ET.SubElement(el,tag(RDFS,'label')).text = label
        return el

    def ref(el, uri, kind, ns=RDFS):
        ET.SubElement(el,tag(ns,kind),{tag(RDF,'resource'):uri})

    record('Ontology', ns[:-1], info['name'])
    concepts, instances, attributes, relations = {}, {}, {}, {}
    for i,c in enumerate(graph['concepts']):
        uri = ns+'class'+str(i)
        el = record('Class', uri, c['name'])
        ET.SubElement(el,tag(RDFS,'comment')).text = c['def']
        concepts[c['id']] = (uri,el)

    def attribute(parent,key):
        if (parent,key) not in attributes:
            uri = ns+'attr'+str(len(attributes))
            ref(record('DatatypeProperty',uri,key), concepts[parent][0], 'domain')
            attributes[parent,key] = uri
        return attributes[parent,key]

    def relation(a,b,label):
        if (a,b,label) not in relations:
            uri = ns+'link'+str(len(relations))
            el = record('ObjectProperty',uri,label)
            ref(el, concepts[a][0], 'domain')
            ref(el, concepts[b][0], 'range')
            relations[a,b,label] = uri
        return relations[a,b,label]

    for c in graph['concepts']:
        for key in c['attrs']:
            attribute(c['id'],key)
    for link in graph['schema']:
        a,b = link['source'],link['target']
        if link['label']=='子类属于':
            ref(concepts[a][1],concepts[b][0],'subClassOf')
        else:
            relation(a,b,link['label'])
    for i,node in enumerate(graph['instances']):
        uri, parent = ns+'instance'+str(i), node['concept']
        el = record('NamedIndividual',uri,node['name'])
        ref(el,concepts[parent][0],'type',RDF)
        instances[node['id']] = (uri,parent,el)
        for key,value in node.get('props',{}).items():
            prop = attribute(parent,key)
            ET.SubElement(el,tag(ns,prop[len(ns):])).text = str(value)
    for edge in graph['edges']:
        _,a,el = instances[edge['source']]
        dest,b,_ = instances[edge['target']]
        prop = relation(a,b,edge['label'])
        ref(el,dest,prop[len(ns):],ns)
    return ET.tostring(root,encoding='utf-8',xml_declaration=True)
