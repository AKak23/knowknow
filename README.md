# KnowKnow 本地知识工程工作台

从「知识工程工作台1205.html」拆出的可运行项目。保留知识问答、双层图谱、本体管理、文件库、项目与 Agent 管理。浏览器通过同源 HTTP 接口读写本地 SQLite 数据库。

## 场景演示

直接启动项目即可演示三套场景。模型不可用时，同页自动使用匹配的已核验回答或本地证据。上传件、演示问题和来源索引见[演示交接](examples/演示交接.md)。

## 启动

在 macOS 双击同目录的 **启动工作台.command**，或在这个目录运行以下命令。

```sh
python3 run.py --open
```

默认地址为 [本地工作台](http://127.0.0.1:8765/)。关闭浏览器后仍可重新访问，在启动终端按 Ctrl+C 可停止服务。端口已占用时可运行 `python3 run.py --port 8766 --open`。

默认路径需要 Python 3.9 或更高版本。前端资源已随项目附带，无需 npm 构建、模型账号或 Docker。解析 PDF 还需要 Poppler 的 `pdftotext` 在 PATH 中，本机已验证。扫描 PDF 请先做 OCR。服务只监听本机回环地址，面向单机单用户。

## 上传文档，使用已有模型引擎自动构建

1. 打开 `config/model.local.json`，填写 `base_url`、`model` 和 `api_key`。填写提供商给出的 Chat Completions 网关根地址，例如 `https://你的网关/v1`，程序会追加 `/chat/completions`。模型名称使用该网关的部署名。本机免鉴权服务可留空密钥。保存后回到首页点击 **上传文档，自动构建** 即可读取新配置。
2. 选择一份或多份文档，点 **开始自动构建**。工作台保存原件并按页/段切分，将带原有 chunk ID 的材料送入 `knowknow-local-dev/ontology_ai/app/unstructured/backend` 的 `NativeBuilder`。该引擎向配置的模型提取和归并概念、属性、实例及关系。完成后自动发布一个本体版本。构建期间可切换对话或刷新。
3. 点 **查看本体** 查看概念和实例图，或点 **用它提问**。系统依据选定版本检索图谱与来源片段，并请模型给出带逐字引文的回答。服务端检查引用 ID 和引文是否能在该片段找到。点引用编号，再点 **在文件库中打开**，可核对解析正文；上传原件也可下载。引文匹配只确认出处，业务结论仍可对照上下文判断。
4. 模型请求或材料抽取失败时，对话显示失败状态。问答生成失败时会显示提示，并保留可以核对的检索结果。一个纯规范文档可以只产生概念和类型关系，实例数量取决于材料中是否存在具体对象。

本机已经验证可用的引擎解释器为 `~/miniconda3/bin/python3`，`python` 和 `engine_dir` 通常可留空。换机器需准备 Python 3.12+、KnowKnow 非结构化构建源码和其依赖，可在对应解释器中执行 `python -m pip install /path/to/ontology_ai/app/unstructured/backend`，并将 `python` 填为该解释器的绝对路径，`engine_dir` 填为含 `src/` 和 `prompts/` 的 backend 目录。本机工作台直接调用已有引擎，无需单独启动 ontology_ai HTTP 服务。新检出项目时先复制 `config/model.example.json` 为 `config/model.local.json`。私有配置不纳入 Git，浏览器只接收是否已配置的标志；填写密钥和地址后，所选材料会发送到该网关。

模型自动构建统一使用原项目 NativeBuilder 的通用配置。工作台按引擎返回的对象、实例和关系 ID 映射两层图谱，保留关系方向及属性值对应的原文片段。同名对象可以分别存在。概念划分与业务关系的准确性取决于原文和引擎抽取结果。

已核验演示版本可用于同页回放。材料内容匹配只用于确认回放资格。模型构建在所有领域使用相同的执行时限；相同演示材料运行超过 150 秒时，页面可先展示已核验版本，当前构建继续运行。

## 使用本地规则构建

1. 在「文件库」上传 UTF-8 文本，例如保存下面两行到一个 TXT 文件。文件详情可以核对切分结果和下载原件。
2. 到「本体管理」点「在对话中新建本体」，输入 `新建「星河验收本体」`，在收集表中核对名称，勾选刚上传的材料。
3. 构建引擎选「本地规则」，点「抽取并核对」，检查候选关系。可以取消某条关系或先点「试问草案」。确认构建后点「用它提问」。
4. 输入「星河验收依赖什么？」。点路径编号会定位到画布，点引用编号可以查看该页原文，继续跳到文件详情。
5. 在同一对话输入 `把「蓝杉平台」改名为「蓝杉验收平台」`。确认提案后，在「本体管理 → 版本」回退可以生成新的历史版本。

```text
星河验收依赖蓝杉平台。
蓝杉平台调用授时服务。
```

工作台初始包含家庭宽带和政企专线的可用图谱，以及 1205 元数据中确有正文的文档片段。示例 PDF、Word 名称指向原型提供的摘录，页码沿用元数据。自己上传的文件会保存完整字节。导入时只为实际可恢复的图谱建立初始版本，后续每次发布都保存完整快照。

## 日常操作

| 入口 | 可执行操作 |
| --- | --- |
| 知识问答 | 在选定本体中查原文、实例属性、概念定义、依赖、前置规则和下游路径，在对话框中用 @ 追加参考本体。回答带版本和出处。 |
| 本体管理 | 浏览概念、关系、实例、来源和版本。在概念或关系页编辑草稿，提交新版本。从版本页回退会恢复图谱及来源关联。 |
| 文件库 | 上传、解析、按文件名检索、项目筛选、归属管理、关联或移除本体、下载上传原件。移除来源会清除仅由该来源支撑的关系。 |
| 构建与更新 | 从材料新建，向已有本体追加来源，在对话中提议改名、设置属性、移除关系或合并同类型实例。提案确认前不会发布。 |
| 项目与 Agent | 新建项目、移动对话、维护文件归属，创建基于内置能力的 Agent，启停并查看最近运行。对话和配置可在刷新后恢复。 |

本地抽取识别明确的关系句、逗号或制表符分隔的三元组、箭头流程及条件句。支持 TXT、Markdown、CSV、TSV、JSON、DOCX、XLSX、PPTX 和带文本层的 PDF，单文件上限 16 MiB。没有识别出关系的正文仍能按原文检索。默认问答使用图谱遍历和词项匹配，适合可追溯的事实查询。自定义 Agent 的基础能力和只读权限决定它可以执行的操作。

## 可选的旧版 FAST/DEEP HTTP 接口

若已在本机部署 knowknow-local-dev 中的 ontology_ai，可在启动工作台前设置服务地址和该服务要求的租户、用户标识。地址只接受本机 HTTP 根地址。

```sh
KNOWKNOW_ONTOLOGY_URL=http://127.0.0.1:8000 KNOWKNOW_TENANT_ID=local KNOWKNOW_USER_ID=workbench python3 run.py --open
```

此时新建表单会增加「构建引擎」。选 FAST 或 DEEP 后，工作台将选中的材料正文整理为 TXT，通过上游的 `parsePdf/stream` 创建任务并读取实际进度。可以关闭页面后重新打开。返回的业务对象、属性和对象关系进入概念层，原文关系与片段进入实例层，确认后统一发布。服务内的物理库表映射、标签等完整原始返回值保存在 `service_jobs.result`。服务自身的模型、元数据和租户配置由该服务管理。切换启动配置前先停止已有工作台进程。

## 目录与数据

| 位置 | 维护内容 |
| --- | --- |
| `run.py` | 启动参数、HTTP 路由、回环监听、静态资源分发 |
| `backend/store.py` | 建库、初始数据、事务、记录修订号和版本快照 |
| `backend/documents.py`、`backend/knowknow_engine/` | 文件解析及从 knowknow-knowledge-engineering 移植的切分、带权 RRF、按文档去重 |
| `backend/ontology.py`、`backend/instance_edits.py` | 依据 v3 材料规则和实际摘录生成候选关系、合并、编辑与回退 |
| `backend/native_build.py`、`backend/native_worker.py`、`backend/native_projection.py` | 模型任务调度、复用 NativeBuilder、向工作台投射概念/实例图和来源片段 |
| `backend/model_qa.py` | 基于所选图谱和召回原文的模型问答与引文校验 |
| `backend/ontology_service.py` | 既有 ontology_ai 任务协议与本地概念层的转换 |
| `backend/retrieval.py`、`backend/graph_query.py` | 限定本体范围的图谱与原文检索、路径和引用 |
| `web/` | 1205 页面结构、样式和本地图形库。画布在 `js/graph.js`，文件库在 `js/library.js`，编辑表单在 `js/schema.js`，接口和流程在 `js/service.js` 与 `js/workflows.js`。 |
| `seed/catalog.json` | 首次建库使用的元数据 |
| `data/workbench.sqlite3` | 运行时数据，含上传原件、项目、Agent、对话与所有已保存版本 |
| `tests/` | 后端回归与真实浏览器端到端测试 |

备份或迁移时，停止服务后复制整个 `data/`。可通过 `--data-dir 路径` 指定独立数据库目录。调整初始样例只影响新建库；已有数据的结构变更应在建库逻辑中做迁移。规则构建可独立运行。模型自动构建会读取配置指定的 NativeBuilder 源码。

## 验证

在项目根目录执行后端测试。

```sh
python3 -m unittest discover -s tests -v
```

浏览器测试使用本机 Chrome、Node.js 和 Playwright，自动创建临时数据库与随机端口。本工作区已有 Playwright，可以直接执行以下命令。

```sh
NODE_PATH=../knowknow-local-dev/knowknow-webui/node_modules node tests/browser.cjs
```

浏览器用例覆盖从上传下载、试问、确认构建到引用跳转、发布版本、回退和刷新恢复。也验证实例改名、项目归属和自定义 Agent 的持久化。后端测试还覆盖方向性检索、多本体范围、文件格式、版本冲突及上游任务协议。上游协议测试使用固定返回值，实际 FAST/DEEP 生成需要另外运行已配置的 ontology_ai 服务。

自动构建的浏览器回归使用真实 NativeBuilder 和本机测试网关，覆盖模型接口、图谱生成、自动发布、问答与点击原文。测试使用临时配置和数据库。

```sh
NODE_PATH=../knowknow-local-dev/knowknow-webui/node_modules node tests/model_flow.cjs
```

## 文件、项目 Wiki 与混合检索

上传文件时，工作台按页分块，调用 KnowKnow 知识工程的 ONNX 编码器，将片段 ID 和归一化向量一同写入本机 SQLite。文件详情支持阅读全文、下载原件、检查索引覆盖数和重建索引。缺少模型时仍可保存文件，文件详情会显示错误。历史文件可点「建立索引」。进入「文件库 → 项目视图 → 进入项目库」，可在「Wiki」阅读带出处的文件与概念条目、编写项目笔记，在「向量索引」用同义问法检索本项目的原文片段。

问答仅检索所选本体的来源文件。向量按余弦相似度精确排序，与词项、图谱两路通过原项目的加权 RRF 融合。已定位的直接关系路径优先展示。展开回答的「推理过程」可查看命中片段的通道、向量排名和余弦值。引用沿用入库时的片段 ID。SQLite 适用于本地文档规模，当前查询会扫描范围内的向量，无需启动 ClickHouse。

向量配置位于 `config/vector.json`。可在未跟踪的 `config/vector.local.json` 写入本机覆盖项，或用 `KNOWKNOW_VECTOR_CONFIG` 指定覆盖配置。对话模型配置独立。变更模型、维度或权重版本后，旧空间的向量不会参与新空间查询，请在文件页重建。更新同名模型权重时同步更改 `revision`。

- **本地编码**。本机已配置中文 BGE 512 维模型。新机器在本项目运行 `python3 scripts/setup_vector_model.py` 准备经 SHA-256 校验的权重。在供编码器使用的 Python 环境安装 `onnxruntime numpy transformers==4.52.4`，把解释器的绝对路径写入向量配置的 `python`。保留相邻原项目 `knowknow-local-dev/knowknow-knowledge-engineering/embed` 目录。
- **原项目向量服务或兼容网关**。设置 `provider` 为 `http`，填写服务的 `base_url`（不含末尾的 `/embeddings`）、`model`、`revision`、`dimension` 及所需的 `api_key`。文件正文和查询文本会发送到该向量服务。
- **检索参数**。`batch_size` 控制编码批量，`top_k` 和 `min_cosine` 控制向量候选。`weights` 中的 `dense`、`text`、`graph` 分别调节三路排序的贡献。
