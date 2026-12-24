# loopautogo 0.2.0：研发流程模板、自定义模板与人工门禁规格

> 范围：只做规格与落地建议，不改生产代码。依据为 0.1.0 的 planner / engine / settings / tool / bridge / client 与 DESIGN；以源码行为为准。目标是用现有 agent、human_gate、artifact contract、provider=auto 即可实现，不引入 SaaS、多用户账户或后台常驻服务。

## 1. 模板集合（建议首发 9 个）

| id | 中文名 / English | 适用场景 | 关键价值 |
|---|---|---|---|
| `standard` | 标准交付 / Standard delivery | 需要设计、实现、独立验证与验收的常规改动 | 保留现有黄金路径与自动启动语义 |
| `quick` | 快速执行 / Quick run | 边界清楚、低风险的小改动 | 最低人工与调用成本 |
| `bugfix` | 缺陷修复 / Bug fix | 有明确故障现象、需要证据驱动定位的缺陷 | 先复现定位并审批方案，再修复；回归与风险分视角 |
| `feature-spec` | 规格驱动特性 / Spec-driven feature | 需求边界或方案取舍需先对齐的中大型特性 | 规格→方案→人工方案审批→测试先行实现 |
| `review-only` | 只读多视角评审 / Read-only review | PR/分支质量评估、发布前审查，不应改动代码 | 三路并行只读评审，人工决定处置 |
| `test-hardening` | 测试加固 / Test hardening | 覆盖缺口明显、需要补回归保护的模块 | 先评估缺口并确认范围，再补测试；独立验证有效性 |
| `refactor` | 安全重构 / Safe refactor | 保持外部行为的结构、可维护性、可测试性改造 | 基线与不变量先审批，分步实施，防行为回归 |
| `release-ready` | 发布就绪检查 / Release readiness | 合并或发布前最后检查，只读审计不执行发布 | 审计/验证/安全并行，产出说明与 Go 条件，高危人工审批 |
| `security-audit` | 安全风险审计 / Security audit | 接手代码、上线前或定期安全体检 | 威胁面/代码/依赖并行只读，风险分级与修复路线，人工确认处置 |

- `docs-maintenance`（文档一致性审计→更新→准确性∥可读性评审→汇总→验收）有独立价值，但作为第 10 个会超范围；建议放入 P1 或文档中的自定义模板示例。若必须保留第 10 个，先明确产品接受而非无意扩充目录。
- 统一约定：所有节点均为 `agent` 或 `human_gate`，无 `script`；Agent 节点 `provider: "auto"`，实例化时再按调用方 provider/settings 解析。所有契约写在 `artifactDir`，相对路径；全局 `id="report"`、`mediaType="text/markdown"`、`required:false`，每节点一份报告。Agent 最终回复仍需给结论与证据，不能只写文件不说话。默认 policy 继承 settings，不按模板强制调高并发。
- “只读”指不修改 workspace 中的源代码、测试、配置或被跟踪文件；允许把本节点报告写入自己的 `artifactDir`。并行分支禁止格式化、自动修复、安装依赖、写锁文件、提交等有副作用的命令；构建/测试产生的普通缓存不应作为交付物。实现/补测试/文档修订等写 workspace 的节点串行，且每模板只有一个写者角色在任一时刻运行。
- 所有 gate 的 `rejectTo` 均为该 gate 的**非人工祖先**，`requireComment` 语义见第 3 节：`true` 表示通过也必须写意见，退回始终必填。节点依赖 `A[x,y]` 表示 dependsOn。下表额外把规格/诊断等文档节点直接接入需要对照它的下游：因为 `_dependencyOutputs` 当前只看**直接依赖**，只连 gate 会只拿到“审核通过”而拿不到方案正文。

### 1.1 `standard` — 标准交付 / Standard delivery
- 场景：常规功能或修复；保留现有 5 阶段结构、节点 id、依赖与契约路径，避免破坏既有测试与用户自动启动体验。
- DAG：`architect[] → builder[architect] → tester[builder] ∥ reviewer[builder] → reporter[tester,reviewer] → approval[reporter]`。
- 契约：architect《方案设计》`01-design.md`；builder《实现报告》`02-implementation.md`；tester《测试验证报告》`03-test-report.md`；reviewer《独立评审报告》`04-review-report.md`；reporter《交付说明》`05-delivery.md`。
- 要点：architect 把目标/约束落成范围与非目标、接口/数据、实施步骤、验证与风险；builder 按方案最小完整实现并补测试、运行验证，记录改动文件与真实命令/结果；tester 独立运行相关测试、检查边界/回归，只读并输出证据、未覆盖项与结论（把原“补充关键边界/回归验证”收紧为只读，新增测试由 builder 完成）；reviewer 独立看正确性、回归、安全边界、可维护性、需求符合度，给位置/影响/级别；reporter 汇总目标完成情况、改动、验证证据、评审处理状态、产物与限制。
- 门禁 `approval`：验收通过/退回。**无实现前方案 gate**，保持自动启动后直接到验收。checklist＝`[交付说明覆盖目标与改动, 实际验证证据与结论一致, 阻塞问题已处理或明确记录, 最终产物可预览或下载]`；`requireComment:false`；`rejectTo:"builder"`。

### 1.2 `quick` — 快速执行 / Quick run
- 场景：低风险小改动；保持现有节点与契约，不为了模板丰富度增加审批。
- DAG：`builder[] → reporter[builder] → approval[reporter]`。
- 契约：builder《实现报告》`implementation.md`；reporter《交付说明》`delivery.md`。
- 要点：builder 直接实现并自行运行相称的验证，记录假设、改动、真实结果；reporter 只做面向验收人的事实汇总，不新增未经证实的结论。
- 门禁 `approval`：验收。checklist＝`[改动与目标一致且范围最小, 实际验证结果与声明一致, 限制与未验证项已记录, 交付产物可查看]`；`requireComment:false`；`rejectTo:"builder"`。

### 1.3 `bugfix` — 缺陷修复 / Bug fix
- 场景：可观察的 bug、回归、异常行为。**实现前方案审批＝`fix_approval`**；不适用于还没复现就凭猜测改代码。
- DAG：`triage[] → fix_approval[triage] → builder[triage,fix_approval] → tester[triage,builder] ∥ reviewer[triage,fix_approval,builder] → reporter[triage,tester,reviewer] → approval[reporter]`。
- 契约：triage《复现与根因报告》`01-triage.md`；builder《修复报告》`02-fix.md`；tester《回归验证报告》`03-regression.md`；reviewer《修复评审》`04-fix-review.md`；reporter《修复交付说明》`05-delivery.md`。
- 要点：triage 用最小成本复现并记录环境/步骤/真实与期望行为，区分根因与诱因，定位到文件/函数/条件，给最小修复范围与回归场景；只读、不改实现，无法复现要如实写假设。builder 按批准根因做最小修复并添加/更新稳定复现缺陷的回归测试，跑相关套件，记录修改与真实输出；偏离已批准范围须说明。tester 独立重跑原复现、新增回归与相邻套件，检查边界，不改文件。reviewer 检查根因与修复是否对应、无关改动、新回归风险、测试是否能捕获原缺陷、是否有安全/性能副作用。reporter 汇总根因、修复、证据、残余风险与限制。
- 门禁 `fix_approval`：确认复现证据、根因、修复边界和回归计划后才允许写代码；退回 triage。checklist＝`[故障现象有复现证据, 根因定位到具体代码或条件, 修复范围最小且不混入重构, 已定义回归测试场景]`；`requireComment:true`；`rejectTo:"triage"`。
- 门禁 `approval`：确认缺陷修复与回归保护、无新增阻塞风险；退回 builder（保留已批准方案，评论作为返工反馈）。checklist＝`[根因与修复对应, 回归验证有可复核证据, 评审阻塞项已处理或记录, 交付说明与实际改动一致]`；`requireComment:false`；`rejectTo:"builder"`。

### 1.4 `feature-spec` — 规格驱动特性 / Spec-driven feature
- 场景：中大型需求，范围和方案应先让负责人拍板。**实现前方案审批＝`plan_approval`**，是展示两层门禁的主模板。
- DAG：`specifier[] → architect[specifier] → plan_approval[architect] → builder[specifier,architect,plan_approval] → tester[specifier,builder] ∥ reviewer[specifier,architect,plan_approval,builder] → reporter[specifier,tester,reviewer,plan_approval] → acceptance[reporter]`。
- 契约：specifier《规格说明》`01-spec.md`；architect《技术方案》`02-plan.md`；builder《实现报告》`03-implementation.md`；tester《验收测试报告》`04-acceptance.md`；reviewer《规格与代码评审》`05-review.md`；reporter《特性交付说明》`06-delivery.md`。
- 要点：specifier 将目标、用户场景、范围内/外、验收标准、约束和关键假设写成可验证规格，对歧义给推荐解释，不无限追问；architect 基于规格设计模块/接口/数据流、错误边界、兼容性、测试策略、迁移/回滚、关键权衡与未验证假设；builder 按已批准方案测试先行、最小完整实现，偏离方案须说明原因；tester 把每条验收标准映射到实际检查与通过/失败/未验证证据；reviewer 对照规格与批准方案查遗漏、偏离、回归、安全、可维护性，列阻塞项；reporter 按验收标准汇总实现、测试、评审、偏离、风险和后续事项。
- 门禁 `plan_approval`：确认规格、验收标准和技术方案后才允许实现；通过必须写同意理由；退回默认 architect，若规格本身有问题可在候选列表改选 specifier。checklist＝`[目标、非目标与验收标准明确, 接口/数据/错误与兼容性已覆盖, 测试策略、风险与假设清晰, 方案符合项目约束]`；`requireComment:true`；`rejectTo:"architect"`。
- 门禁 `acceptance`：逐项核对验收标准与批准范围。checklist＝`[验收标准逐项有证据, 实现未偏离批准范围或已说明, 测试与评审阻塞项已处理, 风险与限制已记录]`；`requireComment:false`；`rejectTo:"builder"`。

### 1.5 `review-only` — 只读多视角评审 / Read-only review
- 场景：PR/分支质量评估、合并前审查，只产出发现，不允许自动修代码。三个评审节点是并列根节点；默认并发上限小于 3 时依次运行，仍互不写 workspace。
- DAG：`{code_review[] ∥ test_review[] ∥ security_review[]} → lead_reviewer[code_review,test_review,security_review] → triage_decision[lead_reviewer]`。
- 契约：code_review《正确性评审》`01-code-review.md`；test_review《测试充分性评审》`02-test-review.md`；security_review《安全与依赖评审》`03-security-review.md`；lead_reviewer《评审汇总》`04-review-summary.md`。
- 要点：code_review 查需求符合度、逻辑、回归、错误处理、可维护性，给文件/位置/触发条件/影响/级别/建议；test_review 评估测试对变更、边界、失败路径的覆盖，可运行只读测试命令，列缺口与可复现失败；security_review 查输入/路径/注入/鉴权/敏感信息/依赖与配置，禁止利用漏洞或读取真实凭据，标注误报可能。三者无发现也要写检查范围和剩余风险，均不得修改文件。lead_reviewer 只合并已有证据，去重、校准级别、区分阻塞/重要/可选，给处置建议，不捏造新发现。
- 门禁 `triage_decision`（评审结论处置，**不是代码质量自动通过**）：确认风险分级和处置决定（接受评审结论/安排修复/退回补充核查）；通过只表示本次评审处置完成，不表示代码可合并。退回时在候选列表选择要重新核查的视角；默认选 `code_review`，需要补安全审查就选 `security_review`，仅重写汇总结论才选 `lead_reviewer`。checklist＝`[评审范围与证据链明确, 阻塞项已分级并给出位置, 测试缺口与安全风险已覆盖, 全程未修改工作区文件, 处置决定与理由记入意见]`；`requireComment:true`；`rejectTo:"code_review"`。

### 1.6 `test-hardening` — 测试加固 / Test hardening
- 场景：逻辑稳定但缺回归、边界或失败路径测试。写测试也属于实现行为，先确认补测范围；**`test_plan` 是测试编写前的范围审批，不是生产代码方案审批**。不把补测试变成无边界重构。
- DAG：`coverage_audit[] → test_plan[coverage_audit] → test_author[coverage_audit,test_plan] → test_verifier[coverage_audit,test_author] ∥ reviewer[coverage_audit,test_plan,test_author] → reporter[test_plan,test_verifier,reviewer] → approval[reporter]`。
- 契约：coverage_audit《覆盖缺口分析》`01-gap-analysis.md`；test_author《测试变更报告》`02-new-tests.md`；test_verifier《测试有效性报告》`03-validation.md`；reviewer《测试代码评审》`04-test-review.md`；reporter《测试加固交付说明》`05-delivery.md`。
- 要点：coverage_audit 只读查看现有测试与风险，列高风险未覆盖行为、边界、负向场景和优先级，不追求覆盖率数字；test_author 仅对确认的缺口新增/改进自动化测试，保持隔离、确定性、可读、失败信息可诊断，默认不改生产代码，确因可测性需要最小改动必须说明；test_verifier 独立运行新增及相邻测试，检查断言是否真能在行为回归时失败（如做定向故障注入必须恢复现场且不留改动），只读；reviewer 检查是否过拟合实现、关键边界、共享状态/时序泄漏、脆弱断言与耦合；reporter 汇总新增测试、覆盖变化、真实运行证据、质量问题与残余缺口。
- 门禁 `test_plan`：确认补测点、范围和不做项；退回 coverage_audit。checklist＝`[高风险缺口已按影响排序, 补测点具体且可验证, 范围与不做项明确, 不依赖脆弱或不确定测试]`；`requireComment:true`；`rejectTo:"coverage_audit"`。
- 门禁 `approval`：确认测试有效、风格可维护、剩余缺口已记录；退回 test_author。checklist＝`[新增测试对应已确认缺口, 实际运行结果与声明一致, 测试隔离/确定性/可读性通过评审, 残余缺口与风险已记录]`；`requireComment:false`；`rejectTo:"test_author"`。

### 1.7 `refactor` — 安全重构 / Safe refactor
- 场景：保持可观察行为不变的内部结构/可测试性改造，也可用于有明确兼容契约的小型迁移；破坏性迁移另用 `feature-spec`。**实现前方案审批＝`plan_gate`**。
- DAG：`baseline[] → plan_gate[baseline] → refactorer[baseline,plan_gate] → tester[baseline,refactorer] ∥ reviewer[baseline,plan_gate,refactorer] → reporter[baseline,tester,reviewer] → approval[reporter]`。
- 契约：baseline《重构方案》`01-refactor-plan.md`；refactorer《重构报告》`02-refactor.md`；tester《回归验证报告》`03-regression.md`；reviewer《重构评审》`04-review.md`；reporter《重构交付说明》`05-delivery.md`。
- 要点：baseline 记录当前外部行为/关键调用路径/测试基线、必须保持的不变量与兼容契约，设计每步可验证的小步重构、测试安全网和回滚策略，不改代码；refactorer 按批准步骤做行为保持的修改，不混入功能变更，记录每步验证与偏离；tester 对照基线跑回归与关键行为，证明不变量保持，只读；reviewer 检查是否真的保持行为、目标结构是否达成且无过度设计、安全边界和测试充分性、是否夹带改动；reporter 汇总行为保持证据、结构收益、风险与后续事项。
- 门禁 `plan_gate`：确认行为不变量、分步策略和回归/回滚方案后再动代码；通过写同意依据，退回 baseline。checklist＝`[外部行为与不变量明确, 步骤小且每步可验证, 回归与回滚方案充分, 不混入无关功能变化]`；`requireComment:true`；`rejectTo:"baseline"`。
- 门禁 `approval`：确认结构改善且无回归；checklist＝`[行为保持有可复核测试证据, 目标结构达成且未过度设计, 评审阻塞项已处理或记录, 残余风险与修改范围已记录]`；`requireComment:false`；`rejectTo:"refactorer"`。

### 1.8 `release-ready` — 发布就绪检查 / Release readiness
- 场景：合并或发布前最后检查。全程只读，**不创建 tag、不推送、不部署、不修改版本号**；“发布审批”只确认就绪状态与审批依据。
- DAG：`{change_audit[] ∥ verifier[] ∥ security_check[]} → release_notes[change_audit,verifier,security_check] → release_approval[release_notes]`。
- 契约：change_audit《变更审计》`01-change-audit.md`；verifier《构建测试验证》`02-verification.md`；security_check《安全配置检查》`03-security.md`；release_notes《发布说明与检查单》`04-release-notes.md`。
- 要点：change_audit 只读查版本/提交范围、功能与破坏性变更、版本号、迁移要求、未提交风险；verifier 只读运行构建/测试/关键 smoke，记录准确命令、退出状态、失败与未运行原因，不跳过失败；security_check 只读查依赖风险、敏感信息、危险配置、发布包内容、权限，不打印真实密钥；release_notes 汇总变更、升级/迁移、验证证据、已知问题、回滚/监测建议和逐项 Go/Conditional/No-Go 检查单，明确不能替人批准发布。
- 门禁 `release_approval`：高危人工确认；通过仅代表允许按该结论继续下游发布决策，本流程没有发布动作。checklist＝`[构建与测试结论明确且可复核, 无未解决的高危发布阻断项, 迁移/回滚与已知限制已记录, 发布建议与证据一致, 通过仅代表就绪确认且不执行发布]`；`requireComment:true`；`rejectTo:"release_notes"`。若需重跑验证，人工从候选祖先选择 verifier/security_check/change_audit，它们会重置依赖它的说明节点和 gate。

### 1.9 `security-audit` — 安全风险审计 / Security audit
- 场景：上线前、接手代码或定期体检；只读审计，不执行攻击、不安装依赖、不修改代码。批准只表示风险处置决策已登记，不代表漏洞已修复。
- DAG：`{threat_model[] ∥ code_audit[] ∥ dependency_audit[]} → risk_synthesis[threat_model,code_audit,dependency_audit] → security_acceptance[risk_synthesis]`。
- 契约：threat_model《威胁面与信任边界》`01-threat-model.md`；code_audit《代码安全审计》`02-code-audit.md`；dependency_audit《依赖配置审计》`03-dependency-audit.md`；risk_synthesis《风险分级与处置建议》`04-security-report.md`。
- 要点：threat_model 只读梳理入口、数据流、信任边界、资产、权限与攻击前提；code_audit 只读检查注入、越权、路径/命令/反序列化、密钥与敏感数据泄露等，给文件/位置/触发条件/证据/严重级别与误报可能；dependency_audit 只读看锁文件、清单、已知风险、过期依赖和危险配置，不联网安装或升级；risk_synthesis 去重合并三路，按 Critical/High/Medium/Low 与利用前提分级，分开“确认/待验证/误报”，给修复优先级、缓解建议与复测点，不改代码。
- 门禁 `security_acceptance`（安全风险处置审批）：确认高危项证据、分级、修复/缓解路线以及是否阻断合并或发布；通过必须登记接受/阻断依据。checklist＝`[每项高危发现具备证据与影响, 误报与待确认项已标注, 修复与缓解优先级合理, 是否阻断发布或合入已明确, 风险接受决定及理由已记录]`；`requireComment:true`；`rejectTo:"risk_synthesis"`。需补查某视角时从候选祖先选择 threat_model/code_audit/dependency_audit。

### 1.10 前置方案审批总表与规则
| 模板 | 实现前/写前方案 gate | 最终处置 gate | 其他 gate |
|---|---|---|---|
| standard / quick | 无（保持旧行为） | approval | — |
| bugfix | fix_approval（triage 后、builder 前） | approval | — |
| feature-spec | plan_approval（architect 后、builder 前） | acceptance | — |
| refactor | plan_gate（baseline 后、refactorer 前） | approval | — |
| test-hardening | test_plan（coverage_audit 后、test_author 前，补测范围审批） | approval | — |
| review-only | — | triage_decision（评审结论处置） | — |
| release-ready / security-audit | — | release_approval / security_acceptance | — |

- `includeApproval:false` 的新语义必须写清：移除该模板的**全部** human_gate，并把每个依赖 gate 的节点直接改连到该 gate 的非 gate 祖先（传递展开、去重、保序）；不是只删最后一个验收 gate。对上述跨文档依赖，去掉 gate 后实现者仍依赖规格/诊断节点。standard/quick 结果与旧版一致。UI 复选框文案改为“包含人工审批节点（关闭则全自动运行）”，避免误解。
- 不新增 gate 的“通过/阻断”不同状态：现有 approve 即 succeeded，reject 才返工。review-only/security-audit 的通过按上方含义解释，不能用 approve 表达“通过但必须修复”。

## 2. 自定义模板模型与生命周期

### 2.1 持久化结构（schemaVersion 1）
```json
{
  "schemaVersion": 1,
  "id": "pr-readonly-cn",
  "title": "中文只读 PR 评审",
  "description": "适用于合并前检查，不修改工作区。",
  "category": "review",
  "baseTemplate": "review-only",
  "revision": 1, "createdAt": "ISO", "updatedAt": "ISO",
  "workflow": {
    "goal": "请对当前工作区完成只读评审：{{goal}}",
    "nodes": [{ "id": "reviewer", "title": "只读评审", "type": "agent", "role": "reviewer", "provider": "auto", "instructions": "……当前任务：{{goal}}\n原始需求：{{conversation}}……", "dependsOn": [], "artifacts": [{ "id": "report", "name": "评审报告", "path": "01-review.md", "mediaType": "text/markdown", "required": false }]}],
    "edges": [], "policy": { "maxParallel": 2 }
  }
}
```
- `schemaVersion` 必填为 1（以后递增并显式迁移；更高版本拒绝 `TEMPLATE_SCHEMA_UNSUPPORTED`）。`id` 小写 kebab：`^[a-z][a-z0-9-]{1,31}$`（2–32 字符）；所有内置 id 以及 `custom`、`raw`、`default` 保留，保存/导入为保留 id 返回 `TEMPLATE_ID_RESERVED`，不能覆盖内置。文件名只用该 id：`<dataDir>/templates/<id>.json`。
- 目录字段：`title` 去空白后 1–80 字符；`description` ≤500；`category` 可选（建议枚举 `delivery|quality|review|release|security|docs|other`，缺省 other）；`baseTemplate` 只是来源提示，可为空或内置 id，**不做继承或自动同步**。`revision` 正整数、`createdAt/updatedAt` 由服务端维护，客户端导入值忽略。`revision` 不与 `schemaVersion` 混用。
- `workflow` 复用现有节点字段（agent/human_gate、role、dependsOn、artifacts、rejectTo、checklist、requireComment）加 `goal`、可选 `edges`、`policy`。只允许 `policy.maxParallel/nodeTimeoutSec/maxAttempts`，实例化时按全局 settings 夹紧；`allowScripts` 强制 false。禁止存储 `workspace`、`source`、`conversationContext`、`template`、`templateRef`：这些由调用与引擎决定，避免把本机路径写进可分享模板。`edges` 可省略（推荐只写 dependsOn），给了就按 validateWorkflow 校验并规范化；不允许两边表达冲突。
- 单模板序列化 UTF-8 ≤64 KiB（用 `Buffer.byteLength`，不是 JS 字符数）；自定义模板最多 20 个；nodes 1–32（沿用通用校验）；任何节点 type 只能 agent/human_gate，含 script 即使全局允许脚本也拒绝 `TEMPLATE_SCRIPT_FORBIDDEN`。Agent `provider` 必须缺省或 `"auto"`，实例化时统一写为调用方选中的 provider。至少一个 agent 节点。
- 顶层与节点采用白名单；未知字段、拼错的 `requiresComment` 等应报 `INVALID_TEMPLATE`/指明字段，而不是静默丢弃。`revision/createdAt/updatedAt` 只在导入时被忽略（服务端重写）。`title` 可重名，id 唯一。

### 2.2 占位符与实例化
- 只支持 `{{goal}}`、`{{conversation}}`（花括号内允许空白）。允许出现的位置仅：`workflow.goal`、每个节点的 `title`/`instructions`（包括 gate 的 instructions）。id、role、provider、type、dependsOn、artifact 路径/名称、policy、edges、checklist 中出现占位符一律校验失败；不要替换结构字段。
- 值：`goalValue = trim(input.goal) || titleFromGoal(conversation)`；`conversationValue` 为 `conversationToText(input.conversation ?? input.messages)` 截前 8000 字符（与 conversationContext 上限一致）。`workflow.goal` 渲染后作为 plan.goal；`{{goal}}` 用 goalValue；`{{conversation}}` 用 conversationValue。模板也可写静态 goal；此时用户传入的 goal/conversation 仍并入计划的 `conversationContext` 供节点参考，不能悄悄丢失。若渲染后 goal 为空，或草案有运行时占位符而输入为空，报 `EMPTY_BRIEF`/`INVALID_TEMPLATE_RENDER`；渲染后超 12000 字 goal 或 30000 字 instructions 应明确报错，不静默截断。
- 转义：字面量写成 `\{{goal}}`/`\{{conversation}}`，输出为去反斜杠的 `{{goal}}` 文本。未知占位符或畸形 `{{...}}` 在校验时报错。实现用一次 `replace` 回调：插入值先算好，替换文本按原样插入，不再扫描；避免 `$&` 被 String.replace 解释，避免用户 goal 中的 `{{conversation}}` 被二次展开。该函数是纯函数，无文件/网络/CLI 调用，便于单测与预览。
- 纯函数 `instantiateCustomTemplate(def, input, settings)`：先克隆/渲染，再填 `workspace = input.workspace`、`title = input.title || titleFromGoal(effectiveGoal)`、`template = "custom"`、`provider`、`source`、`conversationContext`；最后调用 `validateWorkflow` 重新校验（不能信任保存时校验）。调用失败不能留 plan 文件。`generatePlan({template: "pr-readonly-cn", goal, conversation, workspace})` 查注册表：先精确匹配内置（内置优先且不可被同名自定义覆盖），再匹配自定义；有则实例化；无则 `INVALID_TEMPLATE`/`TEMPLATE_NOT_FOUND`。旧 planner 对未知值的 standard 回退不应延续为引擎的静默默认。
- 计划/运行的模板身份：新内置用 `plan.template = id`（`bugfix` 等，`validateWorkflow` 的 template 接受内置集合）；自定义实例化保留 `plan.template = "custom"`，附 `plan.templateRef = {kind:"custom", id, title, revision}`；临时 raw workflow 仍是 `template:"custom"` 且无 templateRef。`templateRef` 只能由引擎写入，raw workflow 伪造就忽略/改名。把 templateRef 一并写入 plan 顶层、run 顶层和冻结的 `workflow`；最终报告/UI 优先显示 templateRef.title，旧 run 无此字段回退 template。自定义最终提示的自定义说明用 templateRef 判定，不再只靠 template==='custom' 的模糊含义。模板之后被修改或删除，不影响已存在 plan/run 的冻结快照；新计划读最新 revision。删除不要求先删除引用。
- provider 选择：以调用方 `provider` / settings 为准，写入每个 agent；不得因模板里硬编码 provider 破坏 auto。workspace 取调用方实际项目目录，模板文件不存本机路径。
- 生成器与校验不新增 LLM 调用。仅用户明确点击“保存/使用模板”才持久化；`previewTemplate(def)` 类校验只是内存操作。

### 2.3 存储、CRUD、并发与版本
- `JsonStore` 增 `templatesDir`（初始化建目录）；沿用 enqueue 串行与临时文件+rename 原子写。加 `listTemplates()/getCustomTemplate(id)/saveCustomTemplate(def,{expectedRevision})/deleteCustomTemplate(id)`（RPC 名可对应 `listTemplates`、`getCustomTemplate`、`saveCustomTemplate`、`deleteCustomTemplate`）。列表返回内置摘要（id/name{zh,en}/summary/bestFor/tags/nodeCount/gateCount）与自定义摘要（id/title/description/category/baseTemplate/revision/updatedAt/nodeCount/gateCount）；编辑器需要全文时再 get，避免把全部指令塞进每次 state。
- 新建：id 不存在，忽略客户端 revision/时间，服务端写 revision=1。重名更新：`saveCustomTemplate` 对已存在 id 必须 `expectedRevision === 当前 revision`，成功后 revision+1、保留 createdAt、更新 updatedAt；缺失或不匹配返回 `TEMPLATE_CONFLICT` 409，不执行半更新。检查/计数/写入在同一个 enqueue 临界区。UI 导入冲突时提示“覆盖现有”并携带刚读取的 revision 再保存；删除后同 id 可重建为 revision=1。两个内置不可编辑/删除；没有“覆盖内置”开关。
- 删除：自定义存在才删除；用于历史计划无影响。超过 20 个返回 `TEMPLATE_LIMIT_REACHED`。启动时坏/不合规模板文件跳过并保留诊断（不要崩溃 engine）；不因加载旧模板而自动删除原文件。模板只存本地，不含密钥，UI 可提示其为明文本地数据。失败响应遵循 LoopAutoGoError（400/404/409/413 等），错误带可操作中文信息。
- Agent 工具：`plan_from_conversation.template` 从 enum 改为 string（maxLength 64，默认 standard），可传内置 id 或自定义 id；移除 enum 是必要的，因为自定义 id 动态。`plan_from_workflow` 保原样，raw workflow 无需保存即可用，仍带新增 gate 字段校验；可选择性再支持从自定义生成对话（已由 template id 覆盖）。不增加审批 action，人工边界不变。`compactPlan/compactRun` 返回 templateRef（有则）、gate 的 checklist/requireComment，保持旧字段不变。
- 原始 workflow 与保存模板的边界：后端/工具两者都支持（tool 的 plan_from_workflow 已存在）；UI P0 走“导入/编辑→校验→保存→选用”，不要求另做未保存草稿直跑。P1 才加编辑器“仅本次运行”按钮，复用同一 instantiate/validate 和 createPlanFromWorkflow，不另写第二套逻辑。

## 3. 人工门禁增强（P0：checklist + requireComment）

- Workflow gate 新字段：`checklist?: string[]`、`requireComment?: boolean`。校验：checklist 可选，若提供必须为数组，≤5 条；每条为字符串，trim 后 1–160 字符，重复项拒绝或去重后拒绝空项均可但要固定并测试；建议规范化删除首尾空白、空数组等同未提供。内置模板每 gate 3–5 条中文可验收项。`requireComment` 只接受 boolean（`"true"` 不隐式转真），缺省 false。两字段仅 human_gate 接受；agent/script 上出现报 INVALID_WORKFLOW。
- `validateWorkflow` 规范化节点输出 `checklist: [...]`（缺省可为空数组）和 `requireComment: false|true`，并进入 plan 节点、`run.workflow` 冻结快照与 run.nodes 的定义。旧 run/plan 无字段时引擎按 `[]`/false 读取，不迁移旧文件；旧 gate 仍可批准，旧模板不改也合法。新增字段是 additive，不增加新 status。
- 审批语义：`requireComment:true` **只增强通过分支**；任何 gate 的退回始终必须有非空意见（现有 REWORK_COMMENT_REQUIRED 不变）。通过时先做既有 run/node/waiting_approval/gate.pending 校验，再检查 requireComment；`comment.trim()` 为空返回 `APPROVAL_COMMENT_REQUIRED` 400，不能改状态、记 history、发事件或 tick。意见沿用 sanitizeComment（必须是字符串，trim，≤4000，超限 INVALID_COMMENT）。成功时 gate.output 仍含通过意见，后续节点可看到批准理由。
- API 兼容：`approveGate(runId,nodeId,comment='')` 签名/返回 run 保持；`requireComment:false` 时无 comment 行为不变。`rejectGate(runId,nodeId,{targetNodeId,comment})` 行为保持，requireComment 不取消退回必填；也不新增 approve 的必选字段。多 target 已存在：引擎接受任一非 gate 祖先，`computeGateCandidates` 已按距离列出，UI 已有 select；P0 不需改 rejectTo 数组或新 API，只需按模板选好默认（review-only 默认 code_review，UI 允许选其它分支）。P1 可给候选加“将重置 N 个节点”的提示。
- P0 的 checklist 是**人类审阅提示，不是已执行的合规证明**：ApprovalCard 静态显示标题、3–5 条列表（没有逐项勾选），不把客户端声称“我看了”当安全控制；通过 API 不强制额外 ack 字段，旧客户端仍能工作；`requireComment` 才是 P0 的可执行硬约束。为审计，approval/reject 的 gateHistory 记录与 node.gate 可在决定时保存 `checklist` 与 `requireComment` 快照（或由冻结 workflow 推导；推荐入 history 以便导出），旧记录缺字段可读。UI 只用文本节点渲染，不能把模板内容拼进 innerHTML。
- UI：ApprovalCard 在 instructions 后展示清单；requireComment=true 时显示“通过理由（必填）”并令 Approve 在空文本时禁用/提示，textarea aria-required；退回面板仍显示“退回意见（必填）”。客户端校验只是 UX，直接 RPC 也必须由引擎拒绝；把服务端错误显示在卡内，不能先乐观改成 succeeded。`compactRun.pendingGates` 加入 checklist/requireComment，tool 的 status 也能提示待审批要求但不提供审批动作。旧运行无字段按空清单/非必填显示。
- 其他增强取舍：自动“审批前质量门禁”P1 只做提醒/证据就绪汇总（列出直接上游契约产物存在/缺失/非空），不把 AI 自评或静态 checklist 当质量证明，也不默认阻断 gate；多 target 候选已有，补标签即可；gate 标签/备注、审批有效期、多人会签、角色权限均不做，依赖多用户身份不在范围；暂停/恢复已有 (`pause/resume`)，gate 的 waiting_approval 天然等待，无需新增“审批暂停”状态。P1 可选 `requireChecklistAck` 逐项确认，但不是 0.2 阻断项。

## 4. 效率与可靠性增强：P0 / P1 / 仅文档

### P0（0.2.0 真做，均可引擎单测）
1. **模板目录与轻预览**：内置定义、zh/en 摘要、best_for、tags、nodeCount/gateCount 由同一 `templates.js` 生成，UI 创建对话框显示卡片/标签/阶段摘要；纯预览不写 plan、不启动 run、不调用 provider。custom 摘要走 listTemplates。选模板后至少显示“几阶段、哪些并行、哪里有 gate”，避免用户盲选。
2. **跨 gate 的可靠交接**：有方案审批的模板让实现者直接依赖“文档产出节点 + gate”（本报告 DAG 已标）；并增强 `buildNodePrompt/_dependencyOutputs`：对直接上游的 active contract 产物，除名称外提供其 run 内相对路径/受控绝对路径，或直接附上脱敏后的有界正文摘录（建议每个 ≤6000 字符、总计 ≤12000；只读文本型、截断前读取有上限，二进制仅元数据）。至少保证批准后的《技术方案》/根因/补测范围能完整进入实现节点的可用上下文，而不是仅靠上游 stdout 的 3000 字符。产物被拒绝归档后不能继续注入旧 attempt。此项防“gate 通过了，实现者没拿到方案”的假交接。
3. **门禁字段与 API/快照**：第 3 节全部；同步 compactPlan/compactRun、bridge 校验、UI，避免只有 planner 支持而运行时不认或 UI 看不到。
4. **自定义模板最小闭环**：纯校验/渲染模块、JsonStore 目录、引擎 CRUD/实例化、tool template 字符串、bridge RPC、client 基本编辑/导入/保存/删除 UI；先做“保存后使用”，raw 只继续走工具。

### P1（可在 0.2.x 或 0.3，不阻塞首发）
- 自定义编辑器实时预览/校验结果、从内置复制后编辑导出 JSON、“仅本次运行”的未保存工作流入口、模板搜索/分类筛选。
- gate 证据就绪摘要：pending gate 显示直接上游 active artifacts（名称、是否非空、链接）、哪些必需产物缺失、重跑将影响的节点数；只提醒，不自动判质量。若将来要自动阻断，先明确 required 语义与恢复路径。
- 逐项 checklist 确认（单独 `requireChecklistAck`，显式配置才启用）；自动从批准方案生成可审阅 acceptance checklist（必须可编辑、标注为模型建议，不能冒充人工确认）。
- 仅文档建议、0.2 不做：按角色/团队的多级会签、身份与权限、外部通知/IM、SaaS 审计仓、可视化拖拽 DAG 设计器、自动执行发布/回滚。模板库和门禁的可靠性不需这些功能验证。

## 5. 测试清单（对应现有 node:test 结构）

### 模板结构与 planner（建议 `test/templates.test.js` + planner.test.js）
- 目录：首发 id 唯一且数量符合决定（若含 docs-maintenance 明确只允许一个口径），摘要字段齐全；每模板 build 两次深相等且互不共享引用；节点 id 唯一、dependsOn 存在、无自环/环、每 gate 有非 gate 祖先、rejectTo 是祖先、无 script、agent 全部 provider=auto；每 gate checklist 3–5 条、requireComment 为 boolean。
- DAG 断言：standard 既有 nodes/edges/dependsOn 快照完全不变；quick 不变；bugfix/feature-spec/refactor 的方案 gate 位于实现者之前且实现者直接依赖方案产出和 gate；test-hardening 的 test_plan 在 test_author 前；并行分支均为声明只读角色、写节点串行；review-only/release-ready/security-audit 根分支可并行；契约路径/名称与模板表一致。
- includeApproval:false：每个模板移除全部 gate（不仅最后一个），传递重连（gate 的 gate 链也能解）、去重保序、无悬空依赖；standard/quick 旧期望不变；被下移的实现者仍保留方案/诊断依赖。provider 传入后每 agent 值正确；`buildNodePrompt` 能显示契约与修正后的直接上游；prompt 内含“只读/不得修改工作区”的约束，避免并行写。
- 校验边界：gate 外类型放 checklist/requireComment 拒绝；非数组、非字符串项、空/纯空白、重复、>5、>160、requireComment 非 boolean 拒绝；旧无字段通过并规范化；节点上限/超长 instructions/artifact 路径逃逸沿用。

### 自定义模板 CRUD / instantiate / escape（建议 `test/custom-templates.test.js`）
- CRUD/持久化：新保存→列表摘要→get 全文；revision/createdAt 递增与保持；expectedRevision 缺失/陈旧 409 且不改文件；重启新 engine 仍读到；删除自定义/404/删除内置拒绝；重建同 id revision 重置；第 21 个拒绝；UTF-8 多字节按字节 >64KiB 拒绝；未知字段/高 schemaVersion/保留 id/路径穿越 id 拒绝；坏文件不拖垮启动；含 script 即使全局 allowScriptNodes=true 也拒绝；blueprint provider 非 auto、workspace、source 拒绝。
- 实例化：generatePlan 传 custom id，plan.template==='custom' 且 templateRef {kind,id,title,revision}，goal/nodes/edges 正确、plan/run 冻结；改或删模板不影响旧 plan/run，删后新计划报 not found；旧内置 template 行为不变。占位符：goal、conversation、node title/instructions、gate instructions 替换；静态 goal 与仅 conversation 输入；slice 8000 后替换；非白名单位置拒绝；未知占位符保存报错；`\{{goal}}` 字面量；用户输入含 `{{conversation}}`/`{{goal}}`/`$&`/`$1` 不被二次展开或误解；替换后超长报错不截断；空输入 EMPTY_BRIEF；必填/默认/rejectTo/checklist 在渲染后再次 validate。调用 includeApproval:false 对 custom 的语义与内置一致（按第 1.10 节），提供方 provider 覆盖生效。
- 安全/转义：id/路径只走白名单文件名；模板 title/description/instructions/产物名含 `<img onerror=...>`、引号、换行、超长 Unicode 在 UI 中原样作为文本显示，不生成 HTML/不执行脚本；JSON 导入错误只显示可读错误，不记录/回显密钥；核心校验绝不调用 provider/CLI/网络。

### 门禁与审批（扩展现有 planner/engine/bridge/tool 测试）
- planner/engine 持久化：字段进入 plan 节点、run.workflow、run.nodes 定义；旧 run JSON 缺字段可加载；旧 gate 无 comment 可 approve；旧 reject 行为不变；gateHistory/node.gate 对 checklist/requireComment 的快照或推导符合实现选择；state/compactPlan/compactRun/tool status 带出字段。
- approve：requireComment=true 时空串/纯空白/undefined→APPROVAL_COMMENT_REQUIRED 400，gate 仍 waiting_approval、无 history/status 变更、mock provider 未被调用；有 comment 成功且 trim；>4000 INVALID_COMMENT；requireComment=false 无 comment 仍成功；bogus 类型拒绝。reject：无论 requireComment 与否缺 comment 仍 REWORK_COMMENT_REQUIRED；合法 target 才重置；对运行中的目标拒绝逻辑不变；两个 target 候选都能重置各自正确 descendants 与 archive。
- bridge/tool：RPC 只允许约定字段；可直接调用 approve 验证服务端硬约束，不信任前端禁用；工具 action 集不含 approve/reject；tool 传自定义 id、内置新 id、未知 id、raw workflow 的门禁字段各有用例。
- UI 场景（人工或已有 E2E）：打开创建对话框看到内置/自定义卡片、说明、阶段与 gate 标记；选择 custom 后 goal/正文占位符正确，创建后 plan/goal 正确；等待 gate 显示 3–5 条清单；requireComment=true 时 Approve 禁用/提示，绕过后端错误显示在卡内；requireComment=false 无 comment 可通过；退回始终要意见；多 target 选择有效并显示重置结果；导入合法/非法 JSON、覆盖冲突、保存后重启仍存在、删除确认；长中文/窄屏换行、键盘操作与 focus 可见。若 UI 自动化不可用，至少用 bridge 集成测试+手动验收，不把纯前端禁用当安全测试。

### 潜在回归
- `standard` 任何节点/边顺序或指令语义变化会击中既有 planner canonical DAG / 自动启动 / gate prompt 测试；保留其 ids、edges、五个契约路径。tester 改严格只读是对旧行为的收紧，应加测试并接受“原 tester 可能补测试”能力转移到 builder。
- template enum 开放后，旧 planner 的未知值回退 standard、tool schema enum、bridge 字段白名单、client templates i18n/templateLabel 都要同步；未知 id 不能再静默跑 standard。compact 对象若加字段可能与既有 deepEqual 快照冲突，测试只增不改旧字段语义。run 顶层没有 templateRef 时别只改 workflow 导致 UI/最终报告读取不一致。stripApprovalGates 不得误删 final approval 之外的普通节点或改变标准含门禁结构。
- 新角色若只写字符串而不加 ROLE_LABELS，prompts/UI 会显示原始英文 id；新增标签不改变既有角色文本。模板文件读取失败、目录不存在、settings 注入 allowScripts 时，不能让 CRUD 启动失败或绕过脚本禁令。

## 6. 给 lead 的最短落地顺序与文件建议

1. **先锁契约与模板纯函数**：新增 `src/templates.js`（或把内置定义独立）集中 9 个 raw DAG、摘要、`stripApprovalGates`、角色标签；`src/planner.js` 接 gate 字段校验/规范化、允许新内置模板 id、includeApproval 的删除重连；`test/templates.test.js` + planner gate 测试先绿。这一步不碰 UI/存储。
2. **引擎正确性与门禁**：`src/engine.js` 传 gate 字段到 plan/run 快照、approveGate 强制 requireComment、history/compact 输出、新模板 includeApproval；同时修跨 gate 直接依赖/bounded 上游产物提示。扩 engine/bridge 测试，确保 standard/quick 旧行为完全绿。`src/store.js` 加 templatesDir（可挪到第 3 步）。
3. **自定义模板后端**：新增纯 `src/custom-template.js`（或 templates.js 内）做 schema/占位符/escape/instantiate；engine 加 CRUD、generatePlan 按名解析、templateRef 快照；`src/bridge.js` 加 RPC；`src/tool.js` template 改 string 并带 templateRef/compact gate 字段；`test/custom-templates.test.js`、bridge/tool 测试。确认原始 workflow 路径不回归。
4. **UI**：`client.js` 创建弹窗模板选择/摘要、ApprovalCard 清单与必填校验、自定义模板管理（JSON 导入/编辑/保存/覆盖/删除）；必要时更新 i18n、错误本地化、状态刷新。用真实页面手动/E2E 走一条 custom 和一条 feature-spec 到 gate 的流程。
5. **收尾**：`docs/DESIGN.md` 与 README/示例补模板说明和 raw workflow 限制（可后续）；全量 `npm run check`、测试与 `git diff` 复核，确认没有新增外部依赖或审批工具 action。

**并行草稿核对（写作时工作区已有未提交 `src/templates.js`，本报告未改它）**：该草稿实际定义了 10 个 template（含 feature-spec 和 docs-maintenance），需要产品决定收口到 9 或明确放宽；更关键的是 bugfix.builder、feature-spec.builder、test-hardening.test_author、refactor.refactorer 的 dependsOn 目前只有对应 gate，导致有 gate 时拿不到 triage/architect/coverage_audit/baseline 的直接输出，应按本报告 DAG 补上游文档依赖（仅靠 stripApprovalGates 时才会重连，真跑反而丢上下文）；standard.tester 仍允许“补充关键边界/回归验证”而 reviewer 并行只读，应统一为只读或串行写；review-only 默认 rejectTo=lead_reviewer 只会重写汇总，建议改代码评审等真实视角；新增的 investigator/analyst/security/release/documentarian 角色需加入 ROLE_LABELS，且建议按第 3 节统一 requireComment 策略（前置方案/高风险处置 true，普通最终验收 false）。这些是对草稿的静态阅读结论，不代替后续实现与测试。

> **Lead 落地核对（0.2.0）**：采纳 10 个内置模板（含 feature-spec、docs-maintenance）并已全面实现；上述草稿问题均已修复：带 gate 的实现/测试/重构节点同时直接依赖前置文档与 gate，review-only 默认退回目标改为 `code_review`，新角色均加入 ROLE_LABELS，前置方案与高风险处置门禁 requireComment=true、普通最终验收=false，standard.tester 已统一为只读验证。自定义模板以 `templates.json` 单文件持久化（无需另加 templatesDir），其余占位符、CRUD、上限、冻结快照与 UI 均落地，详见 README 与 CHANGELOG。
