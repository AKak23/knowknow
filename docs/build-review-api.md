# 构建、核对和证据接口

2026-12-16 · 单用户工作台 · 第一轮

## 模块分工

| 维护范围 | 接口与实现 | 交付约束 |
| --- | --- | --- |
| 材料 | [attachment-intake.js](../web/js/attachment-intake.js)、[documents.py](../backend/documents.py) | 对话发送后临时解析，用户确认去向才调用持久上传。库内管理与专门的上传构建表单仍直接接收入库指令 |
| 抽取和图谱 | [model_changes.extract](../backend/model_changes.py)、[ontology.compile_material](../backend/ontology.py) | 前者返回事实和来源类型，后者将选中事实投影到图。两者均不发布。扩展概念层可传入 `extend_schema(graph)` |
| 整图构建 | [native_worker](../backend/native_worker.py)、[ontology_service](../backend/ontology_service.py)、[demo_support](../backend/demo_support.py) | 统一调用 `stage_graph` 保存候选快照。新适配器提供唯一任务键、元数据、图、标题、差异、来源和发起位置。核对时不重新请求模型 |
| 人工核对 | [ReviewProvider](../backend/human_review.py)、[BuildReviews](../backend/build_reviews.py) | 按本体列出、查看、决定。通用接口返回 ReviewItem，HTTP 适配层另返回试用或发布结果。新业务可实现同一协议并自行维护存储 |
| 存储 | [review_store](../backend/review_store.py)、[store](../backend/store.py) | 新增 build_reviews、review_events。沿用 versions、chat_edits、requests 和后台任务表。调用方持有 SQLite 事务，核对、写版本、转移暂缓项、记录请求一起提交 |
| 问答 | [chat_updates](../backend/chat_updates.py)、[evidence](../backend/evidence.py)、[retrieval](../backend/retrieval.py)、[vector_index](../backend/vector_index.py) | 先解析正式版本或指定会话的试用，再应用证据清单。词项、图路径、属性补证和向量排名使用同一范围。更换编码器时保留片段标识与向量空间校验 |

## HTTP 约定

以下均使用 JSON POST，服务监听本机回环地址。示例中的标识取自相应响应。

| 接口 | 输入与行为 |
| --- | --- |
| `/api/inspect-attachment` | name、content（Base64）。返回临时切片，不写文件库或索引。浏览器仅暂存临时附件和摘录，聊天记录保留问题和文件名 |
| `/api/material` | preview 必须为 true，docs 为已入库文件标识列表。新建传 name、template，增量传 owner、version，可指定 mode 为 local。原会话传 chat、turn、previous（已有试用标识）及本次 requestId。返回 proposal、revision、facts、projects 和 status |
| `/api/model-build`、`/api/service-build` | 新建用 name、docs、requestId，可传 chat、turn。服务构建另传 mode 为 FAST 或 DEEP。两者分别由 model-status、service-status 用 token 查询。成功生成新候选时返回 PENDING_REVIEW 及 proposal。演示原件完全匹配时可复用已核验版本，reused 为 true，不创建版本 |
| `/api/reviews` | 默认列出待核对与暂缓，支持 owner、status、cursor、limit。items 中的 id 即 proposal，cursor 为 null 时已到底 |
| `/api/review` | 传 proposal，取 revision、base、current、来源、项目和候选内容。首次发布 base 为 0。整图返回 lines，材料提案返回 facts |
| `/api/trial` | proposal、revision、selected、question。只检索候选快照，不创建会话试用或版本 |
| `/api/review-decision` | proposal、revision、requestId、action。publish 确认发布，local 仅在发起增量的 chat 试用，discard 放弃，defer 暂缓，recheck 按当前版本及项目重新核对。recheck 后须按新 revision 再明确确认 |
| `/api/chat-update` | 提交试用时传 chat、owner、version、previous、requestId，mode 为 publish-draft。结束试用用 discard。禁止直接提交材料 |
| `/api/query` | scopes 为正式本体标识，chat 定位当前会话，drafts 可校验预期试用标识。结果含 versions、private、results。历史结果按当时的 doc、chunk、excerpt 回查 |

有候选事实时明确传 selected，即从零开始的事实序号数组。整图无需选择。部分发布并保留其余项时另传 deferRest 为 true。取消勾选本身只表示排除。示例请求体如下。

```json
{"proposal":"review_example","revision":1,"requestId":"decision_001","action":"publish","selected":[0,2],"deferRest":true}
```

同一提交重连重放原请求。换内容或换操作要使用新 requestId。响应 409 时刷新记录，核对新版本、材料和影响范围。旧版客户端直接写入 material 的请求会被拒绝。旧版会话材料提案需要重新生成，缺少目标绑定的旧 FAST/DEEP 结果需重新构建。

## 隔离和限制

- 构建任务与核对记录分别存储。待核对、暂缓、会话试用、已发布、已放弃、无变更分别对应 PENDING、DEFERRED、TRIAL、PUBLISHED、DISCARDED、NO_CHANGE。核对记录用 revision 控制并发，正式本体用 base 检查覆盖。删除发起会话保留待核对和暂缓记录。
- 整体通过会开放关联材料的原文。部分通过只新增选中事实的独立切片。混合切片、涉及未通过独立实例的关系及不能排除相邻内容的片段会拦截。证据清单随图保存，回退使用目标版本的清单。老版本没有清单的沿用旧文件范围，不追溯推断历史核对意图。
- 项目检索默认与 Wiki 按已发布证据过滤。文件库检索调试显式使用 inspectLibrary，允许检查未发布材料。单用户管理界面可以读取原件、会话和草稿，未实现多用户权限隔离。
- 暂缓后重新核对只重新绑定当前版本和影响范围。按业务问题归组、地区授权与有效期的自动判定、语义等价去重及重切后证据迁移仍待实现。只在能够确认适用范围时发布地方规则。
