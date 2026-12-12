const DATASETS = {}, ONTS = [], DOCS = [], PATHS = {}, VERSIONS_BY = {};
let CHATS = [], PROJECTS = [];
const TYPES = {
  scenario: { name: '业务场景', color: '#245ABD', concept: 'C_scenario' },
  step:     { name: '业务环节', color: '#7148BC', concept: 'C_step' },
  system:   { name: '支撑系统', color: '#A65B0E', concept: 'C_system' },
  data:     { name: '数据对象', color: '#027969', concept: 'C_data' },
  role:     { name: '岗位角色', color: '#B73360', concept: 'C_role' },
  rule:     { name: '业务规则', color: '#8B620E', concept: 'C_rule', shape: 'hex', fill: '#FFF5D4', activeFill: '#FFE9AD' },
  action:   { name: '行动', color: '#046E92', concept: 'C_action', shape: 'act', fill: '#E1F4FC', activeFill: '#BFE8F8' }
};
const LIME = '#087869';
const CORAL = '#BE3E32';
const SAMPLE_QS = {
  o1: [
    { q: '家庭宽带装机依赖哪些系统？', tag: '依赖查询 · 多跳路径' },
    { q: '开通激活前要满足什么条件？', tag: '规则 · 行动' },
    { q: '资源核查失败会影响哪些环节？', tag: '影响分析' },
    { q: '装维调度系统还支撑哪些环节？', tag: '反向查询' },
    { q: '装机费用怎么收？', tag: '本体外问题' }
  ],
  o5: [
    { q: '宽带断网报修要经过哪些环节？', tag: '流程查询' },
    { q: '什么情况下可以远程修复？', tag: '规则 · 行动' },
    { q: '报修工单会派给谁？', tag: '关系查询' }
  ]
};
const TEMPLATES = [
  { id: 'telco', name: '运营商业务流程模板', desc: '场景 · 环节 · 规则 · 行动 · 系统 · 数据 · 角色', note: '7 个概念、11 种关系模式，适合办理流程类业务', rec: true },
  { id: 'tariff', name: '产品资费模板', desc: '套餐 · 资费项 · 适用条件 · 优惠规则', note: '适合资费、套餐、营销政策' },
  { id: 'blank', name: '空白本体', desc: '不预设概念，从材料中自动归纳', note: '适合从零梳理概念的全新领域' }
];
const AGENTS = [
  { id: 'qa', name: '问答 Agent', short: '问答', glyph: 'chat', color: '#52647C', builtin: true, enabled: true, default: true,
    desc: '只沿当前本体的概念、实例、规则与关系推理，回答依赖、影响、前置条件等问题，并为每条结论附上原文证据。',
    abilities: ['依赖与影响分析', '规则与前置条件查询', '本体外问题如实拒答'], tools: ['本体检索', '路径推理', '证据校验'],
    triggers: ['默认处理所有提问'], perm: '只读', runs: 312 },
  { id: 'build', name: '本体构建 Agent', short: '构建', glyph: 'layers', color: '#6850B6', builtin: true, enabled: true,
    desc: '根据上传的材料和说明构建新本体。可以基于预设模板（如运营商业务流程模板）或从空白开始，候选关系可以逐项核对，确认后写入本体管理。',
    abilities: ['从材料新建本体', '基于预设模板构建', '抽取规则与行动', '构建后质量自检'], tools: ['文档解析', '片段切分', '实体与关系抽取', '规则抽取', '本体层归纳'],
    triggers: ['“新建一个……本体”', '“基于模板构建……”', '上传文件并选择“新建本体”'], perm: '创建新本体；已有本体不受影响', runs: 9 },
  { id: 'update', name: '本体更新 Agent', short: '更新', glyph: 'reset', color: '#0B7867', builtin: true, enabled: true,
    desc: '用新文件或对话中的说明更新、编辑已有本体：补充实体与关系、修改属性、重命名、合并别名。所有修改先生成变更提案，确认后才写入新版本。',
    abilities: ['用文件补充本体', '对话中纠错与补充', '重命名 / 合并别名', '版本管理'], tools: ['变更比对', '约束校验', '影响分析', '提案生成'],
    triggers: ['“补充：……”', '“把 A 改名为 B”', '上传文件并选择“补充到当前本体”'], perm: '提案需人工确认', runs: 27 },

];
const COMPARE_QUESTION = '这些本体的办理环节和支撑系统有哪些异同？';
function chatScopes() { return [STATE.scope, ...(curChat()?.references || [])].filter(Boolean); }
function scopeKey(ids) {
  if (ids.length === 1) return ids[0];
  const key = ids.join('+');
  if (!DATASETS[key]) {
    const combined = { concepts: [], schema: [], instances: [], edges: [], pnodes: [], pedges: [] };
    ids.forEach((owner, i) => {
      const d = DATASETS[owner], prefix = i ? owner + '_' : '';
      if (d.nativeLayout) combined.nativeLayout = true;
      for (const n of d.concepts) combined.concepts.push({ ...n, owner, id: prefix + n.id });
      for (const e of d.schema) combined.schema.push({ ...e, owner, id: prefix + e.id, source: prefix + e.source, target: prefix + e.target });
      for (const k of ['instances', 'pnodes']) for (const n of d[k]) combined[k].push({ ...n, owner, id: prefix+n.id, scopeConcepts: n.scopeConcepts?.map(k=>prefix+k), concept: prefix + (n.concept || TYPES[n.type].concept) });
      for (const k of ['edges', 'pedges']) for (const e of d[k]) combined[k].push({ ...e, owner, id:prefix+e.id, source:prefix+e.source, target:prefix+e.target, schema: prefix + e.schema });
    });
    DATASETS[key] = combined;
  }
  return key;
}
