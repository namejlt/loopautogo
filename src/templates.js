import { LoopAutoGoError } from './errors.js';

const md = (name, file) => [{ id: 'report', name, path: file, mediaType: 'text/markdown', required: false }];

function agent(id, title, role, dependsOn, instructions, artifacts, provider, options = {}) {
  // Only implementation roles write the project workspace by default; audit,
  // review, test and reporting roles are read-only unless overridden.
  const workspaceAccess = options.workspaceAccess ?? (role === 'builder' ? 'write' : 'read');
  return {
    id, title, type: 'agent', role, provider, dependsOn, instructions: instructions.join('\n'), artifacts,
    workspaceAccess,
    ...(options.feedbackTo ? { feedbackTo: options.feedbackTo } : {}),
  };
}

function gate(id, title, dependsOn, rejectTo, instructions, checklist, requireComment = false, requireChecklist = false) {
  return {
    id, title, type: 'human_gate', role: 'human', workspaceAccess: 'read', dependsOn, rejectTo, instructions, checklist,
    ...(requireComment ? { requireComment: true } : {}),
    requireChecklist: requireChecklist === true,
  };
}

const REVIEW_CHECKLIST = ['目标、范围与验收标准已覆盖', '测试、评审结论与证据一致', '阻塞问题已处理或明确记录', '最终产物可预览/下载'];

/**
 * Built-in R&D workflow templates. Each builder returns a raw DAG; the planner
 * applies includeApproval filtering, provider selection and full validation.
 */
const DEFINITIONS = {
  standard: {
    name: { zh: '标准交付', en: 'Standard delivery' },
    description: {
      zh: '方案设计 → 开发实现 → 并行测试与独立评审 → 交付汇总 → 人工验收',
      en: 'Design → implementation → parallel testing and independent review → delivery summary → human acceptance',
    },
    bestFor: { zh: '平衡质量与速度的常规需求交付', en: 'Everyday feature delivery balancing quality and speed' },
    tags: ['balanced', 'parallel-review'],
    build: (provider) => [
      agent('architect', '方案设计', 'architect', [], [
        '先理解用户目标与约束，形成可直接执行的技术方案，不要停留在泛泛建议。',
        '方案至少包含：范围与非目标、关键接口/数据结构、实施步骤、验证方式、风险与权衡。',
        '优先沿用现有技术栈和约定；如需求有歧义，明确记录你采用的假设。',
      ], md('方案设计', '01-design.md'), provider),
      agent('builder', '开发实现', 'builder', ['architect'], [
        '按照上游方案完成用户目标所需的最小完整实现，补齐必要的测试与错误处理。',
        '自行运行与改动风险相称的构建或测试，并如实记录命令、退出状态与结果。',
        '记录修改的文件、关键决定、现实限制；不要声称没有运行过的验证已通过。',
      ], md('实现报告', '02-implementation.md'), provider),
      agent('tester', '并行 · 测试验证', 'tester', ['builder'], [
        '独立验证实现是否满足目标：检查并运行相关测试，评估关键边界/回归场景。',
        '只读验证，不修改实现代码、测试或配置；如发现问题或缺口，给出可复现步骤、证据、严重级别与补测建议。',
        '报告必须列出执行的检查、实际结果、未覆盖项与结论（通过 / 有风险 / 不通过）。',
      ], md('测试验证报告', '03-test-report.md'), provider, { feedbackTo: 'builder' }),
      agent('reviewer', '并行 · 独立评审', 'reviewer', ['builder'], [
        '以独立代码评审视角检查实现：正确性、回归风险、安全边界、可维护性与需求符合度。',
        '不要修改实现代码。每个问题给出证据（文件/位置/行为）、影响、严重级别与建议。',
        '结论必须明确；如果没有阻塞问题，也要写明剩余风险与未验证项。',
      ], md('独立评审报告', '04-review-report.md'), provider, { feedbackTo: 'builder' }),
      agent('reporter', '交付汇总', 'reporter', ['tester', 'reviewer'], [
        '综合实现、测试与评审结果，形成给验收人的最终交付说明。',
        '包含：目标完成情况、关键改动、验证证据、评审发现及处理状态、产物清单、限制与后续风险。',
        '如果测试或评审发现阻塞问题，必须如实列为未通过，不能用模糊措辞掩盖。',
      ], md('交付说明', '05-delivery.md'), provider),
      gate('approval', '人工验收', ['reporter'], 'builder',
        '请检查交付说明、测试证据、评审结论与最终产物。通过后流程才会标记为成功；如需修改，请填写返工意见退回开发实现。', REVIEW_CHECKLIST),
    ],
  },
  quick: {
    name: { zh: '快速执行', en: 'Quick run' },
    description: { zh: '实现与验证 → 交付汇总 → 人工验收（适合小改动）', en: 'Implement and verify → delivery summary → human acceptance (small changes)' },
    bestFor: { zh: '边界清晰、低风险的小改动', en: 'Small low-risk changes with clear scope' },
    tags: ['fast'],
    build: (provider) => [
      agent('builder', '实现与验证', 'builder', [], [
        '直接完成用户目标所需的最小完整改动，并在本地执行与改动风险相称的验证。',
        '记录改动文件、关键设计决定、实际运行的检查与结果；不得把未运行的检查写成通过。',
        '如果信息不足，自主做出合理假设并将其显式记录。',
      ], md('实现报告', 'implementation.md'), provider),
      agent('reporter', '交付汇总', 'reporter', ['builder'], [
        '把实现结果整理成面向验收人的交付说明：完成了什么、如何验证、产物在哪里、仍有哪些限制。',
        '只陈述实际有证据的结果，保留重要风险与未验证项。',
      ], md('交付说明', 'delivery.md'), provider),
      gate('approval', '人工验收', ['reporter'], 'builder',
        '请检查交付说明、验证证据与最终产物；如需修改，请填写具体返工意见。', REVIEW_CHECKLIST),
    ],
  },
  bugfix: {
    name: { zh: '缺陷修复', en: 'Bug fix' },
    description: { zh: '复现定位 → 修复方案审批 → 最小修复 → 并行回归验证与风险评审 → 验收', en: 'Reproduce → fix-plan approval → minimal fix → parallel regression verification and risk review → acceptance' },
    bestFor: { zh: '有明确故障现象、需要证据驱动定位和回归保护的缺陷', en: 'Defects with a concrete symptom needing evidence-led diagnosis and regression protection' },
    tags: ['bug', 'regression', 'plan-gate'],
    build: (provider) => [
      agent('triage', '复现与根因定位', 'investigator', [], [
        '先阅读代码与错误信息，使用最小成本复现问题；记录可复现步骤、环境与观察到的真实行为。',
        '定位根因到具体文件/函数/条件分支，区分直接原因与诱因；若无法复现，明确证据和下一步假设。',
        '提出最小修复范围和必须补充的回归测试场景，不在此节点修改实现代码。',
      ], md('复现与根因报告', '01-triage.md'), provider),
      gate('fix_approval', '修复方案审批', ['triage'], 'triage',
        '确认根因假设、修复边界和回归计划后再进入实现；退回时请说明需要补充的复现、证据或方案。',
        ['故障现象可复现或有充分证据', '根因定位到具体代码/条件', '修复范围最小且不混入无关重构', '已定义针对性回归测试'], true, true),
      agent('builder', '修复与回归测试', 'builder', ['triage', 'fix_approval'], [
        '按已确认的根因做最小完整修复，保持相邻行为不变；避免借机进行无关重构。',
        '添加或更新能稳定复现该缺陷的回归测试，运行相关测试套件并记录真实输出。',
        '报告中列出修改文件、修复逻辑、测试命令与结果、仍存在的风险。',
      ], md('修复报告', '02-fix.md'), provider),
      agent('tester', '并行 · 回归验证', 'tester', ['triage', 'builder'], [
        '独立验证缺陷是否修复：运行原复现步骤、针对性回归测试及相关测试套件，检查边界条件。',
        '不修改实现代码；记录执行命令、通过/失败数量、未覆盖场景与结论。',
      ], md('回归验证报告', '03-regression.md'), provider, { feedbackTo: 'builder' }),
      agent('reviewer', '并行 · 修复评审', 'reviewer', ['triage', 'fix_approval', 'builder'], [
        '检查修复是否针对根因而非只掩盖症状，评估回归风险、异常路径、兼容性和测试有效性。',
        '不修改代码；每个问题给出证据与严重级别，明确是否存在阻塞项。',
      ], md('修复评审报告', '04-fix-review.md'), provider, { feedbackTo: 'builder' }),
      agent('reporter', '修复交付汇总', 'reporter', ['triage', 'tester', 'reviewer'], [
        '汇总根因、实际修复、回归证据、评审结论和残余风险，区分已解决与未解决项。',
        '如验证或评审发现阻塞问题，明确列出，不可用乐观措辞掩盖。',
      ], md('修复交付说明', '05-delivery.md'), provider),
      gate('approval', '修复验收', ['reporter'], 'builder',
        '确认缺陷已验证修复、回归保护到位、没有新增阻塞风险；退回请说明具体修改要求。',
        ['根因与修复对应一致', '回归验证有可复核证据', '评审阻塞项已处理或明确记录', '交付说明与改动一致']),
    ],
  },
  'feature-spec': {
    name: { zh: '规格驱动特性', en: 'Spec-driven feature' },
    description: { zh: '规格澄清 → 技术方案 → 人工方案审批 → 测试先行实现 → 并行验收测试与规格评审 → 验收', en: 'Spec clarification → technical plan → human plan approval → tests-first build → parallel acceptance testing and spec review → acceptance' },
    bestFor: { zh: '需求边界或方案取舍需要先与负责人对齐的中大型特性', en: 'Medium/large features whose scope or design should be aligned before coding' },
    tags: ['spec-driven', 'plan-gate', 'tdd'],
    build: (provider) => [
      agent('specifier', '规格澄清', 'analyst', [], [
        '把对话与需求整理为可实现、可验证的规格：目标、用户场景、范围内/外、验收标准、约束与假设。',
        '识别歧义与未决问题，但不要停在提问；给出推荐解释和可接受的选择边界。',
        '写成可直接用于方案设计和验收测试的规格文档。',
      ], md('规格说明', '01-spec.md'), provider),
      agent('architect', '技术方案', 'architect', ['specifier'], [
        '基于规格设计最小完整技术方案：模块/接口/数据流、错误与边界、兼容性、测试策略、迁移/回滚。',
        '列出关键权衡与被否决的备选方案，明确风险与未验证假设；从现有代码约定出发。',
        '方案必须足够具体，使实现者无需重新猜测核心设计。',
      ], md('技术方案', '02-plan.md'), provider),
      gate('plan_approval', '方案审批', ['architect'], 'architect',
        '请确认规格、验收标准与技术方案。通过必须写明同意理由；如需调整，请退回架构师并说明必须修改的设计点。',
        ['目标、非目标与验收标准明确', '接口/数据/错误处理/兼容性已覆盖', '测试策略、风险与未决假设清晰', '方案符合当前项目约束'], true, true),
      agent('builder', '测试先行实现', 'builder', ['specifier', 'architect', 'plan_approval'], [
        '按已批准方案实施：先补关键验收/回归测试，再完成最小完整实现。',
        '运行相关测试与构建，记录失败与修正过程、真实退出状态和未运行项。',
        '不要擅自扩大范围；偏离已批准方案处必须说明原因与影响。',
      ], md('实现报告', '03-implementation.md'), provider),
      agent('tester', '并行 · 验收测试', 'tester', ['specifier', 'builder'], [
        '将规格中的验收标准映射为实际检查：运行测试、补充边界/负向场景，验证用户可观察行为。',
        '不修改实现代码；报告每条验收标准的通过/失败/未验证状态及证据。',
      ], md('验收测试报告', '04-acceptance.md'), provider, { feedbackTo: 'builder' }),
      agent('reviewer', '并行 · 规格与代码评审', 'reviewer', ['specifier', 'architect', 'plan_approval', 'builder'], [
        '对照规格和批准方案做独立评审：遗漏、偏离、回归风险、安全与可维护性。',
        '不修改代码；给出证据、严重级别与结论，明确阻塞项。',
      ], md('规格与代码评审', '05-review.md'), provider, { feedbackTo: 'builder' }),
      agent('reporter', '特性交付汇总', 'reporter', ['specifier', 'plan_approval', 'tester', 'reviewer'], [
        '按验收标准汇总实现、测试与评审证据；记录偏离、风险与后续事项。',
        '最终摘要必须让未直接参与实现的人能判断是否满足规格。',
      ], md('特性交付说明', '06-delivery.md'), provider),
      gate('acceptance', '特性验收', ['reporter'], 'builder',
        '逐项确认验收标准、实现范围与批准方案一致；退回请写明需要修改的需求或实现。',
        ['验收标准逐项有证据', '实现未偏离批准范围或有说明', '测试与评审阻塞项已处理', '风险/限制已记录']),
    ],
  },
  'review-only': {
    name: { zh: '只读多视角评审', en: 'Read-only review' },
    description: { zh: '并行[正确性评审、测试充分性、安全与依赖] → 评审汇总分级 → 人工处置', en: 'Parallel[correctness, test adequacy, security/dependencies] → synthesis and severity → human disposition' },
    bestFor: { zh: '不合入修改的 PR/分支质量评估、发布前审查', en: 'PR/branch quality assessment or pre-release review without code changes' },
    tags: ['read-only', 'parallel-review', 'pr'],
    build: (provider) => [
      agent('code_review', '并行 · 正确性与可维护性', 'reviewer', [], [
        '只读评审当前工作区/变更：需求符合度、逻辑正确性、回归风险、可维护性、错误处理。',
        '严格禁止修改文件。每个发现给出文件/位置/触发条件/影响/严重级别/建议；没有问题也说明检查范围与剩余风险。',
      ], md('正确性评审', '01-code-review.md'), provider),
      agent('test_review', '并行 · 测试充分性', 'tester', [], [
        '只读评估测试：现有测试是否覆盖变更、关键边界、失败路径和回归风险；可运行不会修改文件的测试命令。',
        '禁止修改文件。列出缺口、可复现的失败证据、未覆盖风险和优先级。',
      ], md('测试充分性评审', '02-test-review.md'), provider),
      agent('security_review', '并行 · 安全与依赖风险', 'security', [], [
        '只读检查安全边界：输入/路径/注入/鉴权/敏感信息/依赖与配置风险；不要利用漏洞或读取真实凭据。',
        '禁止修改文件。仅报告有证据的问题，标注严重级别、影响、误报可能与缓解建议。',
      ], md('安全与依赖评审', '03-security-review.md'), provider),
      agent('lead_reviewer', '评审汇总与风险分级', 'reporter', ['code_review', 'test_review', 'security_review'], [
        '合并三路评审：去重、校准严重级别、区分阻塞项/重要建议/可选优化，保留证据链接或位置。',
        '给出整体结论与进入修复前必须处理的事项；不要新增未经证据支持的发现。',
      ], md('评审汇总', '04-review-summary.md'), provider),
      gate('triage_decision', '评审结论处置', ['lead_reviewer'], 'code_review',
        '确认风险分级与处置决定（接受/安排修复/退回重新评审）。退回时请说明需重新核查的视角；本流程不修改代码。',
        ['阻塞项有证据与影响', '测试缺口已明确', '安全风险已分级', '处置建议清晰'], true, true),
    ],
  },
  'test-hardening': {
    name: { zh: '测试加固', en: 'Test hardening' },
    description: { zh: '测试缺口分析 → 补测范围确认 → 新增回归测试 → 并行有效性验证与测试评审 → 验收', en: 'Coverage-gap analysis → scope confirmation → add regression tests → parallel effectiveness validation and test review → acceptance' },
    bestFor: { zh: '补强边界/回归测试、降低高风险模块回归概率', en: 'Strengthening edge/regression coverage for high-risk modules' },
    tags: ['testing', 'plan-gate', 'regression'],
    build: (provider) => [
      agent('coverage_audit', '测试缺口分析', 'tester', [], [
        '只读分析实现与现有测试，基于风险和需求识别未覆盖分支、边界、失败路径、回归场景。',
        '按风险×可能性排序，给出应新增的具体测试点、现有测试问题与不建议继续堆测试的区域。',
      ], md('测试缺口分析', '01-gap-analysis.md'), provider),
      gate('test_plan', '补测范围确认', ['coverage_audit'], 'coverage_audit',
        '确认本轮补测范围、优先级与不做项；退回时说明遗漏场景或需要缩小的范围。',
        ['高风险缺口已覆盖', '测试点具体可验证', '范围/不做项与风险匹配'], true, true),
      agent('test_author', '补充回归测试', 'builder', ['coverage_audit', 'test_plan'], [
        '仅为确认的测试点新增或改进自动化测试，保持测试隔离、确定性、可读性和快速失败信息。',
        '默认不改生产代码；确因测试可测性需要最小改动时必须明确说明原因与风险。',
        '运行新增及相关测试，记录命令、通过/失败与本轮未覆盖项。',
      ], md('测试变更报告', '02-new-tests.md'), provider),
      agent('test_verifier', '并行 · 测试有效性验证', 'tester', ['coverage_audit', 'test_author'], [
        '独立运行新增及相邻测试，检查断言确实能在行为回归时失败（如可安全做定向故障注入验证，需恢复现场）。',
        '不修改测试或生产文件；报告通过/失败数量、可疑测试和剩余风险。',
      ], md('测试有效性报告', '03-validation.md'), provider, { feedbackTo: 'test_author' }),
      agent('reviewer', '并行 · 测试代码评审', 'reviewer', ['coverage_audit', 'test_plan', 'test_author'], [
        '评审测试设计：是否过拟合实现、是否覆盖关键边界、有无耦合/时序/全局状态泄漏、失败信息是否可诊断。',
        '不修改文件；报告证据和严重级别。',
      ], md('测试代码评审', '04-test-review.md'), provider, { feedbackTo: 'test_author' }),
      agent('reporter', '测试加固汇总', 'reporter', ['test_plan', 'test_verifier', 'reviewer'], [
        '汇总新增测试、风险覆盖变化、真实运行证据、测试质量问题与残余缺口。',
      ], md('测试加固交付说明', '05-delivery.md'), provider),
      gate('approval', '测试加固验收', ['reporter'], 'test_author',
        '确认新增测试有效、无脆弱模式、缺口与残余风险已记录；退回请指出需修改的测试。',
        ['新增测试集中于高风险缺口', '实际运行结果与声明一致', '测试隔离/可读性通过评审', '残余缺口已记录']),
    ],
  },
  refactor: {
    name: { zh: '安全重构', en: 'Safe refactor' },
    description: { zh: '行为基线与重构方案 → 方案审批 → 分步重构 → 并行回归验证与可维护性评审 → 验收', en: 'Behavior baseline and plan → plan approval → incremental refactor → parallel regression verification and maintainability review → acceptance' },
    bestFor: { zh: '保持外部行为不变的内部结构、可维护性或可测试性改造', en: 'Internal structure, maintainability or testability changes that must preserve behavior' },
    tags: ['refactor', 'plan-gate', 'regression'],
    build: (provider) => [
      agent('baseline', '基线与重构方案', 'architect', [], [
        '记录当前外部行为、关键调用路径、现有测试基线与约束；识别不可改变的行为契约。',
        '设计行为保持的分步重构：目标结构、每步可独立验证的中间状态、测试与回滚策略。',
        '不在此节点修改代码。',
      ], md('重构方案', '01-refactor-plan.md'), provider),
      gate('plan_gate', '重构方案审批', ['baseline'], 'baseline',
        '确认行为不变量、分步策略与回归安全网。通过请写明同意依据；退回请指出必须调整的边界或步骤。',
        ['外部行为与不变量明确', '步骤小且每步可验证', '回归/回滚策略充分', '不混入无关功能变化'], true, true),
      agent('refactorer', '分步重构', 'builder', ['baseline', 'plan_gate'], [
        '按批准方案小步重构，始终保持现有外部行为；禁止顺手添加功能或无关格式化。',
        '持续运行相关测试，记录每一步的验证、修改范围、发现的问题和回退处理。',
      ], md('重构报告', '02-refactor.md'), provider),
      agent('tester', '并行 · 回归验证', 'tester', ['baseline', 'refactorer'], [
        '运行现有测试与关键行为检查，重点验证公共 API、错误路径、边界和兼容性；不修改实现。',
        '给出实际命令、结果、未覆盖风险与结论。',
      ], md('回归验证报告', '03-regression.md'), provider, { feedbackTo: 'refactorer' }),
      agent('reviewer', '并行 · 可维护性评审', 'reviewer', ['baseline', 'plan_gate', 'refactorer'], [
        '评估重构是否达成目标、是否过度设计/引入抽象泄漏、可读性与后续维护成本；检查行为变化风险。',
        '不修改代码；每个问题给证据和严重级别。',
      ], md('重构评审报告', '04-review.md'), provider, { feedbackTo: 'refactorer' }),
      agent('reporter', '重构交付汇总', 'reporter', ['baseline', 'tester', 'reviewer'], [
        '汇总改动前后结构、行为保持证据、评审发现和剩余技术债；明确未覆盖风险。',
      ], md('重构交付说明', '05-delivery.md'), provider),
      gate('approval', '重构验收', ['reporter'], 'refactorer',
        '确认外部行为未改变、结构确有改善且无阻塞风险；退回请指出需调整的实现。',
        ['行为保持有测试证据', '目标结构已达成且无过度设计', '评审阻塞项已处理', '残余风险已记录']),
    ],
  },
  'release-ready': {
    name: { zh: '发布就绪检查', en: 'Release readiness' },
    description: { zh: '并行[变更审计、构建与测试、安全与配置] → 发布说明与检查单 → 高危人工发布审批', en: 'Parallel[change audit, build/test, security/config] → release notes and checklist → human release approval' },
    bestFor: { zh: '发布/合并前最后检查，只读审计不修改代码', en: 'Final read-only pre-release/pre-merge audit without code changes' },
    tags: ['release', 'read-only', 'risk-gate'],
    build: (provider) => [
      agent('change_audit', '并行 · 变更与版本审计', 'release', [], [
        '只读检查当前版本/提交范围：功能变更、破坏性变更、版本号、迁移要求、未跟踪/未提交风险。',
        '不修改文件；输出事实与影响范围，未知项明确标注。',
      ], md('变更审计', '01-change-audit.md'), provider),
      agent('verifier', '并行 · 构建与测试验证', 'tester', [], [
        '只读运行项目可用的构建、测试和关键 smoke 检查；记录准确命令、退出状态、失败与未运行原因。',
        '不修改源代码或配置；不要为通过而跳过失败测试。',
      ], md('构建测试验证', '02-verification.md'), provider),
      agent('security_check', '并行 · 安全与配置检查', 'security', [], [
        '只读检查依赖风险、敏感信息暴露、危险配置、发布包内容和异常权限；不要打印真实密钥。',
        '仅报告有证据的问题与发布阻断级别，不修改文件。',
      ], md('安全配置检查', '03-security.md'), provider),
      agent('release_notes', '发布说明与检查单', 'documentarian', ['change_audit', 'verifier', 'security_check'], [
        '综合三路结果编写发布说明：变更摘要、升级/迁移步骤、验证证据、已知问题、回滚/监测建议。',
        '给出明确的 Go / Conditional / No-Go 建议；不能替人批准发布。',
      ], md('发布说明与检查单', '04-release-notes.md'), provider),
      gate('release_approval', '发布审批', ['release_notes'], 'release_notes',
        '高危门禁：确认测试、变更、安全与回滚计划后再批准发布。通过必须写明审批依据；退回请指出需重新核查或修订的内容。',
        ['构建/测试结论明确且证据可复核', '无未解决的高危安全或发布阻断项', '迁移、回滚与已知限制已记录', '发布建议与证据一致'], true, true),
    ],
  },
  'security-audit': {
    name: { zh: '安全审计', en: 'Security audit' },
    description: { zh: '并行[攻击面建模、代码安全审计、依赖与配置审计] → 风险分级与修复路线 → 高危人工处置审批', en: 'Parallel[threat model, code security audit, dependency/config audit] → severity and remediation roadmap → human risk acceptance' },
    bestFor: { zh: '只读安全评估与风险处置决策，不自动修改或利用漏洞', en: 'Read-only security assessment and risk disposition without automatic exploitation' },
    tags: ['security', 'read-only', 'risk-gate'],
    build: (provider) => [
      agent('threat_model', '并行 · 攻击面与信任边界', 'security', [], [
        '只读梳理入口、资产、信任边界、权限假设与高价值攻击面；结合架构/部署配置评估。',
        '不修改文件，不进行真实攻击或读取真实凭据；输出资产/威胁/现有缓解，标注不确定性。',
      ], md('威胁模型', '01-threat-model.md'), provider),
      agent('code_audit', '并行 · 代码安全审计', 'reviewer', [], [
        '只读检查用户输入、认证授权、注入/路径/反序列化/命令执行/敏感信息处理等高风险代码路径。',
        '不修改文件、不利用真实系统；每个发现给位置、触发条件、影响、严重级别、证据与修复建议，区分误报风险。',
      ], md('代码安全审计', '02-code-audit.md'), provider),
      agent('dependency_audit', '并行 · 依赖与配置审计', 'security', [], [
        '只读检查依赖清单/锁文件、构建发布配置、权限与敏感信息模式；可运行只读本地审计命令。',
        '不访问或输出真实密钥，不修改依赖。报告版本/配置证据、可利用前提和优先级。',
      ], md('依赖与配置审计', '03-dependency-audit.md'), provider),
      agent('risk_synthesis', '风险分级与修复路线', 'reporter', ['threat_model', 'code_audit', 'dependency_audit'], [
        '合并并校准发现：去重、验证前提、分配严重级别，明确误报/需人工确认项。',
        '给出优先修复路线、缓解与验收建议；不允许以未经证明的结论淡化高危问题。',
      ], md('安全风险报告', '04-security-report.md'), provider),
      gate('security_acceptance', '安全风险处置审批', ['risk_synthesis'], 'risk_synthesis',
        '高危门禁：确认风险分级与处置范围，明确阻断项、接受风险或要求重新评估。通过必须登记理由；退回请说明需补充的威胁/证据或调整的风险结论。',
        ['每项高危发现均有证据、影响与前提', '误报/待确认项已明确', '高风险修复或缓解优先级合理', '是否阻断发布/合入的处置清晰'], true, true),
    ],
  },
  'docs-maintenance': {
    name: { zh: '文档维护', en: 'Documentation maintenance' },
    description: { zh: '文档一致性审计 → 更新文档 → 并行准确性与可读性评审 → 汇总 → 文档验收', en: 'Docs consistency audit → update docs → parallel accuracy and readability review → synthesis → docs acceptance' },
    bestFor: { zh: 'README/API/使用指南与代码漂移、缺示例或说明不清', en: 'README/API/guides drifting from code or lacking clear examples' },
    tags: ['docs', 'parallel-review'],
    build: (provider) => [
      agent('doc_audit', '文档一致性审计', 'documentarian', [], [
        '只读对照当前代码/配置与用户文档：验证命令、参数、示例、版本和限制是否准确，找出过期/缺失/矛盾。',
        '按读者影响排序，引用具体文件与证据；不修改文件。',
      ], md('文档审计', '01-doc-audit.md'), provider),
      agent('doc_writer', '更新文档', 'documentarian', ['doc_audit'], [
        '根据审计以最小改动更新文档：使快速开始、用法、设置、限制与真实代码一致，避免宣传性空话。',
        '保持现有结构/风格，代码示例可运行或明确标注伪代码；不要修改产品代码（除非仅修正文档构建配置且说明）。',
        '记录更新文件、验证命令与仍需确认内容。',
      ], md('文档更新报告', '02-doc-update.md'), provider, { workspaceAccess: 'write' }),
      agent('accuracy_review', '并行 · 文档准确性评审', 'reviewer', ['doc_writer'], [
        '只读核对更新后的每项关键声明/命令/路径/参数与代码实现，可运行文档示例验证。',
        '不修改文件；列出不一致的证据与严重级别。',
      ], md('准确性评审', '03-accuracy-review.md'), provider, { feedbackTo: 'doc_writer' }),
      agent('readability_review', '并行 · 可读性与完整性评审', 'reviewer', ['doc_writer'], [
        '从首次使用者角度评审：目标读者、结构、术语、示例完整性、可操作性与中英一致性；不修改文件。',
        '列出阻塞理解的问题与具体改进建议，区分必须修复与可选润色。',
      ], md('可读性评审', '04-readability-review.md'), provider, { feedbackTo: 'doc_writer' }),
      agent('reporter', '文档交付汇总', 'reporter', ['accuracy_review', 'readability_review'], [
        '汇总文档变更、可验证的准确性证据、剩余问题与建议的后续维护。',
      ], md('文档交付说明', '05-delivery.md'), provider),
      gate('approval', '文档更新验收', ['reporter'], 'doc_writer',
        '确认文档与实现一致、示例可理解、关键限制未遗漏；退回请写明需修正的文档位置或内容。',
        ['命令/参数/示例与实现一致', '主要读者路径完整可操作', '限制与风险未被宣传性描述掩盖', '更新范围清楚且风格一致']),
    ],
  },
};

export const BUILTIN_TEMPLATE_IDS = Object.freeze(Object.keys(DEFINITIONS));

export function builtinTemplateSummaries() {
  return BUILTIN_TEMPLATE_IDS.map((id) => {
    const def = DEFINITIONS[id];
    const nodes = def.build('auto');
    return {
      id, builtin: true, name: { ...def.name }, description: { ...def.description }, bestFor: { ...def.bestFor },
      tags: [...def.tags], version: 1, params: [], nodeCount: nodes.length,
      gateCount: nodes.filter((node) => node.type === 'human_gate').length,
    };
  });
}

export function resolveBuiltinTemplateId(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return BUILTIN_TEMPLATE_IDS.includes(id) ? id : null;
}

export function buildBuiltinTemplateNodes(id, { provider = 'auto', includeApproval = true } = {}) {
  const def = DEFINITIONS[id];
  if (!def) throw new LoopAutoGoError(`未知工作流模板：${String(id ?? '')}`, { code: 'INVALID_TEMPLATE' });
  let nodes = structuredClone(def.build(provider));
  if (!includeApproval) nodes = stripApprovalGates(nodes);
  return nodes;
}

/** Remove human gates, rewiring consumers to the gate's upstream dependencies. */
export function stripApprovalGates(nodes) {
  const gates = new Map(nodes.filter((node) => node.type === 'human_gate').map((node) => [node.id, node]));
  if (gates.size === 0) return nodes;
  const resolve = (id, seen = new Set()) => {
    const gate = gates.get(id);
    if (!gate) return [id];
    if (seen.has(id)) return [];
    seen.add(id);
    return (gate.dependsOn ?? []).flatMap((dep) => resolve(dep, new Set(seen)));
  };
  return nodes.filter((node) => node.type !== 'human_gate').map((node) => ({
    ...node,
    dependsOn: [...new Set((node.dependsOn ?? []).flatMap((dep) => resolve(dep)))],
  }));
}
