// Use the reviewed wording for prompts that can also match an offline answer.
const broadbandQuestions = SAMPLE_QS.o1.map(item => item.q);
const resourceQuestion = '资源核查依赖哪个系统？';
const technicianQuestion = '装维人员处理施工工单时要用哪个 App？';
const marketingQuestions = {
  comparison: '这四个省份的营销方案有什么不同的侧重点',
  recommendations: '根据每个省份的数据和情况，生成一个对于家庭营销的营销建议',
  segment: '地板价用户有什么特征，有什么营销建议',
  boundary: '如果三期为 8、8、8.03 元，还算地板价吗？',
  beijing: '北京一户千兆宽带家庭只有书房开会断线，可以直接推荐FTTR吗？请结合家庭组网办理判断和北京试点，说清工程师先测哪里、入户也持续异常时转什么单，并分别给出原文。',
  henan: '河南一位保号客户最近三个完整账期每月都付8元，用量稳定。按指标字典算哪一档？按河南试点，营业员先核对什么，再给客户哪两种选择？请分别引用两份材料。',
  hebei: '河北廊坊的家庭甲搬家，旧址拆线、新址可装。客户确认后怎么关联两址？按流失分析口径和河北工单算例，旧址8日停用、新址10日激活，应怎样分别记线路和家庭？请分别引用依据。',
  guangxi: '广西一个无本网宽带的家庭想新装，村里有覆盖，但这个门牌缺端口。按家庭宽带新装判断要查哪些资源？按广西试点，网格员现在怎么登记、什么时候才计完工？请分别引用依据。',
  delivery: '广西县域回访示例里，登记候装后达到什么标准才计完工？如果100户有需求，60户可装，48户完工，全需求交付率和可装户交付率各是多少？'
};
const questionLabels = {
  [marketingQuestions.beijing]: '北京书房断线，先测哪里？',
  [marketingQuestions.henan]: '河南 8 元保号客户怎么推荐？',
  [marketingQuestions.hebei]: '河北搬家拆线，算家庭流失吗？',
  [marketingQuestions.guangxi]: '广西村里有覆盖，缺端口怎么办？',
  [marketingQuestions.delivery]: '候装何时计完工？48% 和 80% 怎么算？'
};
const greenhouseLevel = '二期记录中 TANK-02 的当前液位是多少？';
const greenhouseFormula = '二号智能温室的营养液罐 TANK-02 使用什么配方，当前液位是多少？';
const greenhouseRule = 'TANK-02 的低液位规则在什么条件下触发？补液到多少，谁确认配方？';
const warehouseWarning = '江湾仓的批次 JW-061 被列为什么预警？对新客户如何发货？';
const warehouseOrder = '按集团制度，剩余有效期 65 天应列哪个等级？江湾仓为 JW-061 登记的限发工单编号是什么？';
const warehouseReturn = 'JW-018 是哪一级预警？江湾仓为它建立的退回工单编号是什么？';
const warehouseBoundary = '按集团制度，剩余有效期恰好 30 天时应列哪个等级？';
const warehouseException = 'JW-000 的库存为零，是否纳入近效期统计？批号保留多久？';

const questionGuides = {
  o1: {
    starters: broadbandQuestions,
    next: {
      [broadbandQuestions[0]]: [resourceQuestion, broadbandQuestions[1], broadbandQuestions[3]],
      [resourceQuestion]: [broadbandQuestions[2]],
      [broadbandQuestions[2]]: [broadbandQuestions[3], broadbandQuestions[1]],
      [broadbandQuestions[3]]: [technicianQuestion]
    }
  },
  o_73441ca4374445f89d49b4f334e29406: {
    starters: [marketingQuestions.comparison, marketingQuestions.recommendations, marketingQuestions.segment],
    revisit: marketingQuestions.recommendations,
    next: {
      [marketingQuestions.comparison]: [marketingQuestions.recommendations, marketingQuestions.segment],
      [marketingQuestions.recommendations]: [marketingQuestions.beijing, marketingQuestions.henan, marketingQuestions.hebei, marketingQuestions.guangxi],
      [marketingQuestions.segment]: [marketingQuestions.boundary, marketingQuestions.henan],
      [marketingQuestions.henan]: [marketingQuestions.boundary, marketingQuestions.segment],
      [marketingQuestions.guangxi]: [marketingQuestions.delivery]
    }
  },
  o_04f29caafc07444f8e5b33a820b21da5: {
    starters: [greenhouseLevel, greenhouseRule],
    next: { [greenhouseLevel]: [greenhouseRule], [greenhouseRule]: [greenhouseFormula, greenhouseLevel] }
  },
  o_b63b6371d79b461cad178eedbd0cf502: {
    starters: [warehouseWarning, warehouseOrder, warehouseException],
    next: {
      [warehouseWarning]: [warehouseOrder, warehouseException],
      [warehouseOrder]: [warehouseException, warehouseReturn, warehouseBoundary],
      [warehouseException]: [warehouseReturn],
      [warehouseReturn]: [warehouseBoundary]
    }
  }
};

function questionGuide(owner) {
  if (questionGuides[owner]) return questionGuides[owner];
  const first = VERSIONS_BY[owner]?.find(entry => entry.v === 1);
  // Older copies have the same publication title but predate the operation field.
  if ((first?.operation === 'build-broadband' || first?.title === '按家庭宽带业务模板构建') &&
      DATASETS[owner]?.instances.some(node => node.id === owner + '_i_install')) return questionGuides.o1;
}

function questionKey(q) {
  return q.replace(/\s+/g, '').replace(/[？?。]+$/, '').toLowerCase();
}

function followUpQuestions() {
  const last = STATE.turns.at(-1);
  if (!last?.answer || STATE.busy || STATE.attach || STATE.homeMode !== 'ask' ||
      (STATE.agent && agentBase(STATE.agent) !== 'qa') || !STATE.scope || chatScopes().length !== 1) return [];
  const guide = questionGuide(STATE.scope);
  if (!guide) return [];
  const dataset = chatDataset(curChat(), STATE.scope);
  const scoped = STATE.turns.filter(t => t.answer && t.ds === dataset);
  const asked = new Set(scoped.map(t => questionKey(t.q)));
  const previous = last.ds === dataset ? Object.keys(guide.next).find(q => questionKey(q) === questionKey(last.q)) : undefined;
  const next = (guide.next[previous] || []).filter(q => !asked.has(questionKey(q)));
  if (next.length) return next;
  const starters = guide.starters.filter(q => !asked.has(questionKey(q)));
  if (starters.length) return starters;
  // Once the main comparison is complete, keep its independent provincial cases available.
  if (guide.revisit && asked.has(questionKey(guide.revisit))) {
    return guide.next[guide.revisit].filter(q => !asked.has(questionKey(q)));
  }
  return [];
}
