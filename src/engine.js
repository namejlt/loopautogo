import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { JsonStore, safeJoin } from './store.js';
import {
  DEFAULT_SETTINGS, cloneSettings, defaultWorkspace, publicSettings, validateSettings, assertExistingDir, PROVIDER_IDS,
} from './settings.js';
import {
  generatePlanFromBrief, validateWorkflow, buildNodePrompt, ancestorsOf, descendantsOf, conversationToText,
  instantiateCustomTemplate, validateCustomTemplateWorkflow, normalizeTemplateParams,
} from './planner.js';
import { builtinTemplateSummaries, BUILTIN_TEMPLATE_IDS } from './templates.js';
import { AdapterRegistry, resolveProviderForNode, runAgentProvider } from './adapters/index.js';
import { runProcess } from './adapters/process.js';
import { LoopAutoGoError, abortError, timeoutError, asLoopAutoGoError } from './errors.js';
import { WorkspaceManager } from './workspace-manager.js';
import { emptyMetrics, normalizeUsage, addUsage, classifyFailure } from './budget.js';
import { parseStructuredResult, normalizeResultRoute } from './result-protocol.js';
import { PRODUCT_VERSION } from './version.js';
import { queryRunPage, cleanupEligibility, normalizeCleanupOptions, collectPending } from './history.js';
import {
  MAX_PRESETS, PRESET_ID, presetDefinition, normalizePresetFields, loadPresetRecords,
} from './presets.js';
import { runPreflight, buildFailureSummary } from './preflight.js';
import { createAuditLog } from './audit.js';
import { GitHubDelivery } from './delivery.js';

const execFileAsync = promisify(execFile);
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
const MAX_OUTPUT = 32000;
const MAX_ERROR = 8000;
const MAX_EVENTS = 1500;
const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;
const MAX_CUSTOM_TEMPLATES = 50;
const CUSTOM_TEMPLATE_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const PROVIDERS = new Set(PROVIDER_IDS);
const RERUN_CHANGE_KEYS = new Set(['instructions', 'provider', 'model', 'effort']);
const RERUN_PREVIEW_TTL_MS = 5 * 60 * 1000;

/**
 * Durable orchestration service. The same instance backs UI RPC calls and
 * model-facing tools; only the bridge exposes the two human-only methods.
 */
export class OrchestratorEngine {
  constructor({ dataDir, registry = new AdapterRegistry(), now = () => Date.now(), idFactory, deliveryRunner } = {}) {
    if (!dataDir) throw new Error('dataDir is required');
    this.store = new JsonStore(dataDir);
    this.registry = registry;
    this.workspaces = new WorkspaceManager(path.join(path.resolve(dataDir), 'worktrees'));
    this._livePersist = new Map();
    this.now = now;
    this.idFactory = idFactory ?? ((prefix) => `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`);
    this.settings = cloneSettings(DEFAULT_SETTINGS);
    this.plans = new Map();
    this.runs = new Map();
    this.customTemplates = new Map();
    this.presets = new Map();
    this._presetsFile = path.join(this.store.root, 'presets.json');
    this._rerunPreviews = new Map();
    this._cleanupPreviews = new Map();
    this.audit = createAuditLog({ dataDir: path.resolve(dataDir), now });
    this.delivery = new GitHubDelivery({ runner: deliveryRunner, now: () => new Date(this.now()).toISOString() });
    this._deliveryLocks = new Map();
    this.controllers = new Map();
    this._ticking = new Set();
    this._tickAgain = new Set();
    this._gateQueues = new Map();
    this._cancelRequested = new Set();
    this._schedulerWaiters = [];
    this._recoverAuto = [];
    this.disposed = false;
    this.ready = this._init().then(() => {
      for (const runId of this._recoverAuto.splice(0)) queueMicrotask(() => this._tick(runId));
    });
  }

  async _init() {
    await this.store.init();
    const rawSettings = await this.store.readJson(this.store.settingsFile, null);
    if (rawSettings && typeof rawSettings === 'object') {
      try {
        this.settings = validateSettings(rawSettings);
      } catch {
        this.settings = cloneSettings(DEFAULT_SETTINGS);
      }
    }
    const templateFile = await this.store.readJson(this.store.templatesFile, null);
    const storedTemplates = Array.isArray(templateFile?.templates) ? templateFile.templates : [];
    for (const record of storedTemplates) {
      if (!record || typeof record.id !== 'string' || !CUSTOM_TEMPLATE_ID.test(record.id) || BUILTIN_TEMPLATE_IDS.includes(record.id)) continue;
      if (typeof record.title !== 'string' || !record.title.trim() || typeof record.workflow !== 'object') continue;
      this.customTemplates.set(record.id, record);
    }
    for (const plan of await this.store.listJson(this.store.plansDir)) {
      if (plan && !plan.__corrupt && typeof plan.id === 'string') this.plans.set(plan.id, plan);
    }
    for (const run of await this.store.listJson(this.store.runsDir)) {
      if (!run || run.__corrupt || typeof run.id !== 'string') continue;
      this.runs.set(run.id, run);
      await this._recoverRun(run);
    }
    let presetRecords = [];
    try {
      presetRecords = loadPresetRecords(await this.store.readJson(this._presetsFile, null));
    } catch {
      presetRecords = [];
    }
    for (const record of presetRecords) this.presets.set(record.id, record);
  }

  async _recoverRun(run) {
    run.metrics ??= emptyMetrics();
    run.diagnostics ??= [];
    run.checkpoints ??= [];
    run.autoReworks ??= [];
    if (!run.workspaceInfo) run.workspaceInfo = { mode: 'shared', available: false, reason: 'legacy run' };
    let changed = false;
    const interrupted = [];
    for (const node of Object.values(run.nodes ?? {})) {
      if (node.status === 'running') {
        node.status = 'pending';
        node.interrupted = true;
        if (Array.isArray(node.history) && node.history.at(-1)?.status === 'running') {
          node.history.at(-1).status = 'interrupted';
          node.history.at(-1).endedAt = this.now();
        }
        interrupted.push(node);
        changed = true;
      }
    }
    if (interrupted.length) {
      run.events ??= [];
      run.artifactFiles = undefined;
      this._pushEvent(run, 'run/recovered', `恢复运行：${interrupted.length} 个中断节点已重新排队`, {
        data: { interruptedNodes: run.workflow?.nodes?.filter((def) => run.nodes[def.id]?.interrupted).map((def) => def.id) ?? [] },
      });
    }
    if (run.status === 'running') {
      run.status = this.settings.autoResumeInterrupted ? 'running' : 'paused';
      changed = true;
      if (this.settings.autoResumeInterrupted) this._recoverAuto.push(run.id);
      else this._pushEvent(run, 'run/recovered', '上次 Host 退出时运行尚未结束，已恢复为暂停状态；确认后可继续');
      run.updatedAt = this.now();
    }
    const defs = run.workflow?.nodes ?? [];
    if (!TERMINAL.has(run.status) && defs.length > 0 && defs.every((def) => run.nodes?.[def.id]?.status === 'succeeded')) {
      // Crash window after the last gate decision but before report generation.
      run.status = 'running';
      changed = true;
      this._recoverAuto.push(run.id);
      this._pushEvent(run, 'run/recovered', '恢复运行：所有节点已完成，补生成交付报告');
      run.updatedAt = this.now();
    }
    if (changed) await this.store.writeJson(this._runFile(run.id), run);
  }

  _runFile(id) {
    return path.join(this.store.runsDir, `${id}.json`);
  }

  _planFile(id) {
    return path.join(this.store.plansDir, `${id}.json`);
  }

  _persistRun(run) {
    return this.store.writeJson(this._runFile(run.id), run);
  }

  _persistPlan(plan) {
    return this.store.writeJson(this._planFile(plan.id), plan);
  }

  _pushEvent(run, type, message, extra = {}) {
    run.eventSeq = (run.eventSeq ?? run.events?.length ?? 0) + 1;
    const event = { seq: run.eventSeq, at: this.now(), type, message };
    if (extra.nodeId) event.nodeId = extra.nodeId;
    if (Number.isInteger(extra.attempt)) event.attempt = extra.attempt;
    if (extra.data !== undefined) event.data = extra.data;
    run.events ??= [];
    run.events.push(event);
    if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
    return event;
  }

  async flush() {
    await this.ready;
    await this.store.flush();
  }

  // ---------------------------------------------------------------------
  // Settings / providers

  async getSettings() {
    await this.ready;
    return publicSettings(this.settings);
  }

  async saveSettings(patch = {}) {
    await this.ready;
    const next = validateSettings(patch, { base: this.settings });
    this.settings = next;
    this.registry.invalidate();
    await this.store.writeJson(this.store.settingsFile, next);
    return publicSettings(next);
  }

  async detectProviders(force = false) {
    await this.ready;
    return this.registry.detectAll(this.settings, { force });
  }

  // ---------------------------------------------------------------------
  // Workflow templates (built-ins are code; custom templates are local data)

  async listTemplates() {
    await this.ready;
    const custom = [...this.customTemplates.values()]
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .map(customTemplateSummary);
    return [...builtinTemplateSummaries(), ...custom];
  }

  async getCustomTemplate(id) {
    await this.ready;
    const key = String(id ?? '').trim().toLowerCase();
    if (BUILTIN_TEMPLATE_IDS.includes(key)) {
      throw new LoopAutoGoError('内置模板由程序定义，不能作为自定义模板编辑；可复制其 JSON 后另存', { code: 'BUILTIN_TEMPLATE_READONLY', status: 409 });
    }
    const record = this.customTemplates.get(key);
    if (!record) throw new LoopAutoGoError(`找不到自定义模板：${key}`, { code: 'TEMPLATE_NOT_FOUND', status: 404 });
    return templateRecordView(record);
  }

  async saveCustomTemplate(payload = {}) {
    await this.ready;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new LoopAutoGoError('模板请求必须是对象', { code: 'INVALID_TEMPLATE' });
    }
    const title = typeof payload.title === 'string' ? payload.title.trim() : '';
    if (!title || title.length > 80) throw new LoopAutoGoError('模板名称必须为 1–80 个字符', { code: 'INVALID_TEMPLATE' });
    if (payload.description !== undefined && typeof payload.description !== 'string') {
      throw new LoopAutoGoError('模板描述必须是字符串', { code: 'INVALID_TEMPLATE' });
    }
    const description = typeof payload.description === 'string' ? payload.description.trim().slice(0, 500) : '';
    let id = payload.id === undefined || payload.id === null || String(payload.id).trim() === '' ? '' : String(payload.id).trim().toLowerCase();
    if (id) {
      if (BUILTIN_TEMPLATE_IDS.includes(id)) {
        throw new LoopAutoGoError('不能覆盖内置模板；请使用新的自定义模板 ID', { code: 'BUILTIN_TEMPLATE_READONLY', status: 409 });
      }
      if (!CUSTOM_TEMPLATE_ID.test(id)) {
        throw new LoopAutoGoError('模板 ID 只能使用 a-z、0-9、- 或 _，以字母/数字开头，最多 40 字符', { code: 'INVALID_TEMPLATE_ID' });
      }
    }
    const existing = id ? this.customTemplates.get(id) : null;
    if (!existing && this.customTemplates.size >= MAX_CUSTOM_TEMPLATES) {
      throw new LoopAutoGoError(`自定义模板数量已达上限（${MAX_CUSTOM_TEMPLATES}）`, { code: 'TEMPLATE_LIMIT', status: 409 });
    }
    if (!id) {
      do {
        id = this.idFactory('tpl').toLowerCase();
      } while (this.customTemplates.has(id) || BUILTIN_TEMPLATE_IDS.includes(id));
      if (!CUSTOM_TEMPLATE_ID.test(id)) {
        id = `tpl-${crypto.randomBytes(6).toString('hex')}`;
      }
    }
    let params = [];
    try { params = normalizeTemplateParams(payload.params ?? existing?.params ?? []); }
    catch (error) { throw new LoopAutoGoError(error?.message ?? String(error), { code: 'INVALID_TEMPLATE' }); }
    const validated = validateCustomTemplateWorkflow(payload.workflow, this.settings, params);
    const at = this.now();
    const record = {
      id, title, description, workflow: validated.workflow, params,
      version: existing ? Math.max(1, Number(existing.version) || 1) + 1 : 1,
      createdAt: existing?.createdAt ?? at, updatedAt: at,
    };
    this.customTemplates.set(id, record);
    await this._persistTemplates();
    return templateRecordView(record);
  }

  async deleteCustomTemplate(id) {
    await this.ready;
    const key = String(id ?? '').trim().toLowerCase();
    if (BUILTIN_TEMPLATE_IDS.includes(key)) {
      throw new LoopAutoGoError('内置模板不能删除', { code: 'BUILTIN_TEMPLATE_READONLY', status: 409 });
    }
    const record = this.customTemplates.get(key);
    if (!record) throw new LoopAutoGoError(`找不到自定义模板：${key}`, { code: 'TEMPLATE_NOT_FOUND', status: 404 });
    this.customTemplates.delete(key);
    await this._persistTemplates();
    return { id: key };
  }

  // ---------------------------------------------------------------------
  // Reusable presets and draft copies. Presets contain only frozen workflow
  // definitions; no run output or credentials are copied.

  async _persistPresets() {
    await this.store.writeJson(this._presetsFile, {
      version: 1,
      presets: [...this.presets.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)),
    });
  }

  async listPresets() {
    await this.ready;
    return [...this.presets.values()]
      .map((preset) => ({
        id: preset.id, title: preset.title, description: preset.description ?? '',
        createdAt: preset.createdAt, updatedAt: preset.updatedAt,
        nodeCount: preset.workflow?.nodes?.length ?? 0,
        execution: preset.workflow?.execution ?? null,
      }))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  async savePreset(payload = {}) {
    await this.ready;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new LoopAutoGoError('预设必须是对象', { code: 'INVALID_PRESET', status: 400 });
    }
    const fields = normalizePresetFields(payload);
    let raw;
    if (payload.planId !== undefined) raw = await this.getPlan(requireId(payload.planId, 'planId'));
    else if (payload.runId !== undefined) raw = (await this.getRun(requireId(payload.runId, 'runId'))).workflow;
    else raw = payload.workflow;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new LoopAutoGoError('预设需要 workflow、planId 或 runId', { code: 'INVALID_PRESET', status: 400 });
    }
    const normalized = validateWorkflow(raw, { settings: this.settings });
    const workflow = presetDefinition(normalized);
    const existing = fields.id ? this.presets.get(fields.id) : undefined;
    if (fields.id && !existing && this.presets.size >= MAX_PRESETS) {
      throw new LoopAutoGoError(`预设最多 ${MAX_PRESETS} 个`, { code: 'PRESET_LIMIT', status: 409 });
    }
    if (!existing && this.presets.size >= MAX_PRESETS) {
      throw new LoopAutoGoError(`预设最多 ${MAX_PRESETS} 个`, { code: 'PRESET_LIMIT', status: 409 });
    }
    const at = this.now();
    const id = fields.id ?? this.idFactory('preset').toLowerCase();
    if (!PRESET_ID.test(id)) throw new LoopAutoGoError('预设 id 无效', { code: 'INVALID_PRESET', status: 400 });
    const record = {
      id, title: fields.title, description: fields.description, workflow,
      createdAt: existing?.createdAt ?? at, updatedAt: at,
      source: payload.source && typeof payload.source === 'object' ? structuredClone(payload.source) : { kind: 'manual' },
    };
    this.presets.set(id, record);
    await this._persistPresets();
    return structuredClone(record);
  }

  async deletePreset(presetId) {
    await this.ready;
    const id = requireId(presetId, 'presetId');
    if (!this.presets.has(id)) throw new LoopAutoGoError(`找不到预设：${id}`, { code: 'PRESET_NOT_FOUND', status: 404 });
    this.presets.delete(id);
    await this._persistPresets();
    return { id };
  }

  async launchPreset(presetId, options = {}) {
    await this.ready;
    const id = requireId(presetId, 'presetId');
    const preset = this.presets.get(id);
    if (!preset) throw new LoopAutoGoError(`找不到预设：${id}`, { code: 'PRESET_NOT_FOUND', status: 404 });
    const workflow = validateWorkflow(structuredClone(preset.workflow), { settings: this.settings });
    assertExistingDir(workflow.workspace, '工作目录');
    const plan = await this._createPlan(workflow, { draft: true, presetId: id });
    // Presets never auto-start by default. Callers may explicitly opt in.
    if (options?.start === true) {
      const run = await this.startRun(plan.id);
      return { plan, run };
    }
    return plan;
  }

  async duplicatePlan(planId, options = {}) {
    await this.ready;
    const source = await this.getPlan(requireId(planId, 'planId'));
    const workflow = validateWorkflow(structuredClone(source), { settings: this.settings });
    assertExistingDir(workflow.workspace, '工作目录');
    return this._createPlan(workflow, {
      draft: true,
      title: typeof options?.title === 'string' && options.title.trim() ? options.title.trim() : `${source.title} 副本`,
      copiedFromPlanId: source.id,
    });
  }

  async duplicateRun(runId, options = {}) {
    await this.ready;
    const source = await this.getRun(requireId(runId, 'runId'));
    if (!source.workflow) throw new LoopAutoGoError('该运行缺少冻结的工作流定义', { code: 'INVALID_WORKFLOW', status: 409 });
    const workflow = validateWorkflow(structuredClone(source.workflow), { settings: this.settings });
    assertExistingDir(workflow.workspace, '工作目录');
    return this._createPlan(workflow, {
      draft: true,
      title: typeof options?.title === 'string' && options.title.trim() ? options.title.trim() : `${source.title} 副本`,
      copiedFromRunId: source.id,
    });
  }

  _persistTemplates() {
    return this.store.writeJson(this.store.templatesFile, {
      version: 1,
      templates: [...this.customTemplates.values()],
    });
  }

  // ---------------------------------------------------------------------
  // Plans

  async generatePlan(input = {}) {
    await this.ready;
    const conversation = conversationToText(input.conversation ?? input.messages ?? '');
    const source = {
      ...(input.source && typeof input.source === 'object' ? input.source : {}),
      kind: input.source?.kind ?? (conversation ? 'conversation' : 'brief'),
    };
    const requested = typeof input.template === 'string' && input.template.trim()
      ? input.template.trim().toLowerCase() : 'standard';
    const workspace = typeof input.workspace === 'string' && input.workspace.trim() ? input.workspace.trim() : defaultWorkspace(this.settings);
    const custom = this.customTemplates.get(requested);
    let workflow;
    if (custom) {
      workflow = instantiateCustomTemplate(custom, {
        ...input, goal: input.goal ?? '', conversation, source, workspace,
      }, this.settings);
      workflow.templateName = custom.title;
    } else {
      workflow = generatePlanFromBrief({
        ...input,
        template: requested,
        goal: input.goal ?? '',
        conversation,
        source,
        workspace,
      }, this.settings);
    }
    // Explicit plan-wide execution values are frozen with the workflow. Node
    // values take precedence at runtime, but unsupported explicit requests
    // must fail here instead of after a run has already been created.
    const execution = { ...(workflow.execution ?? {}) };
    if (typeof input.model === 'string' && input.model.trim()) execution.model = input.model.trim();
    if (typeof input.effort === 'string' && input.effort.trim()) execution.effort = input.effort.trim();
    if (Object.keys(execution).length > 0) workflow = validateWorkflow({ ...workflow, execution }, { settings: this.settings });
    this._validateWorkflowCapabilities(workflow);
    assertExistingDir(workflow.workspace, '工作目录');
    return this._createPlan(workflow);
  }

  async createPlanFromWorkflow(rawWorkflow, meta = {}) {
    await this.ready;
    if (!rawWorkflow || typeof rawWorkflow !== 'object') {
      throw new LoopAutoGoError('workflow 必须是对象', { code: 'INVALID_WORKFLOW' });
    }
    const normalized = validateWorkflow({
      ...rawWorkflow,
      workspace: typeof rawWorkflow.workspace === 'string' && rawWorkflow.workspace.trim()
        ? rawWorkflow.workspace.trim() : defaultWorkspace(this.settings),
      source: { ...(rawWorkflow.source ?? {}), ...(meta.source ?? {}), kind: rawWorkflow.source?.kind ?? meta.source?.kind ?? 'manual' },
    }, { settings: this.settings });
    this._validateWorkflowCapabilities(normalized);
    assertExistingDir(normalized.workspace, '工作目录');
    return this._createPlan(normalized);
  }

  async _createPlan(workflow, extra = {}) {
    const at = this.now();
    const planId = this.idFactory('plan');
    const plan = {
      id: planId,
      createdAt: at,
      updatedAt: at,
      ...structuredClone(workflow),
      ...(extra.draft ? { draft: true } : {}),
      ...(extra.title ? { title: extra.title.slice(0, 120) } : {}),
      ...(extra.presetId ? { presetId: extra.presetId } : {}),
      ...(extra.copiedFromPlanId ? { copiedFromPlanId: extra.copiedFromPlanId } : {}),
      ...(extra.copiedFromRunId ? { copiedFromRunId: extra.copiedFromRunId } : {}),
    };
    plan.id = planId;
    plan.createdAt = at;
    plan.updatedAt = at;
    this.plans.set(plan.id, plan);
    await this._persistPlan(plan);
    return structuredClone(plan);
  }

  async getPlan(planId) {
    await this.ready;
    const plan = this.plans.get(planId);
    if (!plan) throw new LoopAutoGoError(`找不到计划：${planId}`, { code: 'PLAN_NOT_FOUND', status: 404 });
    return structuredClone(plan);
  }

  async listPlans() {
    await this.ready;
    return [...this.plans.values()]
      .map((plan) => ({
        id: plan.id, title: plan.title, goal: plan.goal, template: plan.template,
        ...(plan.templateName ? { templateName: plan.templateName } : {}),
        workspace: plan.workspace, createdAt: plan.createdAt, updatedAt: plan.updatedAt,
        nodeCount: plan.nodes?.length ?? 0,
        source: plan.source ?? { kind: 'manual' },
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async deletePlan(planId) {
    await this.ready;
    const plan = this.plans.get(planId);
    if (!plan) throw new LoopAutoGoError(`找不到计划：${planId}`, { code: 'PLAN_NOT_FOUND', status: 404 });
    const inUse = [...this.runs.values()].some((run) => run.planId === planId && !TERMINAL.has(run.status));
    if (inUse) throw new LoopAutoGoError('该计划有正在运行的实例，不能删除', { code: 'PLAN_IN_USE', status: 409 });
    this.plans.delete(planId);
    await this.store.enqueue(() => fs.rm(this._planFile(planId), { force: true }));
    return { id: planId };
  }

  // ---------------------------------------------------------------------
  // Runs and scheduler

  async startRun(planId) {
    await this.ready;
    const plan = this.plans.get(planId);
    if (!plan) throw new LoopAutoGoError(`找不到计划：${planId}`, { code: 'PLAN_NOT_FOUND', status: 404 });
    const workflow = structuredClone({
      title: plan.title, goal: plan.goal, template: plan.template, workspace: plan.workspace,
      ...(plan.templateName ? { templateName: plan.templateName } : {}),
      source: plan.source ?? { kind: 'manual' }, conversationContext: plan.conversationContext ?? '',
      policy: plan.policy, nodes: plan.nodes, edges: plan.edges,
      ...(plan.execution ? { execution: plan.execution } : {}),
    });
    assertExistingDir(workflow.workspace, '工作目录');
    // Read-only snapshot. Warnings (dirty tree, lock files) never block a
    // legacy workflow; the snapshot lets later failures point at environment.
    const preflight = await this.runPreflightForWorkflow(workflow);
    const at = this.now();
    const run = {
      id: this.idFactory('run'),
      traceId: `lf-${crypto.createHash('sha256').update(`${this.now()}-${crypto.randomBytes(8).toString('hex')}`).digest('hex').slice(0, 12)}`,
      planId: plan.id,
      title: workflow.title,
      goal: workflow.goal,
      template: workflow.template,
      ...(workflow.templateName ? { templateName: workflow.templateName } : {}),
      workspace: workflow.workspace,
      source: workflow.source,
      conversationContext: workflow.conversationContext,
      policy: workflow.policy,
      nodes: {},
      edges: workflow.edges,
      // Keep the complete frozen workflow. Prompt construction reads goal,
      // conversationContext and policy from this snapshot, not only nodes.
      workflow,
      status: 'running',
      createdAt: at,
      updatedAt: at,
      startedAt: at,
      eventSeq: 0,
      events: [],
      artifacts: [],
      gateHistory: [],
      reworkFeedback: {},
      metrics: emptyMetrics(),
      diagnostics: [],
      preflight,
      checkpoints: [],
      autoReworks: [],
    };
    // Snapshot workspace isolation before persisting: a failed git setup is a
    // clean run failure, never a silent fallback to the user's working tree.
    try {
      await this.workspaces.prepareRun(run, run.policy?.workspaceMode ?? this.settings.workspaceMode ?? 'auto');
    } catch (error) {
      throw new LoopAutoGoError(`无法准备隔离工作区：${redactSecrets(error?.stderr || error?.message || String(error)).slice(0, 800)}`, { code: 'WORKSPACE_SETUP_FAILED', status: 409 });
    }
    for (const def of workflow.nodes) {
      run.nodes[def.id] = { status: 'pending', attempt: 0, artifacts: [], history: [] };
    }
    this.runs.set(run.id, run);
    this._pushEvent(run, 'run/created', `从计划创建运行：${run.title}`);
    this._pushEvent(run, 'run/started', '运行开始，调度器已启动');
    await this._persistRun(run);
    queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  async getRun(runId) {
    await this.ready;
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    return presentRun(run);
  }

  async listRuns() {
    await this.ready;
    return [...this.runs.values()].map((run) => runSummary(run)).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async queryRuns(options = {}) {
    await this.ready;
    return queryRunPage(this.runs.values(), options, runSummary, this.now());
  }

  deliverRun(runId, options = {}) {
    return this._deliveryOperation(runId, 'deliver', options);
  }

  refreshDelivery(runId, options = {}) {
    return this._deliveryOperation(runId, 'refresh', options);
  }

  createDeliveryIssue(runId, input = {}, options = {}) {
    return this._deliveryOperation(runId, 'issue', { ...options, input });
  }

  _deliveryOperation(runId, operation, options = {}) {
    const id = requireId(runId, 'runId');
    const previous = this._deliveryLocks.get(id) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      await this.ready;
      const run = this.runs.get(id);
      if (!run) throw new LoopAutoGoError(`找不到运行：${id}`, { code: 'RUN_NOT_FOUND', status: 404 });
      if (run.status !== 'succeeded') {
        throw new LoopAutoGoError('只有已成功的运行可以交付或刷新交付状态', { code: 'RUN_NOT_SUCCEEDED', status: 409 });
      }
      const reportPath = run.finalReport?.relativePath
        ? safeJoin(path.join(this.store.artifactsDir, run.id), run.finalReport.relativePath) : undefined;
      let next;
      if (operation === 'deliver') {
        next = await this.delivery.deliver(run, { settings: this.settings, finalReportPath: reportPath });
      } else if (operation === 'refresh') {
        next = await this.delivery.refresh(run, { settings: this.settings });
      } else {
        const input = options.input ?? {};
        next = await this.delivery.createIssue(run, {
          settings: this.settings, title: input.title, body: input.body, finalReportPath: reportPath,
        });
      }
      // Delivery is a side channel: it never changes the run's terminal status,
      // commits, artifacts or evidence. A failure only replaces run.delivery.
      run.delivery = next;
      run.updatedAt = this.now();
      this._pushEvent(run, `delivery/${operation}`, next.status === 'disabled'
        ? '交付模式为本地，未调用 GitHub CLI'
        : `交付操作 ${operation}：${next.status}${next.reason?.code ? `（${next.reason.code}）` : ''}`, {
        data: { operation, status: next.status, mode: next.mode, reason: next.reason?.code ?? null },
      });
      await this._persistRun(run);
      await this._audit(`delivery.${operation}`, {
        runId: run.id, actor: options.actor,
        details: { status: next.status, mode: next.mode, reason: next.reason?.code ?? null },
      });
      return structuredClone(next);
    });
    const tail = task.then(() => undefined, () => undefined);
    this._deliveryLocks.set(id, tail);
    tail.then(() => {
      if (this._deliveryLocks.get(id) === tail) this._deliveryLocks.delete(id);
    });
    return task;
  }

  async archiveRun(runId) {
    await this.ready;
    const run = this.runs.get(requireId(runId, 'runId'));
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    if (!run.archivedAt) {
      run.archivedAt = this.now();
      run.updatedAt = run.archivedAt;
      this._pushEvent(run, 'run/archived', '运行已归档；状态和审批不受影响');
      await this._persistRun(run);
    }
    return { ...runSummary(run), archivedAt: run.archivedAt, pinned: run.pinned === true };
  }

  async restoreRun(runId) {
    await this.ready;
    const run = this.runs.get(requireId(runId, 'runId'));
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    if (run.archivedAt) {
      delete run.archivedAt;
      run.updatedAt = this.now();
      this._pushEvent(run, 'run/restored', '运行已取消归档');
      await this._persistRun(run);
    }
    return { ...runSummary(run), archivedAt: null, pinned: run.pinned === true };
  }

  async pinRun(runId, pinned = true) {
    await this.ready;
    const run = this.runs.get(requireId(runId, 'runId'));
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    if (typeof pinned !== 'boolean') throw new LoopAutoGoError('pinned 必须是布尔值', { code: 'BAD_REQUEST' });
    if (pinned) run.pinned = true; else delete run.pinned;
    run.updatedAt = this.now();
    await this._persistRun(run);
    return { ...runSummary(run), archivedAt: run.archivedAt ?? null, pinned: run.pinned === true };
  }

  async previewNodeRerun(runId, nodeId, changes = {}) {
    await this.ready;
    const run = this.runs.get(requireId(runId, 'runId'));
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const targetId = requireId(nodeId, 'nodeId');
    const def = run.workflow?.nodes?.find((item) => item.id === targetId);
    if (!def) throw new LoopAutoGoError(`找不到节点：${targetId}`, { code: 'NODE_NOT_FOUND', status: 404 });
    this._assertRerunAllowed(run, def);
    const normalizedChanges = this._normalizeRerunChanges(changes);
    const defsById = new Map(run.workflow.nodes.map((item) => [item.id, item]));
    const resetNodeIds = [targetId, ...descendantsOf(targetId, defsById)];
    const resetSet = new Set(resetNodeIds);
    const reasons = [];
    if (def.workspaceAccess !== 'read') reasons.push('目标节点是写者，可能修改工作区');
    if (def.type === 'script') reasons.push('目标节点是脚本，可能产生外部副作用');
    if (!run.workspaceInfo?.available || run.workspaceInfo?.mode === 'shared') reasons.push('运行使用共享工作区，重跑会直接作用于原目录');
    const now = this.now();
    for (const [key, preview] of this._rerunPreviews) {
      if (preview.expiresAt <= now) this._rerunPreviews.delete(key);
    }
    const previewId = crypto.randomBytes(18).toString('base64url');
    this._rerunPreviews.set(previewId, {
      runId: run.id, nodeId: targetId, changes: normalizedChanges,
      resetNodeIds, expiresAt: now + RERUN_PREVIEW_TTL_MS,
    });
    return {
      previewId, runId: run.id, nodeId: targetId, changes: normalizedChanges,
      resetNodeIds,
      affectedNodes: resetNodeIds.map((id) => ({ id, title: defsById.get(id)?.title ?? id, type: defsById.get(id)?.type ?? 'agent' })),
      retainedNodes: run.workflow.nodes.filter((item) => !resetSet.has(item.id)).map((item) => ({ id: item.id, title: item.title })),
      invalidatedApprovals: (run.gateHistory ?? []).filter((entry) => resetSet.has(entry.gateId)).map((entry) => entry.gateId),
      writeSideEffects: { requiresConfirmation: reasons.length > 0, reasons },
      expiresAt: now + RERUN_PREVIEW_TTL_MS,
    };
  }

  _assertRerunAllowed(run, def) {
    if (def.type !== 'agent') {
      throw new LoopAutoGoError('只有 agent 节点可以重跑；人工关口和脚本节点不可重跑', { code: 'NODE_NOT_RERUNNABLE', status: 409 });
    }
    if (run.status === 'running' || this._runHasController(run.id)) {
      throw new LoopAutoGoError('运行中或仍有节点控制器在收尾，不能重跑', { code: 'RUN_ACTIVE', status: 409 });
    }
    const pending = Object.entries(run.nodes ?? {})
      .filter(([, node]) => node.status === 'waiting_approval' && node.gate?.status === 'pending')
      .map(([id]) => id);
    if (pending.length) {
      throw new LoopAutoGoError('仍有待审批关口，请先处理后再重跑；重跑不会自动通过任何审批', {
        code: 'PENDING_GATE', status: 409, details: { nodes: pending },
      });
    }
    if (run.status !== 'paused' && !TERMINAL.has(run.status)) {
      throw new LoopAutoGoError('只有已结束或已暂停的运行可以重跑节点', { code: 'RUN_NOT_RERUNNABLE', status: 409 });
    }
  }

  _normalizeRerunChanges(changes) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
      throw new LoopAutoGoError('changes 必须是对象', { code: 'INVALID_RERUN_CHANGES', status: 400 });
    }
    for (const key of Object.keys(changes)) {
      if (!RERUN_CHANGE_KEYS.has(key)) {
        throw new LoopAutoGoError(`重跑只允许修改 instructions/provider/model/effort，不支持 ${String(key).slice(0, 60)}`, {
          code: 'INVALID_RERUN_CHANGES', status: 400,
        });
      }
    }
    const out = {};
    if (Object.prototype.hasOwnProperty.call(changes, 'instructions')) {
      if (typeof changes.instructions !== 'string' || !changes.instructions.trim() || changes.instructions.trim().length > 30000) {
        throw new LoopAutoGoError('重跑 instructions 必须是 1–30000 个字符的文本', { code: 'INVALID_RERUN_CHANGES', status: 400 });
      }
      out.instructions = changes.instructions.trim();
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'provider')) {
      if (typeof changes.provider !== 'string' || !changes.provider.trim() || changes.provider.trim().length > 80) {
        throw new LoopAutoGoError('重跑 provider 无效', { code: 'INVALID_RERUN_CHANGES', status: 400 });
      }
      out.provider = changes.provider.trim();
    }
    for (const [key, max] of [['model', 160], ['effort', 40]]) {
      if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
      const value = changes[key];
      if (value === null || value === '') { out[key] = ''; continue; }
      if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
        throw new LoopAutoGoError(`重跑 ${key} 必须是 1–${max} 个字符的文本或 null`, { code: 'INVALID_RERUN_CHANGES', status: 400 });
      }
      out[key] = value.trim();
    }
    return out;
  }

  async rerunNode(runId, nodeId, changes = {}, options = {}) {
    await this.ready;
    const key = requireId(runId, 'runId');
    return this._withGateLock(key, () => this._rerunNodeLocked(key, nodeId, changes, options));
  }

  async _rerunNodeLocked(runId, nodeId, changes, options = {}) {
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const targetId = requireId(nodeId, 'nodeId');
    const def = run.workflow?.nodes?.find((item) => item.id === targetId);
    if (!def) throw new LoopAutoGoError(`找不到节点：${targetId}`, { code: 'NODE_NOT_FOUND', status: 404 });
    this._assertRerunAllowed(run, def);
    const normalizedChanges = this._normalizeRerunChanges(changes);
    const previewId = typeof options?.previewId === 'string' ? options.previewId : '';
    const preview = previewId ? this._rerunPreviews.get(previewId) : null;
    const at = this.now();
    if (!preview || preview.expiresAt <= at || preview.runId !== run.id || preview.nodeId !== targetId
      || canonicalJson(preview.changes) !== canonicalJson(normalizedChanges)) {
      throw new LoopAutoGoError('节点重跑预览已失效、已使用或与请求不一致，请重新预览', {
        code: 'RERUN_PREVIEW_INVALID', status: 409,
      });
    }
    const reasons = [];
    if (def.workspaceAccess !== 'read') reasons.push('目标节点是写者，可能修改工作区');
    if (def.type === 'script') reasons.push('目标节点是脚本，可能产生外部副作用');
    if (!run.workspaceInfo?.available || run.workspaceInfo?.mode === 'shared') reasons.push('运行使用共享工作区，重跑会直接作用于原目录');
    if (reasons.length && options?.confirmed !== true) {
      throw new LoopAutoGoError(`重跑需要显式确认：${reasons.join('；')}`, {
        code: 'RERUN_CONFIRM_REQUIRED', status: 409, details: { reasons },
      });
    }
    // All validation passed: consume the single-use preview before mutation.
    this._rerunPreviews.delete(previewId);
    const defsById = new Map(run.workflow.nodes.map((item) => [item.id, item]));
    const resetNodeIds = [targetId, ...descendantsOf(targetId, defsById)];
    const resetSet = new Set(resetNodeIds);

    // Validate the edited definition before touching workspace evidence.
    const candidate = structuredClone(run.workflow);
    const candidateTarget = candidate.nodes.find((item) => item.id === targetId);
    if (normalizedChanges.instructions !== undefined) candidateTarget.instructions = normalizedChanges.instructions;
    if (normalizedChanges.provider !== undefined) candidateTarget.provider = normalizedChanges.provider;
    for (const field of ['model', 'effort']) {
      if (normalizedChanges[field] === undefined) continue;
      if (normalizedChanges[field] === '') delete candidateTarget[field];
      else candidateTarget[field] = normalizedChanges[field];
    }
    const validated = validateWorkflow(candidate, { settings: this.settings });
    const newDef = validated.nodes.find((item) => item.id === targetId);

    // Preserve every old writer branch/worktree. Never reset or force-move it.
    for (const id of resetNodeIds) {
      const oldDef = defsById.get(id);
      if (oldDef?.workspaceAccess === 'write') {
        await this.workspaces.archiveNodeWorkspace(run, oldDef, previewId.slice(0, 18));
      }
    }

    for (const id of resetNodeIds) {
      const node = run.nodes[id];
      if (!node) continue;
      for (const artifact of run.artifacts ?? []) {
        if (artifact.nodeId === id && artifact.active !== false) {
          artifact.active = false;
          artifact.inactiveReason = 'node-rerun';
        }
      }
      if (node.status === 'waiting_approval' && node.gate?.status === 'pending') node.gate.status = 'invalidated';
      node.status = 'pending';
      this._clearNodeForReplay(node);
      node.artifacts = [];
      delete node.sessionId;
      delete node.sessionProvider;
      delete node.sessionModel;
      delete node.sessionEffort;
      if (Array.isArray(node.history)) {
        for (const entry of node.history) {
          if (entry.status === 'running' || entry.status === 'waiting_approval') entry.status = 'interrupted';
        }
      }
    }
    run.workflow.nodes = run.workflow.nodes.map((item) => (item.id === targetId ? newDef : item));
    const oldReport = run.finalReport;
    if (oldReport) {
      oldReport.active = false;
      oldReport.inactiveReason = 'node-rerun';
      delete run.finalReport;
    }
    run.status = 'running';
    delete run.endedAt;
    run.updatedAt = at;
    this._pushEvent(run, 'node/rerun_requested', `节点重跑已确认：${def.title}（将重新执行 ${resetNodeIds.length} 个节点）`, {
      nodeId: targetId, data: { resetNodeIds, changes: normalizedChanges, requiresConfirmation: reasons.length > 0, actor: normalizeActor(options.actor) },
    });
    await this._persistRun(run);
    await this._audit('node.rerun', {
      runId: run.id, actor: options.actor,
      details: { nodeId: targetId, resetNodeIds, changes: normalizedChanges, confirmed: options?.confirmed === true },
    });
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  _runHasController(runId) {
    const prefix = `${runId}\0`;
    for (const key of this.controllers.keys()) if (key.startsWith(prefix)) return true;
    return false;
  }

  async _runBytes(run) {
    let total = 0;
    const candidates = [this._runFile(run.id), path.join(this.store.artifactsDir, run.id)];
    for (const target of candidates) {
      try {
        const stat = await fs.stat(target);
        if (stat.isFile()) total += stat.size;
        else if (stat.isDirectory()) {
          for (const name of await fs.readdir(target)) {
            try {
              const child = await fs.stat(path.join(target, name));
              if (child.isFile()) total += child.size;
            } catch { /* evidence may disappear only through explicit cleanup */ }
          }
        }
      } catch { /* absent legacy artifacts are valid */ }
    }
    return total;
  }

  async previewCleanup(options = {}) {
    await this.ready;
    const at = this.now();
    const normalized = normalizeCleanupOptions(options, at);
    const candidates = [];
    let totalBytes = 0;
    for (const run of this.runs.values()) {
      const reason = cleanupEligibility(run, {
        ...normalized, hasController: this._runHasController(run.id),
      });
      if (reason) continue;
      const bytes = await this._runBytes(run);
      totalBytes += bytes;
      candidates.push({ ...runSummary(run), archivedAt: run.archivedAt ?? null, bytes });
    }
    candidates.sort((a, b) => (a.endedAt ?? a.updatedAt) - (b.endedAt ?? b.updatedAt) || a.id.localeCompare(b.id));
    const confirmToken = crypto.randomBytes(18).toString('hex');
    this._cleanupPreviews.set(confirmToken, {
      at, expiresAt: at + 5 * 60 * 1000,
      candidateIds: new Set(candidates.map((item) => item.id)), options: normalized,
    });
    this._prunePreviews(at);
    return {
      candidates, candidateIds: candidates.map((item) => item.id), totalBytes,
      confirmToken, expiresAt: at + 5 * 60 * 1000, requiresConfirmation: true,
    };
  }

  async cleanupRuns(payload = {}, options = {}) {
    await this.ready;
    const token = requireId(payload.confirmToken, 'confirmToken');
    const preview = this._cleanupPreviews.get(token);
    // A preview token is single-use even when a later candidate fails revalidation.
    this._cleanupPreviews.delete(token);
    if (!preview || preview.expiresAt < this.now()) {
      throw new LoopAutoGoError('清理预览已过期或不存在，请重新预览', { code: 'CLEANUP_TOKEN_INVALID', status: 409 });
    }
    if (!Array.isArray(payload.candidateIds)) {
      throw new LoopAutoGoError('candidateIds 必须是数组', { code: 'BAD_REQUEST' });
    }
    const requested = new Set(payload.candidateIds.map((id) => requireId(id, 'candidateId')));
    const deleted = [];
    const skipped = [];
    for (const id of requested) {
      const run = this.runs.get(id);
      if (!preview.candidateIds.has(id) || !run) { skipped.push({ id, reason: 'not-in-preview' }); continue; }
      const reason = cleanupEligibility(run, {
        ...preview.options, now: this.now(), hasController: this._runHasController(run.id),
      });
      if (reason) { skipped.push({ id, reason }); continue; }
      try {
        await this.deleteRun(id);
        deleted.push(id);
        await this._audit('run.cleanup', {
          runId: id, actor: options.actor, details: { previewId: token, olderThanDays: preview.options?.olderThanDays },
        });
      } catch (error) {
        skipped.push({ id, reason: error?.code ?? 'DELETE_FAILED' });
      }
    }
    return { deleted, skipped };
  }

  async _audit(action, { runId, actor, details } = {}) {
    const normalized = normalizeActor(actor);
    const actorLabel = normalized.kind === 'host-peer'
      ? `${normalized.principalKind}:${normalized.peerId || 'unknown'}` : normalized.kind;
    const source = normalized.source ?? (normalized.kind === 'host-peer'
      ? `dsh-host:${normalized.principalKind}` : 'local-unverified');
    await this.audit.append({
      action, actor: actorLabel.slice(0, 80), source: source.slice(0, 80),
      ...(runId ? { runId } : {}), ...(details ? { details } : {}),
    });
  }

  _prunePreviews(at) {
    for (const [token, item] of this._cleanupPreviews) if (item.expiresAt < at) this._cleanupPreviews.delete(token);
    for (const [token, item] of this._rerunPreviews) if (item.expiresAt < at) this._rerunPreviews.delete(token);
  }

  async getState(runId) {
    await this.ready;
    const detected = await this.detectProviders(false);
    const withCapabilities = (provider) => {
      const config = this.settings.providers?.[provider.id] ?? {};
      try {
        const capabilities = this.registry.capabilitiesFor(provider.id, config);
        return { ...provider, ...(capabilities ? { capabilities: structuredClone(capabilities) } : {}) };
      } catch (error) {
        // An extension may be registered without a readable capability shape.
        // Keep the provider discoverable, but never invent models/efforts.
        return {
          ...provider,
          capabilityWarning: redactSecrets(error?.message ?? String(error)).slice(0, 300),
        };
      }
    };
    const providers = detected.map(withCapabilities);
    // detectAll covers the built-in CLIs. Trusted in-process adapters are
    // registered separately and should be selectable in the UI as well.
    for (const [id, custom] of this.registry.providers ?? []) {
      if (providers.some((provider) => provider.id === id)) continue;
      providers.push(withCapabilities({
        id, label: custom.label ?? id, custom: true, installed: true, enabled: true,
        available: true, version: '', path: '', source: 'extension', reason: '',
      }));
    }
    const [plans, runs, templates] = await Promise.all([this.listPlans(), this.listRuns(), this.listTemplates()]);
    let run = null;
    if (runId) {
      const found = this.runs.get(runId);
      if (!found) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
      run = presentRun(found);
    }
    return {
      settings: publicSettings(this.settings),
      providers,
      plans,
      templates,
      runs,
      run,
      suggestedWorkspace: defaultWorkspace(this.settings),
      pendingGates: collectPendingGates(this.runs.values()),
      metrics: this.getMetrics(),
      serverTime: this.now(),
    };
  }

  async preflightPlan(planId) {
    await this.ready;
    const plan = this.plans.get(requireId(planId, 'planId'));
    if (!plan) throw new LoopAutoGoError(`找不到计划：${planId}`, { code: 'PLAN_NOT_FOUND', status: 404 });
    return this.runPreflightForWorkflow({
      title: plan.title, goal: plan.goal, template: plan.template, workspace: plan.workspace,
      policy: plan.policy, nodes: plan.nodes, edges: plan.edges,
      ...(plan.execution ? { execution: plan.execution } : {}),
    });
  }

  async runPreflightForWorkflow(workflow) {
    return runPreflight({
      workspace: workflow.workspace, workflow, settings: this.settings,
      registry: this.registry, now: this.now,
    });
  }

  async control(runId, op) {
    await this.ready;
    if (!['pause', 'resume', 'cancel', 'retry'].includes(op)) {
      throw new LoopAutoGoError(`未知控制操作：${op}`, { code: 'INVALID_OPERATION' });
    }
    if (op === 'cancel') {
      let entries = [];
      let snapshot;
      // State transition and gate decisions share one per-run critical section.
      // Process termination is awaited after releasing it, so a controller that
      // is itself queued behind cancel can finish without deadlocking.
      this._cancelRequested.add(runId);
      try {
        snapshot = await this._withGateLock(runId, async () => {
          const run = this.runs.get(runId);
          if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
          entries = this._controllerEntries(run.id);
          return this._cancelLocked(run);
        });
      } finally {
        this._cancelRequested.delete(runId);
      }
      for (const entry of entries) entry.controller.abort(abortError('用户取消了运行'));
      this._wakeWaitingRuns(runId);
      if (entries.length) {
        // Keep ownership until the tree is confirmed closed. taskkill can take
        // noticeably longer under CPU pressure; deleting/retrying early would
        // race the previous process and artifact directory.
        const settled = await this._awaitControllerEntries(entries, 10000);
        if (!settled) {
          await this._withGateLock(runId, async () => {
            const run = this.runs.get(runId);
            if (!run) return;
            this._pushEvent(run, 'log', '取消信号已发出，但仍有子进程尚未确认退出；请等待其结束后再重试或删除');
            await this._persistRun(run);
          }).catch(() => {});
        }
      }
      return snapshot;
    }
    return this._withGateLock(runId, async () => {
      const run = this.runs.get(runId);
      if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
      if (op === 'pause') return this._pause(run);
      if (op === 'resume') return this._resume(run);
      return this._retryRun(run);
    });
  }

  async createCheckpoint(runId, label = 'manual') {
    await this.ready;
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    if (TERMINAL.has(run.status)) throw new LoopAutoGoError('运行已结束，不能再创建检查点', { code: 'RUN_ENDED', status: 409 });
    const checkpoint = await this.workspaces.checkpoint(run, label);
    run.checkpoints ??= [];
    run.checkpoints.push(checkpoint);
    await this._persistRun(run);
    return checkpoint;
  }

  async getDiagnostics(runId) {
    await this.ready;
    if (!runId) {
      const providers = await this.detectProviders(false);
      const payload = {
        generatedAt: this.now(), product: 'loopautogo', version: PRODUCT_VERSION,
        metrics: this.getMetrics(),
        providers: providers.map((item) => ({ id: item.id, installed: item.installed, enabled: item.enabled, available: item.available, version: item.version, source: item.source, reason: item.reason })),
        settings: {
          defaultProvider: this.settings.defaultProvider, maxParallel: this.settings.maxParallel,
          nodeTimeoutSec: this.settings.nodeTimeoutSec, maxAttempts: this.settings.maxAttempts,
          workspaceMode: this.settings.workspaceMode, idleTimeoutSec: this.settings.idleTimeoutSec,
          autoReworkMax: this.settings.autoReworkMax, maxTokensPerRun: this.settings.maxTokensPerRun,
          allowScriptNodes: this.settings.allowScriptNodes, autoResumeInterrupted: this.settings.autoResumeInterrupted,
        },
        recentRuns: [...this.runs.values()].slice(-5).map((run) => ({
          id: run.id, status: run.status, updatedAt: run.updatedAt, traceId: run.traceId ?? run.id,
        })),
      };
      return JSON.parse(redactSecrets(JSON.stringify(payload)));
    }
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const payload = {
      generatedAt: this.now(), product: 'loopautogo', version: PRODUCT_VERSION, traceId: run.traceId ?? run.id,
      runId: run.id, title: run.title, status: run.status, template: run.template,
      metrics: run.metrics ?? emptyMetrics(), diagnostics: (run.diagnostics ?? []).slice(-80),
      workspace: run.workspaceInfo ?? { mode: 'shared', available: false }, checkpoints: run.checkpoints ?? [],
      autoReworks: run.autoReworks ?? [],
      nodes: Object.entries(run.nodes).map(([id, node]) => ({
        id, status: node.status, attempt: node.attempt, provider: node.provider, sessionId: node.sessionId ?? null,
        checkpoint: node.checkpoint ? { commit: node.checkpoint.commit, branch: node.checkpoint.branch, merged: node.checkpoint.merged } : null,
        error: node.error ?? node.lastError ?? null,
      })),
      artifacts: (run.artifacts ?? []).filter((item) => item.active !== false).map((item) => ({ id: item.id, kind: item.kind, name: item.name, size: item.size })),
    };
    // Operators may copy this snapshot into an issue: redact likely secrets
    // and never include process environment, prompts or raw credentials.
    return JSON.parse(redactSecrets(JSON.stringify(payload)));
  }

  getMetrics() {
    const runs = [...this.runs.values()];
    const count = (status) => runs.filter((run) => run.status === status).length;
    const succeeded = count('succeeded'), failed = count('failed'), cancelled = count('cancelled');
    const terminal = succeeded + failed + cancelled;
    const durations = runs.filter((run) => ['succeeded', 'failed', 'cancelled'].includes(run.status) && run.startedAt && run.endedAt)
      .map((run) => Math.max(0, run.endedAt - run.startedAt));
    const sum = (pick) => runs.reduce((total, run) => total + pick(run), 0);
    return {
      total: runs.length, succeeded, failed, cancelled,
      successRate: terminal ? succeeded / terminal : 0,
      avgDurationMs: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : 0,
      totalTokens: sum((run) => run.metrics?.tokens?.total ?? 0),
      inputTokens: sum((run) => run.metrics?.tokens?.input ?? 0),
      outputTokens: sum((run) => run.metrics?.tokens?.output ?? 0),
      totalRetries: sum((run) => run.metrics?.retries ?? 0),
      manualReworks: sum((run) => run.metrics?.reworks ?? 0),
      autoReworks: sum((run) => run.autoReworks?.length ?? 0),
      budgetPauses: runs.filter((run) => run.budgetExceeded || run.budgetPaused).length,
    };
  }

  async _pause(run) {
    if (!['running', 'waiting_approval'].includes(run.status)) {
      throw new LoopAutoGoError('只有运行中或等待审核的运行可以暂停', { code: 'INVALID_STATE', status: 409 });
    }
    run.status = 'paused';
    this._pushEvent(run, 'run/paused', '运行已暂停调度；在途节点会完成当前尝试，不会启动新节点');
    run.updatedAt = this.now();
    await this._persistRun(run);
    return structuredClone(run);
  }

  async _resume(run) {
    if (run.status !== 'paused') {
      throw new LoopAutoGoError('只有已暂停的运行可以继续', { code: 'INVALID_STATE', status: 409 });
    }
    run.status = 'running';
    if (run.budgetExceeded) run.budgetOverride = true;
    this._pushEvent(run, 'run/resumed', '运行已继续');
    run.updatedAt = this.now();
    await this._persistRun(run);
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  async _cancelLocked(run) {
    if (TERMINAL.has(run.status)) {
      throw new LoopAutoGoError('运行已经结束，不能取消', { code: 'INVALID_STATE', status: 409 });
    }
    const at = this.now();
    for (const [nodeId, node] of Object.entries(run.nodes)) {
      if (['pending', 'running', 'waiting_approval'].includes(node.status)) {
        node.status = 'cancelled';
        node.endedAt = at;
        if (node.history?.at(-1)?.status === 'running') node.history.at(-1).status = 'cancelled';
        if (node.gate?.status === 'pending') {
          node.gate.status = 'cancelled';
          node.gate.decidedAt = at;
        }
      }
    }
    run.status = 'cancelled';
    run.endedAt = at;
    run.updatedAt = at;
    this._pushEvent(run, 'run/cancelled', '用户取消了运行；在途子进程已收到终止信号');
    await this._persistRun(run);
    return structuredClone(run);
  }

  async _retryRun(run) {
    if (!['failed', 'cancelled'].includes(run.status)) {
      throw new LoopAutoGoError('只有失败或已取消的运行可以重试', { code: 'INVALID_STATE', status: 409 });
    }
    if (this._controllerEntries(run.id).length) {
      throw new LoopAutoGoError('上一轮的子进程仍在退出，请稍后再重试', { code: 'RUN_STOPPING', status: 409 });
    }
    for (const [nodeId, node] of Object.entries(run.nodes)) {
      if (node.status === 'failed' || node.status === 'cancelled' || node.status === 'skipped') {
        this._deactivateNodeArtifacts(run, nodeId);
        node.artifacts = [];
        if (node.status === 'skipped') {
          // A skipped history entry describes a routing decision, not an
          // execution. Drop it so a re-evaluation does not duplicate it.
          node.history = (node.history ?? []).filter((entry) => entry.status !== 'skipped');
        }
        node.status = 'pending';
        this._clearNodeForReplay(node);
      }
    }
    run.status = 'running';
    delete run.endedAt;
    run.updatedAt = this.now();
    this._pushEvent(run, 'run/resumed', '重试运行：失败或取消的节点已重新排队');
    await this._persistRun(run);
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  _controllerEntries(runId, nodeIds = null) {
    const prefix = `${runId}\u0000`;
    const entries = [];
    for (const [key, entry] of this.controllers) {
      if (!key.startsWith(prefix)) continue;
      if (nodeIds && !nodeIds.has(entry.nodeId)) continue;
      entries.push(entry);
    }
    return entries;
  }

  async _awaitControllerEntries(entries, timeoutMs = 7000) {
    if (!entries.length) return true;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    const result = await Promise.race([Promise.all(entries.map((entry) => entry.done)).then(() => true), timeout]);
    clearTimeout(timer);
    return result === true;
  }

  _clearNodeForReplay(node) {
    delete node.startedAt;
    delete node.endedAt;
    delete node.durationMs;
    delete node.output;
    delete node.stderr;
    delete node.error;
    delete node.lastError;
    delete node.errorCode;
    delete node.exitCode;
    delete node.model;
    delete node.usage;
    delete node.tokenUsage;
    delete node.checkpoint;
    delete node.structuredResult;
    delete node.result;
    delete node.route;
    delete node.liveLog;
    delete node.liveOutput;
    delete node.liveStderr;
    delete node.lastActivityAt;
    delete node.heartbeatAt;
    delete node.gate;
    delete node.prompt;
    delete node.structuredResult;
    delete node.route;
    delete node.metrics;
    delete node.liveOutput;
    delete node.liveStderr;
    delete node.workspace;
    delete node.reason;
    delete node.interrupted;
    delete node.errorCode;
    delete node.requested;
    delete node.applied;
    delete node.degradation;
    delete node.effort;
  }

  async _tick(runId) {
    if (this.disposed) return;
    if (this._ticking.has(runId)) {
      this._tickAgain.add(runId);
      return;
    }
    this._ticking.add(runId);
    try {
      const run = this.runs.get(runId);
      if (!run) return;
      if (!TERMINAL.has(run.status) && run.status !== 'paused' && !this._cancelRequested.has(runId)) {
        const maxTokens = Number(run.policy?.maxTokensPerRun ?? this.settings.maxTokensPerRun ?? 0);
        const usedTokens = Number(run.metrics?.tokens?.total ?? 0);
        const budgetStopped = maxTokens > 0 && usedTokens >= maxTokens && run.budgetOverride !== true;
        this._resolveConditional(run);
        const ready = this._readyNodes(run);
        for (const def of ready) {
          if (def.type === 'human_gate') this._openGate(run, def);
        }
        // Budget gates only automatic work. Human gates still open so a run
        // that has reached approval is never hidden behind a budget pause;
        // if the approved gate unlocks more automatic work, that is paused.
        const autoReady = ready.filter((def) => def.type !== 'human_gate'
          && run.nodes[def.id]?.status === 'pending');
        const active = Object.values(run.nodes).filter((node) => node.status === 'running').length;
        if (budgetStopped && active === 0 && autoReady.length > 0) {
          const at = this.now();
          run.status = 'paused';
          run.budgetExceeded = true;
          run.updatedAt = at;
          run.diagnostics ??= [];
          run.diagnostics.push({ at, kind: 'budget', code: 'BUDGET_EXCEEDED', message: `Token 预算已用尽：${usedTokens}/${maxTokens}（估算与供应商用量合计）。`, willRetry: false });
          this._pushEvent(run, 'budget/paused', `Token 预算已用尽：${usedTokens}/${maxTokens}；暂停调度，用户可继续并覆盖预算标记`);
          await this._persistRun(run);
          return;
        }
        // One central synchronous drain chooses the next eligible run after
        // the last run that received a slot. Per-run ticks must not reserve a
        // newly released slot for themselves before a waiting run is offered it.
        this._drainGlobalSlots();
      }
      await this._refreshStatus(run);
      await this._persistRun(run);
    } catch (error) {
      const run = this.runs.get(runId);
      if (run && run.status === 'paused') {
        // A transient scheduler/persistence error while the user paused must
        // not silently turn the paused run into a failed one.
        this._pushEvent(run, 'log', `调度器异常（暂停状态保持）：${redactSecrets(error?.message ?? String(error)).slice(0, 1000)}`);
        await this._persistRun(run).catch(() => {});
      } else if (run && !TERMINAL.has(run.status)) {
        run.status = 'failed';
        run.endedAt = this.now();
        run.updatedAt = run.endedAt;
        this._pushEvent(run, 'run/failed', `调度器内部错误：${redactSecrets(error?.message ?? String(error)).slice(0, 1000)}`);
        await this._persistRun(run).catch(() => {});
      }
    } finally {
      this._ticking.delete(runId);
      if (this._tickAgain.delete(runId) && !this.disposed) queueMicrotask(() => this._tick(runId));
    }
  }

  /**
   * Fill released global slots from a first-come, first-served queue of runs
   * with ready automatic work. A run joins the tail when first observed as
   * eligible and leaves when granted one slot; if it is still eligible after
   * that grant it rejoins the tail, so older zero-grant waiters go first.
   * New arrivals join behind already queued runs and cannot bypass them.
   * The queue is process-local and is rebuilt by dropping runs that pause,
   * finish, exceed their budget or lose local headroom. Selection and launch
   * are synchronous, so concurrent ticks cannot overwrite one another's grant.
   * A lone eligible run may use all remaining slots up to its local cap.
   */
  _drainGlobalSlots() {
    if (this.disposed) return;
    const globalCap = Math.max(1, Number(this.settings.maxParallel) || 2);
    let globalActive = 0;
    for (const run of this.runs.values()) {
      globalActive += Object.values(run.nodes ?? {}).filter((node) => node.status === 'running').length;
    }
    const gateRuns = new Set();
    const collectEligible = () => {
      const eligible = new Map();
      for (const run of this.runs.values()) {
        if (TERMINAL.has(run.status) || run.status === 'paused' || this._cancelRequested.has(run.id)) continue;
        const maxTokens = Number(run.policy?.maxTokensPerRun ?? this.settings.maxTokensPerRun ?? 0);
        const usedTokens = Number(run.metrics?.tokens?.total ?? 0);
        if (maxTokens > 0 && usedTokens >= maxTokens && run.budgetOverride !== true) continue;
        // Another run's tick may be the first to observe newly-ready work.
        // Resolve routing and open gates with the same rules as its own tick.
        this._resolveConditional(run);
        const ready = this._readyNodes(run);
        for (const def of ready) {
          if (def.type === 'human_gate') {
            this._openGate(run, def);
            gateRuns.add(run.id);
          }
        }
        const autoReady = ready.filter((def) => def.type !== 'human_gate'
          && run.nodes[def.id]?.status === 'pending');
        if (!autoReady.length) continue;
        const localHeadroom = Math.max(1, Math.min(globalCap, Number(run.policy?.maxParallel) || globalCap))
          - Object.values(run.nodes).filter((node) => node.status === 'running').length;
        if (localHeadroom <= 0) continue;
        eligible.set(run.id, { run, def: autoReady[0] });
      }
      return eligible;
    };
    const syncWaiters = (eligible) => {
      const next = [];
      const seen = new Set();
      // Retain the age order of runs that already queued and are still
      // eligible; append only genuinely new arrivals (or a requeued grantee).
      for (const id of this._schedulerWaiters) {
        if (eligible.has(id) && !seen.has(id)) {
          next.push(id);
          seen.add(id);
        }
      }
      for (const id of eligible.keys()) {
        if (!seen.has(id)) {
          next.push(id);
          seen.add(id);
        }
      }
      this._schedulerWaiters = next;
    };

    // Observe waiters even while every global slot is busy. This records
    // arrival before a later run starts, so newcomers cannot jump the queue.
    let eligible = collectEligible();
    syncWaiters(eligible);
    let attempts = 0;
    while (globalActive < globalCap && eligible.size) {
      // Each successful grant consumes a running slot or local headroom. The
      // guard makes a future regression fail safe rather than spin forever.
      attempts += 1;
      if (attempts > Math.max(8, this.runs.size * 4 + globalCap)) break;
      const id = this._schedulerWaiters.shift();
      const chosen = eligible.get(id);
      if (!chosen) break;
      this._startNode(chosen.run, chosen.def);
      globalActive += 1;
      eligible = collectEligible();
      syncWaiters(eligible);
    }
    // A gate opened while checking another run's work must be persisted and
    // announced to its own scheduler pass, exactly as if that run had ticked.
    for (const id of gateRuns) {
      if (!this.disposed) queueMicrotask(() => this._tick(id));
    }
  }

  _readyNodes(run) {
    const defs = run.workflow?.nodes ?? [];
    return defs.filter((def) => {
      const node = run.nodes[def.id];
      if (node?.status !== 'pending') return false;
      const deps = def.dependsOn ?? [];
      if (deps.length === 0) return true;
      const rule = def.joinRule ?? run.policy?.joinRule ?? run.workflow?.policy?.joinRule ?? 'all_success';
      const statuses = deps.map((dep) => run.nodes[dep]?.status);
      if (rule === 'none_failed_min_one_success') {
        return statuses.every((status) => status === 'succeeded' || status === 'skipped')
          && statuses.some((status) => status === 'succeeded');
      }
      return statuses.every((status) => status === 'succeeded');
    });
  }

  /** Mark a branch skipped only after all of its predecessors have settled. */
  _resolveConditional(run) {
    if (!(run.workflow?.edges ?? []).some((edge) => edge.when != null || edge.default === true || edge.joinRule)) {
      // joinRule may live on the workflow policy even without conditional edges.
      if ((run.policy?.joinRule ?? run.workflow?.policy?.joinRule ?? 'all_success') === 'all_success') return;
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const def of run.workflow?.nodes ?? []) {
        const node = run.nodes[def.id];
        if (!node || node.status !== 'pending') continue;
        const deps = def.dependsOn ?? [];
        if (!deps.length) continue;
        const statuses = deps.map((dep) => run.nodes[dep]?.status);
        if (statuses.some((status) => ['running', 'waiting_approval', 'pending'].includes(status))) continue;
        let inactive = false;
        let hasActiveSucceeded = false;
        for (const dep of deps) {
          const source = run.nodes[dep];
          if (source?.status === 'skipped') { inactive = true; continue; }
          const incoming = (run.workflow.edges ?? []).filter((edge) => edge.from === dep && edge.to === def.id);
          if (!incoming.length) {
            if (source?.status === 'succeeded') hasActiveSucceeded = true;
            continue;
          }
          const active = incoming.some((edge) => this._edgeActive(run, edge, source));
          if (!active) inactive = true;
          else if (source?.status === 'succeeded') hasActiveSucceeded = true;
        }
        const rule = def.joinRule ?? run.policy?.joinRule ?? run.workflow?.policy?.joinRule ?? 'all_success';
        const allowPartial = rule === 'none_failed_min_one_success'
          && hasActiveSucceeded && !statuses.includes('failed') && !statuses.includes('cancelled');
        if (inactive && !allowPartial) {
          const at = this.now();
          node.status = 'skipped';
          node.startedAt = at;
          node.endedAt = at;
          node.durationMs = 0;
          node.reason = 'conditional_route_not_selected';
          node.history ??= [];
          node.history.push({ attempt: node.attempt ?? 0, status: 'skipped', startedAt: at, endedAt: at, durationMs: 0 });
          run.updatedAt = at;
          this._pushEvent(run, 'node/skipped', `条件路由未选中，跳过：${def.title}`, { nodeId: def.id, attempt: node.attempt ?? 0 });
          changed = true;
        }
      }
    }
  }

  _edgeActive(run, edge, sourceNode) {
    const route = normalizeResultRoute(sourceNode?.route ?? sourceNode?.structuredResult?.route ?? []);
    const conditional = edge.when !== undefined && edge.when !== null;
    const labels = normalizeResultRoute(conditional ? (edge.when.route ?? edge.when) : []);
    if (conditional && labels.some((label) => route.includes(label))) return true;
    if (edge.default === true) {
      // A default branch runs only when none of the source's conditional
      // branches matched the emitted route labels.
      const outgoing = (run.workflow?.edges ?? []).filter((candidate) => candidate.from === edge.from
        && candidate.when !== undefined && candidate.when !== null);
      const anyMatched = outgoing.some((candidate) => {
        const candidateLabels = normalizeResultRoute(candidate.when.route ?? candidate.when);
        return candidateLabels.some((label) => route.includes(label));
      });
      return !anyMatched;
    }
    if (!conditional) return true;
    return false;
  }

  _openGate(run, def) {
    const node = run.nodes[def.id];
    const at = this.now();
    node.attempt = (node.attempt ?? 0) + 1;
    node.status = 'waiting_approval';
    node.startedAt = at;
    delete node.endedAt;
    node.gate = { status: 'pending', createdAt: at, attempt: node.attempt };
    node.history ??= [];
    node.history.push({ attempt: node.attempt, status: 'waiting_approval', startedAt: at });
    run.updatedAt = at;
    this._pushEvent(run, 'gate/waiting', `等待人工审核：${def.title}`, { nodeId: def.id, attempt: node.attempt });
  }

  /** Effective execution: node > frozen workflow.execution > settings > adapter default. */
  _resolveNodeExecution(run, def) {
    const execution = run.workflow?.execution ?? {};
    const explicit = (value) => (typeof value === 'string' && value && value !== 'auto' ? value : undefined);
    const provider = explicit(def.provider) ?? explicit(execution.provider)
      ?? explicit(this.settings.defaultProvider) ?? 'auto';
    return {
      provider,
      ...(def.model !== undefined ? { model: def.model } : execution.model !== undefined ? { model: execution.model } : {}),
      ...(def.effort !== undefined ? { effort: def.effort } : execution.effort !== undefined ? { effort: execution.effort } : {}),
    };
  }

  _sessionMatches(node, provider, requested) {
    if (node.sessionProvider !== provider) return false;
    const model = requested.model ?? '';
    const effort = requested.effort ?? '';
    // Legacy sessions have no recorded model/effort. They may resume only
    // when the caller has not requested a different execution profile.
    if ((node.sessionModel ?? '') !== model && (node.sessionModel !== undefined || model !== '')) return false;
    if ((node.sessionEffort ?? '') !== effort && (node.sessionEffort !== undefined || effort !== '')) return false;
    return true;
  }

  _assertExplicitCapabilities(provider, requested) {
    const config = this.settings.providers?.[provider] ?? {};
    const model = requested.model;
    const effort = requested.effort;
    const explicitModel = model !== undefined && model !== '' && model !== config.model;
    const explicitEffort = effort !== undefined && effort !== '' && effort !== config.effort;
    if (!explicitModel && !explicitEffort) return;
    let capabilities;
    try {
      capabilities = typeof this.registry.capabilitiesFor === 'function'
        ? this.registry.capabilitiesFor(provider, config) : null;
    } catch (error) {
      if (error?.code === 'UNKNOWN_PROVIDER') throw error;
      capabilities = null;
    }
    if (!capabilities) return;
    if (explicitModel) {
      const models = capabilities.models ?? {};
      const allowed = models.kind === 'freeform' ? (model.length > 0 && model.length <= 160)
        : Array.isArray(models.values) && models.values.includes(model);
      if (capabilities.supportsModel === false || !allowed) {
        throw new LoopAutoGoError(`执行器 ${provider} 不支持显式模型「${String(model).slice(0, 160)}」`, {
          code: 'MODEL_UNSUPPORTED', status: 400, details: { provider, model },
        });
      }
    }
    if (explicitEffort) {
      const efforts = capabilities.efforts ?? {};
      const allowed = capabilities.supportsEffort === true
        && (efforts.kind === 'freeform' || !Array.isArray(efforts.values) || efforts.values.length === 0
          || efforts.values.includes(effort));
      if (!allowed) {
        throw new LoopAutoGoError(`执行器 ${provider} 不支持显式推理强度「${String(effort).slice(0, 40)}」`, {
          code: 'EFFORT_UNSUPPORTED', status: 400, details: { provider, effort },
        });
      }
    }
  }

  _validateWorkflowCapabilities(workflow) {
    const execution = workflow.execution ?? {};
    const explicit = (value) => (typeof value === 'string' && value && value !== 'auto' ? value : undefined);
    for (const node of workflow.nodes ?? []) {
      if (node.type !== 'agent') continue;
      const provider = explicit(node.provider) ?? explicit(execution.provider)
        ?? explicit(this.settings.defaultProvider) ?? 'auto';
      if (provider === 'auto') continue;
      this._assertExplicitCapabilities(provider, {
        model: node.model ?? execution.model,
        effort: node.effort ?? execution.effort,
      });
    }
  }

  _appendAttempt(run, def, node, attempt, details) {
    node.attempts ??= [];
    const startedAt = details.startedAt ?? node.startedAt;
    const endedAt = details.endedAt ?? this.now();
    const record = {
      attempt, status: details.status, startedAt, endedAt,
      durationMs: Math.max(0, endedAt - (startedAt ?? endedAt)),
      provider: node.provider ?? '', model: node.model ?? '', effort: node.effort ?? '',
      requested: node.requested ? structuredClone(node.requested) : undefined,
      applied: node.applied ? structuredClone(node.applied) : undefined,
      degradation: Array.isArray(node.degradation) ? structuredClone(node.degradation) : [],
      artifactIds: (run.artifacts ?? []).filter((artifact) => artifact.nodeId === def.id && artifact.attempt === attempt).map((artifact) => artifact.id),
      ...(details.exitCode !== undefined ? { exitCode: details.exitCode } : {}),
      ...(details.error ? { error: details.error } : {}),
      ...(details.evidence ? { evidence: details.evidence } : {}),
    };
    const index = node.attempts.findIndex((item) => item.attempt === attempt);
    if (index >= 0) node.attempts[index] = record; else node.attempts.push(record);
    if (node.attempts.length > 100) node.attempts.splice(0, node.attempts.length - 100);
  }

  _startNode(run, def) {
    const node = run.nodes[def.id];
    const at = this.now();
    this._deactivateNodeArtifacts(run, def.id);
    node.attempt = (node.attempt ?? 0) + 1;
    node.status = 'running';
    node.startedAt = at;
    delete node.endedAt;
    delete node.durationMs;
    delete node.error;
    delete node.lastError;
    delete node.output;
    delete node.stderr;
    delete node.exitCode;
    delete node.model;
    delete node.usage;
    delete node.tokenUsage;
    delete node.checkpoint;
    delete node.structuredResult;
    delete node.result;
    delete node.route;
    delete node.liveLog;
    delete node.liveOutput;
    delete node.liveStderr;
    delete node.lastActivityAt;
    delete node.heartbeatAt;
    delete node.interrupted;
    delete node.applied;
    delete node.degradation;
    node.artifacts = [];
    node.provider = def.type === 'script' ? 'script' : def.provider ?? 'auto';
    const requested = this._resolveNodeExecution(run, def);
    node.requested = { provider: requested.provider, model: requested.model ?? '', effort: requested.effort ?? '' };
    node.effort = requested.effort ?? '';
    node.history ??= [];
    node.history.push({ attempt: node.attempt, status: 'running', provider: node.provider, startedAt: at });
    run.updatedAt = at;
    this._pushEvent(run, 'node/started', `开始${node.attempt > 1 ? `第 ${node.attempt} 次尝试` : '执行'}：${def.title}`, {
      nodeId: def.id, attempt: node.attempt,
    });
    void this._executeNode(run.id, def.id, node.attempt).catch((error) => {
      this._handleUncaughtNodeError(run.id, def.id, error);
    });
  }

  _handleUncaughtNodeError(runId, nodeId, error) {
    const run = this.runs.get(runId);
    if (!run) return;
    const message = redactSecrets(error?.message ?? String(error)).slice(0, 1200);
    this._pushEvent(run, 'log', `节点执行链异常（${nodeId}）：${message}`);
    if (!TERMINAL.has(run.status) && run.status !== 'paused') {
      run.status = 'failed';
      run.endedAt = this.now();
      run.updatedAt = run.endedAt;
      this._pushEvent(run, 'run/failed', '节点执行链出现未处理异常，运行已标记失败');
      this._persistRun(run).catch(() => {});
    }
  }

  async _refreshStatus(run) {
    if (TERMINAL.has(run.status)) return;
    // Pause freezes terminal settlement too. A node finishing its in-flight
    // attempt while paused stays succeeded, but the run remains paused until
    // the user explicitly resumes; only then may it finalize.
    if (run.status === 'paused') return;
    const nodes = Object.values(run.nodes);
    const allCompleted = nodes.length > 0 && nodes.every((node) => node.status === 'succeeded' || node.status === 'skipped');
    if (allCompleted) {
      await this._finalizeRun(run);
      return;
    }
    const anyRunning = nodes.some((node) => node.status === 'running');
    const anyFailed = nodes.some((node) => node.status === 'failed');
    const anyWaiting = nodes.some((node) => node.status === 'waiting_approval');
    const anyPending = nodes.some((node) => node.status === 'pending');
    let next = 'running';
    if (anyRunning) next = 'running';
    else if (anyFailed) next = 'failed';
    else if (anyWaiting) next = 'waiting_approval';
    else if (anyPending) next = 'running';
    if (next !== run.status) {
      const previous = run.status;
      run.status = next;
      if (next === 'failed') {
        run.endedAt = this.now();
        this._pushEvent(run, 'run/failed', '运行失败：存在未成功的节点。修复原因后可在界面重试');
      } else if (next === 'waiting_approval') {
        this._pushEvent(run, 'gate/waiting', '所有可自动执行的节点已结束，等待人工审核');
      } else if (previous === 'waiting_approval') {
        run.updatedAt = this.now();
      }
    }
    run.updatedAt = this.now();
  }

  async _executeNode(runId, nodeId, attempt) {
    const run = this.runs.get(runId);
    if (!run) return;
    const def = run.workflow.nodes.find((node) => node.id === nodeId);
    const node = run.nodes[nodeId];
    if (!def || !node) return;
    const key = `${runId}\u0000${nodeId}\u0000${attempt}`;
    const controller = new AbortController();
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    const entry = { controller, done, nodeId, attempt };
    this.controllers.set(key, entry);
    const timeoutMs = Math.max(10, Number(def.timeoutSec ?? run.policy?.nodeTimeoutSec ?? this.settings.nodeTimeoutSec ?? 1800)) * 1000;
    const timer = setTimeout(() => controller.abort(timeoutError(timeoutMs)), timeoutMs);
    timer.unref?.();
    const idleMs = Math.max(10, Number(def.idleTimeoutSec ?? run.policy?.idleTimeoutSec ?? this.settings.idleTimeoutSec ?? 300)) * 1000;
    let idleTimer = null;
    let liveTimer = null;
    let heartbeatTimer = null;
    let liveSeen = false;
    const touch = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        const error = new Error(`节点连续 ${Math.round(idleMs / 1000)} 秒没有输出或进展，已中止`);
        error.name = 'TimeoutError';
        error.code = 'IDLE_TIMEOUT';
        controller.abort(error);
      }, idleMs);
      idleTimer.unref?.();
    };
    const onActivity = () => {
      touch();
      node.lastActivityAt = this.now();
    };
    touch();
    heartbeatTimer = setInterval(() => {
      if (!this._isLive(run, nodeId, attempt)) return;
      node.heartbeatAt = this.now();
      this._persistRun(run).catch(() => {});
    }, 3000);
    heartbeatTimer.unref?.();
    const onChunk = (chunk, isError = false) => {
      const clean = redactSecrets(stripAnsi(String(chunk ?? '')));
      if (!clean) return;
      liveSeen = true;
      const field = isError ? 'liveStderr' : 'liveOutput';
      let combined = `${node[field] ?? ''}${clean}`;
      if (combined.length > 16000) combined = combined.slice(-16000);
      node[field] = combined;
      node.liveLog = redactSecrets(`${node.liveOutput ?? ''}${node.liveStderr ? `\n[stderr]\n${node.liveStderr}` : ''}`).slice(-6000);
      onActivity();
      const now = Date.now();
      if (!node._liveEventAt || now - node._liveEventAt >= 900) {
        node._liveEventAt = now;
        this._pushEvent(run, 'node/live', `实时输出：${def.title}`, { nodeId, attempt, data: { stream: isError ? 'stderr' : 'stdout', chars: combined.length, tail: combined.slice(-1200) } });
      }
      if (!liveTimer) {
        liveTimer = setTimeout(() => {
          liveTimer = null;
          this._persistRun(run).catch(() => {});
        }, 500);
        liveTimer.unref?.();
      }
    };
    const artifactDir = path.join(this.store.artifactsDir, run.id, nodeId, `attempt-${attempt}`);
    try {
      await fs.mkdir(artifactDir, { recursive: true });
      const nodeWorkspace = await this.workspaces.acquireNode(run, def);
      if (!this._isLive(run, nodeId, attempt)) return;
      node.workspace = nodeWorkspace;
      node.workspacePath = nodeWorkspace;
      node.workspaceAccess = def.workspaceAccess === 'read' ? 'read' : 'write';
      let result;
      if (def.type === 'script') {
        if (!(this.settings.allowScriptNodes && run.policy?.allowScripts)) {
          throw new LoopAutoGoError('脚本节点未获允许：需要在设置中开启 allowScriptNodes，并在计划中允许脚本', { code: 'SCRIPT_DISABLED' });
        }
        node.provider = 'script';
        result = await runScriptNode({ command: def.command, workspace: nodeWorkspace, artifactDir, signal: controller.signal, onStdout: (chunk) => onChunk(chunk, false), onStderr: (chunk) => onChunk(chunk, true), onActivity });
      } else {
        const requested = this._resolveNodeExecution(run, def);
        const provider = await resolveProviderForNode(requested.provider, this.settings, this.registry);
        if (!this._isLive(run, nodeId, attempt)) return;
        node.provider = provider;
        const history = node.history.at(-1);
        if (history && history.status === 'running') history.provider = provider;
        // A saved provider session is valid only for the provider that created
        // it. After an explicit switch or automatic fallback, never hand one
        // vendor's opaque ID to another; discard it so the new attempt starts
        // a clean session and the eventual result records the new binding.
        const resumableSessionId = node.sessionId && this._sessionMatches(node, provider, requested)
          ? node.sessionId
          : undefined;
        if (node.sessionId && !resumableSessionId) {
          node.sessionId = null;
          node.sessionProvider = null;
          node.sessionModel = null;
          node.sessionEffort = null;
        }
        const dependencyOutputs = this._dependencyOutputs(run, def);
        const prompt = buildNodePrompt({
          workflow: run.workflow,
          node: def,
          workspace: nodeWorkspace,
          artifactDir,
          dependencyOutputs,
          reworkFeedback: run.reworkFeedback?.[def.id] ?? [],
          attempt,
        });
        node.prompt = prompt;
        await this._persistRun(run);
        const effectiveDef = {
          ...def,
          provider: requested.provider,
          ...(requested.model !== undefined ? { model: requested.model } : {}),
          ...(requested.effort !== undefined ? { effort: requested.effort } : {}),
        };
        this._assertExplicitCapabilities(provider, requested);
        result = await runAgentProvider({
          provider, prompt, workspace: nodeWorkspace, artifactDir, node, nodeDef: effectiveDef,
          ...(requested.model !== undefined ? { model: requested.model } : {}),
          ...(requested.effort !== undefined ? { effort: requested.effort } : {}),
          attempt, goal: run.goal, signal: controller.signal, settings: this.settings, registry: this.registry,
          onStdout: (chunk) => onChunk(chunk, false), onStderr: (chunk) => onChunk(chunk, true),
          onActivity, onSpawn: onActivity, resumeSessionId: resumableSessionId,
        });
      }
      if (!this._isLive(run, nodeId, attempt)) return;
      node.exitCode = result.exitCode ?? 0;
      node.output = clip(redactSecrets(stripAnsi(result.text ?? '')), MAX_OUTPUT);
      node.stderr = clip(redactSecrets(stripAnsi(result.stderr ?? '')), MAX_ERROR);
      node.provider = result.provider ?? node.provider;
      node.model = result.model ?? result.applied?.model ?? '';
      if (result.requested !== undefined) node.requested = result.requested;
      if (result.applied !== undefined) node.applied = result.applied;
      node.degradation = Array.isArray(result.degradation) ? result.degradation : [];
      node.effort = result.applied?.effort ?? node.effort ?? '';
      node.usage = result.usage ?? null;
      if (result.sessionId) {
        node.sessionId = result.sessionId;
        node.sessionProvider = node.provider;
        const requestedNow = this._resolveNodeExecution(run, def);
        node.sessionModel = requestedNow.model ?? '';
        node.sessionEffort = requestedNow.effort ?? '';
      }
      const usage = normalizeUsage(result.usage, node.prompt ?? '', result.text ?? '');
      run.metrics ??= emptyMetrics();
      addUsage(run.metrics, nodeId, usage);
      node.metrics = usage;
      node.tokenUsage = usage;
      run.usage = run.metrics.tokens;
      const parsed = def.type === 'agent' ? parseStructuredResult(result.text ?? '') : null;
      node.structuredResult = parsed;
      node.result = parsed;
      node.route = parsed?.route ?? [];
      await this._collectNodeArtifacts(run, def, node, attempt, artifactDir, result, nodeWorkspace);
      if (!this._isLive(run, nodeId, attempt)) return;
      if (def.workspaceAccess === 'read') {
        // Validate and dispose the read view before any revise/auto-rework
        // shortcut can return. Otherwise a read node asking for rework could
        // write into its snapshot without ever reaching the violation check.
        const readRecord = await this.workspaces.finishNode(run, def, { failed: false });
        if (!this._isLive(run, nodeId, attempt)) return;
        if (readRecord?.readOnlyViolation) {
          this._pushEvent(run, 'node/readonly_violation', `只读节点试图修改工作区，改动已丢弃：${def.title}`, {
            nodeId, attempt, data: { files: readRecord.files ?? [] },
          });
          throw new LoopAutoGoError(`只读节点修改了工作区，已丢弃全部改动：${(readRecord.files ?? []).slice(0, 8).join('、') || '工作区状态变化'}`, { code: 'READ_ONLY_VIOLATION' });
        }
      }
      if (parsed?.verdict === 'revise') {
        const handled = await this._maybeAutoRework(run, def, node, parsed);
        if (handled) {
          await this._persistRun(run);
          return;
        }
        // Cancel may win while waiting for the per-run critical section. Never
        // merge or mark a cancelled/replayed attempt successful afterwards.
        if (!this._isLive(run, nodeId, attempt)) return;
      }
      if (parsed?.verdict === 'fail') {
        throw new LoopAutoGoError(`自动评审判定失败：${parsed.summary || '节点报告 fail，请查看结构化结果与检查项'}`, { code: 'AGENT_REPORTED_FAILURE' });
      }
      if (parsed?.verdict === 'human') {
        throw new LoopAutoGoError(`自动执行请求人工裁决：${parsed.summary || '请在人工关口检查输出后决定'}`, { code: 'AGENT_REQUESTED_HUMAN' });
      }
      const mergeRecord = await this.workspaces.finishNode(run, def, { failed: false });
      if (mergeRecord?.readOnlyViolation) {
        this._pushEvent(run, 'node/readonly_violation', `只读节点试图修改工作区，改动已丢弃：${def.title}`, {
          nodeId, attempt, data: { files: mergeRecord.files ?? [] },
        });
        throw new LoopAutoGoError(`只读节点修改了工作区，已丢弃全部改动：${(mergeRecord.files ?? []).slice(0, 8).join('、') || '工作区状态变化'}`, { code: 'READ_ONLY_VIOLATION' });
      }
      if (mergeRecord) node.checkpoint = mergeRecord;
      if (mergeRecord?.conflict) {
        run.checkpoints ??= [];
        run.checkpoints.push({
          id: `cp_${nodeId}_${attempt}_conflict`, label: `节点 ${def.title} 合并冲突（现场保留）`, commit: mergeRecord.commit,
          branch: mergeRecord.branch, at: this.now(), nodeId, attempt, automatic: true, conflict: true,
        });
        this._pushEvent(run, 'node/merge_failed', `合并冲突，现场已保留在分支 ${mergeRecord.branch}`, {
          nodeId, attempt, data: { branch: mergeRecord.branch, commit: mergeRecord.commit },
        });
        throw new LoopAutoGoError(mergeRecord.error ?? '合并冲突', { code: 'MERGE_CONFLICT' });
      }
      if (mergeRecord?.commit) {
        run.checkpoints ??= [];
        run.checkpoints.push({
          id: `cp_${nodeId}_${attempt}`, label: `节点 ${def.title} 已合并`, commit: mergeRecord.integrationCommit ?? mergeRecord.commit,
          at: this.now(), nodeId, attempt, automatic: true,
        });
        this._pushEvent(run, 'node/merged', `工作区改动已合并到集成分支：${def.title}`, {
          nodeId, attempt, data: { commit: mergeRecord.integrationCommit ?? mergeRecord.commit },
        });
      }
      const ended = this.now();
      node.status = 'succeeded';
      node.endedAt = ended;
      node.durationMs = Math.max(0, ended - (node.startedAt ?? ended));
      const history = node.history.at(-1);
      if (history && history.status === 'running') {
        history.status = 'succeeded';
        history.endedAt = ended;
        history.durationMs = node.durationMs;
        history.provider = node.provider;
        history.structuredResult = parsed;
        if (parsed) history.verdict = parsed.verdict;
      }
      this._appendAttempt(run, def, node, attempt, {
        status: 'succeeded', endedAt: ended, startedAt: node.startedAt,
        error: '', evidence: clip(node.output ?? '', 1600),
      });
      run.updatedAt = ended;
      this._pushEvent(run, 'node/succeeded', `节点完成：${def.title}`, {
        nodeId, attempt, data: { provider: node.provider, durationMs: node.durationMs, artifacts: node.artifacts.length, ...(parsed ? { verdict: parsed.verdict, route: node.route } : {}) },
      });
      await this._persistRun(run);
    } catch (error) {
      if (!this._isLive(run, nodeId, attempt)) return;
      const message = clip(redactSecrets(error?.message ?? String(error)), MAX_ERROR);
      const ended = this.now();
      if (error && Object.prototype.hasOwnProperty.call(error, 'usage')) {
        // Failed, timed-out and protocol-invalid attempts still consume real
        // provider tokens. Adapters attach reported usage (or null) when the
        // process produced output; fall back to a conservative estimate.
        const failedUsage = normalizeUsage(error.usage, node.prompt ?? '', error.rawStdout ?? '');
        run.metrics ??= emptyMetrics();
        addUsage(run.metrics, nodeId, failedUsage);
        node.usage = error.usage ?? null;
        node.metrics = failedUsage;
        node.tokenUsage = failedUsage;
        run.usage = run.metrics.tokens;
      }
      run.diagnostics ??= [];
      run.diagnostics.push({
        at: ended, nodeId, attempt, kind: classifyFailure(error), code: error?.code ?? 'ERROR',
        message: clip(message, 1200), provider: node.provider ?? def.provider ?? '', willRetry: node.attempt < Math.max(1, Number(def.maxAttempts ?? run.policy?.maxAttempts ?? this.settings.maxAttempts ?? 1)),
      });
      if (run.diagnostics.length > 150) run.diagnostics.splice(0, run.diagnostics.length - 150);
      node.stderr = clip(redactSecrets(stripAnsi(error?.stderr ?? '')), MAX_ERROR) || node.stderr || '';
      node.exitCode = Number.isInteger(error?.exitCode) ? error.exitCode : node.exitCode;
      const history = node.history.at(-1);
      const maxAttempts = Math.max(1, Number(def.maxAttempts ?? run.policy?.maxAttempts ?? this.settings.maxAttempts ?? 1));
      if (history && history.status === 'running') {
        history.endedAt = ended;
        history.error = clip(message, 2000);
        history.durationMs = Math.max(0, ended - (history.startedAt ?? ended));
      }
      const willRetry = node.attempt < maxAttempts && !this.disposed;
      if (willRetry) {
        node.status = 'pending';
        node.lastError = clip(message, 2000);
        delete node.endedAt;
        if (history && history.status === 'running') history.status = 'retrying';
        run.updatedAt = ended;
        this._pushEvent(run, 'node/retry', `节点失败，将重试（${node.attempt}/${maxAttempts}）：${def.title}`, {
          nodeId, attempt, data: { error: clip(message, 1000) },
        });
      } else {
        node.status = 'failed';
        node.error = message;
        node.errorCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN_ERROR';
        node.endedAt = ended;
        node.durationMs = Math.max(0, ended - (node.startedAt ?? ended));
        if (history && history.status === 'running') history.status = 'failed';
        run.updatedAt = ended;
        this._pushEvent(run, 'node/failed', `节点失败：${def.title}`, {
          nodeId, attempt, data: { error: clip(message, 1200) },
        });
      }
      this._appendAttempt(run, def, node, attempt, {
        status: willRetry ? 'retrying' : 'failed', endedAt: ended, startedAt: node.startedAt,
        error: clip(message, 2000), exitCode: node.exitCode,
        evidence: clip(redactSecrets(stripAnsi(error?.stderr || error?.rawStdout || node.output || '')), 1600),
      });
      // Preserve an unmerged failed attempt only on its private branch.
      await this.workspaces.finishNode(run, def, { failed: true }).catch(() => null);
      await this._persistRun(run);
    } finally {
      clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (liveTimer) clearTimeout(liveTimer);
      delete node._liveEventAt;
      try { resolveDone?.(); } catch {}
      if (this.controllers.get(key) === entry) this.controllers.delete(key);
      if (!this.disposed) queueMicrotask(() => this._tick(runId));
      this._wakeWaitingRuns(runId);
    }
  }

  /** A slot may have opened in another run; wake schedulers waiting on the global cap. */
  _wakeWaitingRuns(excludeRunId = null) {
    if (this.disposed) return;
    for (const other of this.runs.values()) {
      if (other.id === excludeRunId || TERMINAL.has(other.status) || other.status === 'paused') continue;
      if (!Object.values(other.nodes ?? {}).some((node) => node.status === 'pending')) continue;
      queueMicrotask(() => this._tick(other.id));
    }
  }

  _isLive(run, nodeId, attempt) {
    const node = run.nodes[nodeId];
    return Boolean(node && node.status === 'running' && node.attempt === attempt);
  }

  async _maybeAutoRework(run, def, node, parsed) {
    const runId = run.id;
    const attempt = node.attempt;
    return this._withGateLock(runId, async () => {
      // The scheduler/control state may have changed while this task waited
      // for the critical section (cancel, retry, delete or unload).
      if (this.disposed || this.runs.get(runId) !== run || TERMINAL.has(run.status)
        || !this._isLive(run, def.id, attempt)) return false;
      return this._maybeAutoReworkLocked(run, def, node, parsed);
    });
  }

  async _maybeAutoReworkLocked(run, def, node, parsed) {
    const currentHistory = node.history?.at(-1);
    if (currentHistory && currentHistory.attempt === node.attempt) {
      currentHistory.structuredResult = parsed;
      currentHistory.verdict = parsed.verdict;
    }
    run.diagnostics ??= [];
    for (const finding of (parsed.findings ?? []).slice(0, 10)) {
      run.diagnostics.push({
        at: this.now(), nodeId: def.id, attempt: node.attempt, kind: 'review_finding',
        code: 'REVIEW_FINDING', severity: finding.severity || 'medium',
        message: `${finding.title || '审查发现'}${finding.evidence ? `：${finding.evidence}` : ''}`.slice(0, 1600),
      });
    }
    const targetId = String(def.feedbackTo ?? '').trim();
    if (parsed.verdict !== 'revise') return false;
    if (!targetId) {
      run.diagnostics.push({ at: this.now(), nodeId: def.id, attempt: node.attempt, kind: 'review', code: 'REWORK_TARGET_MISSING', message: '审查节点返回 revise，但未配置 feedbackTo；已保留结果，不自动返工。' });
      return false;
    }
    const defsById = new Map(run.workflow.nodes.map((item) => [item.id, item]));
    const targetDef = defsById.get(targetId);
    const ancestors = ancestorsOf(def.id, defsById);
    if (!targetDef || targetDef.type === 'human_gate' || !ancestors.has(targetId)) {
      run.diagnostics.push({ at: this.now(), nodeId: def.id, attempt: node.attempt, kind: 'review', code: 'INVALID_REWORK_TARGET', message: `feedbackTo「${targetId}」不是上游可返工节点；未自动返工。` });
      return false;
    }
    const maxAuto = Math.max(0, Number(def.autoReworkMax ?? run.policy?.autoReworkMax ?? this.settings.autoReworkMax ?? 1));
    const used = (run.autoReworks ?? []).filter((item) => item.from === def.id && item.target === targetId).length;
    if (used >= maxAuto) {
      run.diagnostics.push({ at: this.now(), nodeId: def.id, attempt: node.attempt, kind: 'review', code: 'AUTO_REWORK_LIMIT', message: `自动返工已达上限（${maxAuto} 轮），保留 revise 结果等待人工处理。` });
      return false;
    }
    const at = this.now();
    const findings = (parsed.findings ?? []).map((item) => `- [${item.severity || 'medium'}] ${item.title || '问题'}${item.evidence ? ` — ${item.evidence}` : ''}${item.suggestion ? `；建议：${item.suggestion}` : ''}`).join('\n');
    const comment = `${parsed.summary || '自动审查要求修订'}${findings ? `\n${findings}` : ''}`.slice(0, 4000);
    const resetIds = new Set([targetId, ...descendantsOf(targetId, defsById)]);
    const busyIds = Object.entries(run.nodes)
      .filter(([id, item]) => id !== def.id && ['running', 'waiting_approval'].includes(item.status)
        && (resetIds.has(id) || run.workspaceInfo?.available))
      .map(([id]) => id);
    if (busyIds.length) {
      run.diagnostics.push({ at, nodeId: def.id, attempt: node.attempt, kind: 'review', code: 'REWORK_BUSY', message: `返工范围内或共享工作区仍有并行节点在执行（${busyIds.join('、')}），本次判定失败关闭，等待重试；未修改集成分支。` });
      this._pushEvent(run, 'review/auto-rework-busy', `并行节点仍在执行，无法安全回退工作区；请待其结束后重试：${def.title}`, {
        nodeId: def.id, attempt: node.attempt, data: { target: targetId, busyIds },
      });
      // Returning false here used to let a state-changing reviewer continue to
      // "succeeded".  With no downstream human gate that made a revise verdict
      // finalize as a successful delivery while the requested rework was never
      // applied.  Fail closed instead: the attempt is retryable by Node retry
      // policy or by an explicit run retry after the parallel work has settled.
      throw new LoopAutoGoError('自动返工暂不可用：并行节点仍在执行，无法安全回退工作区。请待其结束后重试本节点。', { code: 'REWORK_BUSY' });
    }
    if (run.workspaceInfo?.available) {
      try {
        await this.workspaces.rewindToNode(run, targetId, resetIds);
      } catch (error) {
        const message = redactSecrets(error?.message ?? String(error)).slice(0, 1200);
        run.diagnostics.push({ at, nodeId: def.id, attempt: node.attempt, kind: 'review', code: 'REWORK_REWIND_FAILED', message: `无法安全回退工作区，未执行自动返工：${message}` });
        this._pushEvent(run, 'review/auto-rework-failed', `无法安全回退工作区，已取消自动返工：${clip(message, 220)}`, { nodeId: def.id, attempt: node.attempt, data: { target: targetId } });
        throw new LoopAutoGoError(`无法安全回退工作区，已取消自动返工并保留审查结果：${message}`, { code: 'REWORK_REWIND_FAILED' });
      }
    }
    for (const id of resetIds) {
      const item = run.nodes[id];
      if (!item) continue;
      this._deactivateNodeArtifacts(run, id);
      item.status = 'pending';
      this._clearNodeForReplay(item);
      item.artifacts = [];
      for (const entry of item.history ?? []) {
        if (entry.status === 'running' || entry.status === 'waiting_approval') entry.status = 'rejected';
      }
    }
    run.reworkFeedback ??= {};
    run.reworkFeedback[targetId] ??= [];
    run.reworkFeedback[targetId].push({ from: def.id, fromTitle: def.title, comment, at, round: run.reworkFeedback[targetId].length + 1, kind: 'auto_review', findings: parsed.findings ?? [] });
    run.autoReworks ??= [];
    const autoRecord = { from: def.id, fromTitle: def.title, target: targetId, targetTitle: targetDef.title, round: used + 1, at, verdict: parsed.verdict, summary: parsed.summary };
    run.autoReworks.push(autoRecord);
    run.autoReworkHistory ??= [];
    run.autoReworkHistory.push(autoRecord);
    run.autoReworkCount = run.autoReworks.length;
    run.diagnostics.push({ at, nodeId: def.id, attempt: node.attempt, kind: 'auto_rework', code: 'AUTO_REWORK', message: `自动审查要求返工：${def.title} → ${targetDef.title}（第 ${used + 1}/${maxAuto} 轮）` });
    run.status = run.status === 'paused' ? 'paused' : 'running';
    delete run.endedAt;
    run.updatedAt = at;
    this._pushEvent(run, 'review/auto-rework', `自动评审判定 revise，退回上游「${targetDef.title}」返工（第 ${used + 1}/${maxAuto} 轮）`, { nodeId: def.id, attempt: node.attempt, data: { target: targetId, round: used + 1 } });
    return true;
  }

  _dependencyOutputs(run, def) {
    const results = [];
    for (const depId of def.dependsOn ?? []) {
      const depDef = run.workflow.nodes.find((node) => node.id === depId);
      const depNode = run.nodes[depId];
      if (!depDef || !depNode) continue;
      results.push({
        id: depId,
        title: depDef.title,
        output: depNode.output ?? '',
        artifacts: activeArtifactsForRun(run, depId).map((artifact) => artifact.name),
      });
    }
    return results;
  }

  // ---------------------------------------------------------------------
  // Human gates (called only by the UI bridge)

  async _withGateLock(runId, task) {
    const previous = this._gateQueues.get(runId) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    this._gateQueues.set(runId, tail);
    await previous.catch(() => {});
    try {
      return await task();
    } finally {
      release();
      if (this._gateQueues.get(runId) === tail) this._gateQueues.delete(runId);
    }
  }

  async approveGate(runId, nodeId, comment = '', options = {}) {
    await this.ready;
    return this._withGateLock(runId, () => this._approveGateLocked(runId, nodeId, comment, options));
  }

  async _approveGateLocked(runId, nodeId, comment = '', options = {}) {
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const clean = sanitizeComment(comment);
    const def = run.workflow.nodes.find((node) => node.id === nodeId && node.type === 'human_gate');
    if (!def) throw new LoopAutoGoError('指定节点不是人工审核关口', { code: 'NOT_A_GATE' });
    if (def.requireComment === true && !clean) {
      throw new LoopAutoGoError('该人工关口通过时必须填写审核意见/审批依据', { code: 'APPROVAL_COMMENT_REQUIRED' });
    }
    if (def.requireChecklist === true && Array.isArray(def.checklist) && def.checklist.length) {
      const checked = new Set((Array.isArray(options?.checkedItems) ? options.checkedItems : []).map(String));
      if (!def.checklist.every((item) => checked.has(item))) {
        throw new LoopAutoGoError('该人工关口启用检查清单，必须逐项确认全部项目后才能通过', { code: 'CHECKLIST_INCOMPLETE', status: 409 });
      }
    }
    if (TERMINAL.has(run.status)) {
      throw new LoopAutoGoError('运行已经结束，不能再审批该关口', { code: 'RUN_ENDED', status: 409 });
    }
    const node = run.nodes[nodeId];
    if (run.status === 'cancelled' || !node || node.status !== 'waiting_approval' || node.gate?.status !== 'pending') {
      throw new LoopAutoGoError('该人工关口当前不在待审核状态', { code: 'GATE_NOT_PENDING', status: 409 });
    }
    const at = this.now();
    const actor = normalizeActor(options?.actor);
    node.gate = { ...node.gate, status: 'approved', decidedAt: at, decidedBy: 'user', comment: clean,
      actor, source: actor.kind,
      ...(Array.isArray(options?.checkedItems) ? { checkedItems: [...new Set(options.checkedItems.map(String))] } : {}) };
    node.status = 'succeeded';
    node.endedAt = at;
    node.durationMs = Math.max(0, at - (node.startedAt ?? at));
    node.output = `人工审核通过${clean ? `：${clean}` : ''}`;
    const history = node.history.at(-1);
    if (history && history.status === 'waiting_approval') {
      history.status = 'succeeded';
      history.endedAt = at;
      history.durationMs = node.durationMs;
    }
    run.gateHistory ??= [];
    run.gateHistory.push({ gateId: nodeId, gateTitle: def.title, decision: 'approved', comment: clean, at, attempt: node.attempt,
      actor, source: actor.kind,
      ...(Array.isArray(node.gate.checkedItems) ? { checkedItems: node.gate.checkedItems } : {}) });
    run.updatedAt = at;
    this._pushEvent(run, 'gate/approved', `人工审核通过：${def.title}${clean ? `（${clip(clean, 120)}）` : ''}`, { nodeId, attempt: node.attempt });
    await this._persistRun(run);
    await this._audit('gate.approved', {
      runId: run.id, actor,
      details: { nodeId, attempt: node.attempt, checkedItems: node.gate.checkedItems ?? [] },
    });
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  async rejectGate(runId, nodeId, { targetNodeId, comment, actor } = {}) {
    await this.ready;
    return this._withGateLock(runId, () => this._rejectGateLocked(runId, nodeId, { targetNodeId, comment, actor }));
  }

  async _rejectGateLocked(runId, nodeId, { targetNodeId, comment, actor: requestedActor } = {}) {
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const clean = sanitizeComment(comment);
    if (!clean) throw new LoopAutoGoError('退回返工必须填写具体意见', { code: 'REWORK_COMMENT_REQUIRED' });
    const def = run.workflow.nodes.find((node) => node.id === nodeId && node.type === 'human_gate');
    if (!def) throw new LoopAutoGoError('指定节点不是人工审核关口', { code: 'NOT_A_GATE' });
    if (TERMINAL.has(run.status)) {
      throw new LoopAutoGoError('运行已经结束，不能再退回该关口', { code: 'RUN_ENDED', status: 409 });
    }
    const node = run.nodes[nodeId];
    if (run.status === 'cancelled' || !node || node.status !== 'waiting_approval' || node.gate?.status !== 'pending') {
      throw new LoopAutoGoError('该人工关口当前不在待审核状态', { code: 'GATE_NOT_PENDING', status: 409 });
    }
    const defsById = new Map(run.workflow.nodes.map((item) => [item.id, item]));
    const ancestors = ancestorsOf(nodeId, defsById);
    const candidates = [...ancestors].filter((id) => defsById.get(id)?.type !== 'human_gate');
    const target = String(targetNodeId || def.rejectTo || candidates.at(-1) || '').trim();
    if (!target || !ancestors.has(target) || defsById.get(target)?.type === 'human_gate') {
      throw new LoopAutoGoError('退回目标必须是当前人工关口的非人工上游节点', { code: 'INVALID_REWORK_TARGET' });
    }
    const resetIds = new Set([target, ...descendantsOf(target, defsById)]);
    const stillRunning = Object.entries(run.nodes)
      .filter(([id, item]) => item.status === 'running'
        && (resetIds.has(id) || run.workspaceInfo?.available))
      .map(([id]) => id);
    if (stillRunning.length) {
      throw new LoopAutoGoError('退回范围仍有并行节点在运行，请等待其结束（或先暂停让当前尝试收尾）后再退回', {
        code: 'NODES_RUNNING', status: 409, details: { nodes: stillRunning },
      });
    }
    const at = this.now();
    const actor = normalizeActor(requestedActor);
    if (run.workspaceInfo?.available) {
      try {
        await this.workspaces.rewindToNode(run, target, resetIds);
      } catch (error) {
        throw new LoopAutoGoError(`无法安全回退工作区，关口保持待审核：${String(error?.message ?? error).slice(0, 600)}`, {
          code: 'REWORK_REWIND_FAILED', status: 409,
        });
      }
    }
    run.gateHistory ??= [];
    run.gateHistory.push({ gateId: nodeId, gateTitle: def.title, decision: 'rejected', comment: clean, targetNodeId: target, at, attempt: node.attempt,
      actor, source: actor.kind });
    run.reworkFeedback ??= {};
    run.reworkFeedback[target] ??= [];
    run.reworkFeedback[target].push({ from: nodeId, fromTitle: def.title, comment: clean, at, round: run.reworkFeedback[target].length + 1 });
    for (const id of resetIds) {
      const item = run.nodes[id];
      if (!item) continue;
      this._deactivateNodeArtifacts(run, id);
      item.status = 'pending';
      this._clearNodeForReplay(item);
      item.artifacts = [];
      if (item.history) {
        for (const entry of item.history) {
          if (entry.status === 'running' || entry.status === 'waiting_approval') entry.status = 'rejected';
        }
      }
    }
    run.status = run.status === 'paused' ? 'paused' : 'running';
    delete run.endedAt;
    run.updatedAt = at;
    this._pushEvent(run, 'gate/rejected', `人工审核退回「${defsById.get(target)?.title ?? target}」返工：${clip(clean, 180)}`, {
      nodeId, attempt: node.attempt, data: { targetNodeId: target, resetNodes: [...resetIds] },
    });
    await this._persistRun(run);
    await this._audit('gate.rejected', {
      runId: run.id, actor, details: { nodeId, attempt: node.attempt, targetNodeId: target, resetNodeIds: [...resetIds] },
    });
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  _deactivateNodeArtifacts(run, nodeId) {
    for (const artifact of run.artifacts) {
      if (artifact.nodeId === nodeId && artifact.active !== false) artifact.active = false;
    }
  }

  async approvalInbox({ status = 'pending' } = {}) {
    await this.ready;
    if (!['pending', 'all'].includes(status)) {
      throw new LoopAutoGoError('审批收件箱 status 仅支持 pending 或 all', { code: 'INVALID_QUERY', status: 400 });
    }
    const at = this.now();
    const items = [];
    for (const run of this.runs.values()) {
      for (const [nodeId, node] of Object.entries(run.nodes ?? {})) {
        if (node.status !== 'waiting_approval' || node.gate?.status !== 'pending') continue;
        const def = run.workflow?.nodes?.find((item) => item.id === nodeId);
        if (!def || def.type !== 'human_gate') continue;
        const createdAt = node.gate.createdAt ?? node.startedAt ?? run.updatedAt;
        const upstreamWrites = [...ancestorsOf(nodeId, new Map(run.workflow.nodes.map((item) => [item.id, item]))) ]
          .filter((id) => run.workflow.nodes.find((item) => item.id === id)?.workspaceAccess === 'write');
        const reasons = [];
        if (run.workflow?.policy?.allowScripts) reasons.push('工作流允许脚本节点');
        if (upstreamWrites.length) reasons.push('上游节点可写入工作区');
        if (run.workspaceInfo?.mode === 'shared') reasons.push('使用共享工作区');
        items.push({
          runId: run.id, nodeId, attempt: node.attempt ?? node.gate.attempt,
          runTitle: run.title, nodeTitle: def.title, goal: run.goal,
          runStatus: run.status, archived: Boolean(run.archivedAt),
          createdAt, waitingMs: Math.max(0, at - createdAt),
          checklist: Array.isArray(def.checklist) ? [...def.checklist] : [],
          requireComment: def.requireComment === true, requireChecklist: def.requireChecklist === true,
          risk: { level: reasons.length ? 'elevated' : 'normal', reasons },
          artifactIds: activeArtifactsForRun(run, nodeId).map((artifact) => artifact.id),
        });
      }
    }
    items.sort((a, b) => a.createdAt - b.createdAt || a.runId.localeCompare(b.runId));
    return { items, total: items.length, serverTime: at };
  }

  // ---------------------------------------------------------------------
  // Artifacts and report

  async _collectNodeArtifacts(run, def, node, attempt, artifactDir, result, workspace = run.workspace) {
    const at = this.now();
    const relativeBase = `${def.id}/attempt-${attempt}`;
    const realBase = await fs.realpath(artifactDir);
    for (const contract of def.artifacts ?? []) {
      const target = safeJoin(artifactDir, contract.path);
      let real;
      let stat;
      try {
        real = await fs.realpath(target);
        if (!isInside(realBase, real)) throw new LoopAutoGoError(`产物路径通过链接逃出产物目录：${contract.path}`, { code: 'ARTIFACT_ESCAPE' });
        stat = await fs.lstat(target);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new LoopAutoGoError(`产物不是普通文件：${contract.path}`, { code: 'ARTIFACT_INVALID' });
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
          if (contract.required) {
            throw new LoopAutoGoError(`缺少必需产物：${contract.path}`, { code: 'MISSING_ARTIFACT' });
          }
          continue;
        }
        throw error;
      }
      this._recordArtifact(run, node, {
        id: `art_${def.id}_${attempt}_${contract.id}`,
        nodeId: def.id,
        attempt,
        name: contract.name,
        relativePath: `${relativeBase}/${contract.path}`,
        mediaType: contract.mediaType,
        size: stat.size,
        createdAt: at,
        kind: 'contract',
        active: true,
      });
      this._pushEvent(run, 'artifact/collected', `已收集产物：${contract.name}`, { nodeId: def.id, attempt });
    }
    await this._writeArtifactRecord(run, node, {
      id: `art_${def.id}_${attempt}_stdout`,
      nodeId: def.id, attempt, name: `${def.title} · 执行记录.md`,
      relativePath: `${relativeBase}/stdout.md`, mediaType: 'text/markdown', kind: 'stdout', active: true,
    }, `# ${def.title} — 执行记录\n\n- 节点：${def.id}\n- 尝试：${attempt}\n- 执行器：${result.provider ?? node.provider}\n- 模型：${result.model ?? '—'}\n\n---\n\n${redactSecrets(result.text ?? '')}\n`, at);
    if (result.stderr && String(result.stderr).trim()) {
      await this._writeArtifactRecord(run, node, {
        id: `art_${def.id}_${attempt}_stderr`, nodeId: def.id, attempt,
        name: `${def.title} · stderr.log`, relativePath: `${relativeBase}/stderr.log`,
        mediaType: 'text/plain', kind: 'stderr', active: true,
      }, redactSecrets(result.stderr), at);
    }
    await this._captureGitArtifacts(run, def, node, attempt, artifactDir, relativeBase, at, workspace);
  }

  _recordArtifact(run, node, record) {
    run.artifacts.push(record);
    node.artifacts ??= [];
    node.artifacts.push(record.id);
  }

  async _writeArtifactRecord(run, node, partial, text, at) {
    const target = safeJoin(path.join(this.store.artifactsDir, run.id), partial.relativePath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, text, 'utf8');
    const record = { ...partial, size: Buffer.byteLength(text, 'utf8'), createdAt: at };
    this._recordArtifact(run, node, record);
    return record;
  }

  async _captureGitArtifacts(run, def, node, attempt, artifactDir, relativeBase, at, workspace = run.workspace) {
    let isRepo = false;
    try {
      const probe = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
        cwd: workspace, timeout: 4000, windowsHide: true, maxBuffer: 64 * 1024,
      });
      isRepo = String(probe.stdout).trim() === 'true';
    } catch {
      return;
    }
    if (!isRepo) return;
    let status = '';
    let patch = '';
    try {
      const out = await execFileAsync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
        cwd: workspace, timeout: 8000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
      });
      status = out.stdout ?? '';
    } catch {}
    if (status.trim()) {
      await this._writeArtifactRecord(run, node, {
        id: `art_${def.id}_${attempt}_git_status`, nodeId: def.id, attempt,
        name: `${def.title} · git-status.txt`, relativePath: `${relativeBase}/git-status.txt`,
        mediaType: 'text/plain', kind: 'diff', active: true,
      }, redactSecrets(status), at);
    }
    try {
      const out = await execFileAsync('git', ['diff', '--binary', '--no-ext-diff', 'HEAD'], {
        cwd: workspace, timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      });
      patch = out.stdout ?? '';
    } catch {}
    if (patch.trim()) {
      await this._writeArtifactRecord(run, node, {
        id: `art_${def.id}_${attempt}_git_diff`, nodeId: def.id, attempt,
        name: `${def.title} · git-diff.patch`, relativePath: `${relativeBase}/git-diff.patch`,
        mediaType: 'text/x-diff', kind: 'diff', active: true,
      }, redactSecrets(patch), at);
    }
  }

  async _finalizeRun(run) {
    return this._withGateLock(run.id, async () => {
      if (this.disposed || this._cancelRequested.has(run.id) || this.runs.get(run.id) !== run
        || TERMINAL.has(run.status) || run.status === 'paused') return false;
      const nodes = Object.values(run.nodes);
      if (!(nodes.length > 0 && nodes.every((node) => node.status === 'succeeded' || node.status === 'skipped'))) return false;
      await this._finalizeRunLocked(run);
      return true;
    });
  }

  async _finalizeRunLocked(run) {
    const at = this.now();
    if (run.workspaceInfo?.available) {
      const finalized = this.settings.delivery?.mode === 'github'
        ? { merged: false, skipped: true, reason: 'GitHub 交付模式保留集成提交，等待显式交付；不自动快进原分支' }
        : await this.workspaces.finalizeRun(run).catch((error) => ({ merged: false, reason: error?.message ?? String(error) }));
      run.workspaceInfo.finalized = finalized;
      this._pushEvent(run, 'workspace/finalized', finalized.merged
        ? `集成结果已并入原工作区分支${finalized.noChanges ? '（与基线一致）' : `：${finalized.commit.slice(0, 12)}`}`
        : `原工作区未自动合并：${finalized.reason ?? '需要手动合并'}；集成结果保留在 ${run.workspaceInfo.integrationBranch}`, {
        data: { ...finalized, integrationBranch: run.workspaceInfo.integrationBranch },
      });
    }
    const reportRel = 'final/FINAL_REPORT.md';
    const reportPath = safeJoin(path.join(this.store.artifactsDir, run.id), reportRel);
    await fs.mkdir(path.dirname(reportPath), { recursive: true });
    const active = run.artifacts.filter((artifact) => artifact.active !== false);
    const lines = [];
    lines.push(`# ${run.title} — 交付报告`);
    lines.push('');
    lines.push('> 由 loopautogo自动生成。所有节点均已成功，人工关口（如有）已由用户通过。');
    lines.push('');
    lines.push('## 目标');
    lines.push(run.goal);
    lines.push('');
    lines.push('## 运行信息');
    lines.push(`- 运行 ID：\`${run.id}\``);
    lines.push(`- 工作目录：\`${run.workspace}\``);
    lines.push(`- 模板：${run.template}`);
    if (run.traceId) lines.push(`- 诊断 trace：\`${run.traceId}\``);
    if (run.workspaceInfo?.available) {
      lines.push(`- 工作区隔离：Git worktree；集成分支 \`${run.workspaceInfo.integrationBranch}\`；基线 \`${run.workspaceInfo.baseCommit}\``);
      if (run.workspaceInfo.finalized?.merged) lines.push(`- 合并回原分支：${run.workspaceInfo.finalized.noChanges ? '无额外改动' : `\`${run.workspaceInfo.finalized.commit}\``}`);
      else if (run.workspaceInfo.finalized?.reason) lines.push(`- 合并状态：${run.workspaceInfo.finalized.reason}`);
    } else {
      lines.push(`- 工作区模式：shared${run.workspaceInfo?.reason ? `（${run.workspaceInfo.reason}）` : ''}`);
    }
    if (run.metrics?.tokens) lines.push(`- Token：${run.metrics.tokens.total}（输入 ${run.metrics.tokens.input}，输出 ${run.metrics.tokens.output}，${run.metrics.tokens.estimated} 次估算 / ${run.metrics.tokens.reported} 次供应商报告）`);
    lines.push(`- 开始：${new Date(run.startedAt).toLocaleString('zh-CN', { hour12: false })}`);
    lines.push(`- 结束：${new Date(run.endedAt ?? at).toLocaleString('zh-CN', { hour12: false })}`);
    lines.push('');
    lines.push('## 节点结果');
    lines.push('');
    lines.push('| 节点 | 类型 | 执行器 | 尝试 | 耗时 | 状态 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const def of run.workflow.nodes) {
      const node = run.nodes[def.id];
      lines.push(`| ${escapeCell(def.title)} | ${def.type} | ${escapeCell(node.provider ?? '—')} | ${node.attempt} | ${formatDuration(node.durationMs)} | ${node.status}${node.structuredResult ? ` · ${node.structuredResult.verdict}` : ''} |`);
    }
    lines.push('');
    lines.push('## 人工审核记录');
    if (run.gateHistory?.length) {
      for (const item of run.gateHistory) {
        lines.push(`- ${new Date(item.at).toLocaleString('zh-CN', { hour12: false })} · ${item.decision === 'approved' ? '通过' : `退回 ${item.targetNodeId}`} · ${item.gateTitle}${item.comment ? `：${item.comment}` : ''}${Array.isArray(item.checkedItems) && item.checkedItems.length ? ` · 已确认清单：${item.checkedItems.join('；')}` : ''}`);
      }
    } else {
      lines.push('- 本次运行未设置人工审核关口。');
    }
    lines.push('');
    lines.push('## 执行证据');
    if (run.autoReworks?.length) {
      for (const item of run.autoReworks) lines.push(`- ${new Date(item.at).toLocaleString('zh-CN', { hour12: false })} · 自动返工（第 ${item.round} 轮）· ${item.fromTitle} → ${item.targetTitle}：${item.summary || 'revise'}`);
    } else {
      lines.push('- 自动评审返工：无');
    }
    const checkpoints = run.checkpoints ?? [];
    if (checkpoints.length) {
      for (const cp of checkpoints) lines.push(`- 检查点 ${cp.label || cp.id}：\`${cp.commit}\`${cp.nodeId ? `（节点 ${cp.nodeId}）` : ''}`);
    }
    for (const def of run.workflow.nodes) {
      const node = run.nodes[def.id];
      if (node.status === 'skipped') lines.push(`- 未选择分支（跳过）：${def.title}`);
    }
    lines.push('');
    lines.push('## 最终交付摘要');
    const reporter = [...run.workflow.nodes].reverse().find((def) => def.role === 'reporter') ?? [...run.workflow.nodes].reverse().find((def) => def.type === 'agent');
    const reportNode = reporter ? run.nodes[reporter.id] : null;
    lines.push(reportNode?.output ? reportNode.output : '（没有最终汇总节点的文本输出）');
    lines.push('');
    lines.push('## 产物清单');
    for (const artifact of active) {
      const link = `../${artifact.relativePath.split('/').map(encodeURIComponent).join('/')}`;
      lines.push(`- [${artifact.name}](${link}) — \`${artifact.relativePath}\` · ${formatBytes(artifact.size)}`);
    }
    lines.push('');
    lines.push('## 各节点摘要');
    for (const def of run.workflow.nodes) {
      if (def.type === 'human_gate') continue;
      const node = run.nodes[def.id];
      lines.push('');
      lines.push(`### ${def.title}`);
      const text = redactSecrets(node.output ?? '');
      lines.push(text.length > 1200 ? `${text.slice(0, 1200)}\n…（完整内容见节点执行记录）` : text || '（无文本输出）');
    }
    lines.push('');
    const reportText = lines.join('\n');
    await fs.writeFile(reportPath, reportText, 'utf8');
    const record = {
      id: 'art_final_report', runId: run.id, nodeId: null, attempt: 0, name: 'FINAL_REPORT.md',
      relativePath: reportRel, mediaType: 'text/markdown', size: Buffer.byteLength(reportText, 'utf8'),
      createdAt: at, kind: 'report', active: true,
    };
    run.artifacts.push(record);
    run.finalReport = record;
    run.status = 'succeeded';
    run.endedAt = at;
    run.updatedAt = at;
    this._pushEvent(run, 'report/generated', '最终交付报告已生成');
    this._pushEvent(run, 'run/succeeded', `运行成功：${run.title}`);
  }

  async getNodeLog(runId, nodeId) {
    await this.ready;
    const run = this.runs.get(requireId(runId, 'runId'));
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const node = run.nodes?.[requireId(nodeId, 'nodeId')];
    if (!node) throw new LoopAutoGoError(`找不到节点：${nodeId}`, { code: 'NODE_NOT_FOUND', status: 404 });
    const parts = [];
    if (node.output) parts.push(node.output);
    if (node.stderr) parts.push(`[stderr]\n${node.stderr}`);
    // A running node has no final output yet; expose only its bounded live
    // tail. Never read arbitrary files or spawn a provider for this view.
    if (!parts.length && node.liveLog) parts.push(node.liveLog);
    const raw = redactSecrets(stripAnsi(parts.join('\n\n')));
    const bytes = Buffer.byteLength(raw, 'utf8');
    const limit = 120 * 1024;
    return {
      runId: run.id, nodeId, attempt: node.attempt ?? 0, status: node.status,
      text: clip(raw, limit), bytes, truncated: bytes > limit,
    };
  }

  async readArtifact(runId, artifactId) {
    await this.ready;
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const record = run.artifacts.find((artifact) => artifact.id === artifactId);
    if (!record) throw new LoopAutoGoError(`找不到产物：${artifactId}`, { code: 'ARTIFACT_NOT_FOUND', status: 404 });
    const root = path.resolve(this.store.artifactsDir, run.id);
    const absolute = safeJoin(root, record.relativePath);
    let realRoot;
    let realFile;
    let stat;
    try {
      realRoot = await fs.realpath(root);
      realFile = await fs.realpath(absolute);
      if (!isInside(realRoot, realFile)) throw new Error('outside');
      stat = await fs.stat(realFile);
    } catch {
      throw new LoopAutoGoError(`产物文件已不存在或不可访问：${record.name}`, { code: 'ARTIFACT_MISSING', status: 404 });
    }
    if (!stat.isFile()) throw new LoopAutoGoError('产物不是普通文件', { code: 'ARTIFACT_INVALID' });
    if (stat.size > MAX_ARTIFACT_BYTES) {
      throw new LoopAutoGoError(`产物 ${record.name} 超过界面读取上限（4 MiB），请直接从本地文件获取：${absolute}`, {
        code: 'ARTIFACT_TOO_LARGE', status: 413, details: { path: absolute, size: stat.size },
      });
    }
    const bytes = await fs.readFile(realFile);
    const textual = /^(text\/|application\/(json|xml|javascript))/.test(record.mediaType) || /\.(md|txt|json|jsonl|patch|diff|svg|html|css|js|ts|tsx|yaml|yml)$/i.test(record.name);
    return {
      id: record.id, name: record.name, mediaType: record.mediaType, size: stat.size,
      nodeId: record.nodeId, kind: record.kind, active: record.active !== false,
      textual, text: textual ? bytes.toString('utf8') : undefined,
      base64: bytes.toString('base64'), path: absolute,
    };
  }

  async deleteRun(runId) {
    await this.ready;
    return this._withGateLock(runId, async () => {
      const run = this.runs.get(runId);
      if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
      if (!TERMINAL.has(run.status)) throw new LoopAutoGoError('运行仍在进行，需先取消才能删除', { code: 'RUN_ACTIVE', status: 409 });
      if (this._controllerEntries(runId).length) {
        throw new LoopAutoGoError('仍有子进程尚未确认退出，暂不能删除该运行', { code: 'RUN_STOPPING', status: 409 });
      }
      try {
        await this.workspaces.disposeRun(run, { force: true });
      } catch (error) {
        throw new LoopAutoGoError(`删除运行前清理私有工作区失败，运行记录已保留以便重试：${redactSecrets(error?.message ?? String(error)).slice(0, 800)}`, {
          code: 'RUN_CLEANUP_FAILED', status: 409,
        });
      }
      this.runs.delete(runId);
      this._tickAgain.delete(runId);
      const artifactRoot = path.resolve(this.store.artifactsDir, runId);
      if (isInside(path.resolve(this.store.artifactsDir), artifactRoot)) {
        await this.store.enqueue(() => fs.rm(artifactRoot, { recursive: true, force: true }));
      }
      await this.store.enqueue(() => fs.rm(this._runFile(runId), { force: true }));
      return { id: runId };
    });
  }

  async _disposeForUnload() {
    if (this.disposed) return;
    this.disposed = true;
    const at = this.now();
    for (const run of this.runs.values()) {
      if (TERMINAL.has(run.status)) continue;
      let changed = false;
      for (const node of Object.values(run.nodes)) {
        if (node.status === 'running') {
          node.status = 'pending';
          node.interrupted = true;
          if (node.history?.at(-1)?.status === 'running') {
            node.history.at(-1).status = 'interrupted';
            node.history.at(-1).endedAt = at;
          }
          changed = true;
        }
      }
      if (changed) {
        if (run.status === 'running') run.status = 'paused';
        run.updatedAt = at;
        this._pushEvent(run, 'run/recovered', '插件被重新加载，在途节点已安全回到待执行队列；请继续运行');
        await this._persistRun(run).catch(() => {});
      }
    }
    const entries = [...this.controllers.values()];
    for (const entry of entries) entry.controller.abort(abortError('插件已卸载'));
    await this._awaitControllerEntries(entries, 5000);
    this.controllers.clear();
    await this.store.flush().catch(() => {});
  }

  dispose() {
    return this._disposeForUnload();
  }
}

// -----------------------------------------------------------------------
// Pure helpers (exported for focused tests)

function customTemplateSummary(record) {
  const nodes = Array.isArray(record.workflow?.nodes) ? record.workflow.nodes : [];
  const description = record.description || '自定义研发流程';
  return {
    id: record.id,
    builtin: false,
    name: { zh: record.title, en: record.title },
    description: { zh: description, en: description },
    bestFor: { zh: description, en: description },
    tags: ['custom'],
    version: Math.max(1, Number(record.version) || 1),
    params: normalizeTemplateParams(record.params ?? []),
    nodeCount: nodes.length,
    gateCount: nodes.filter((node) => node?.type === 'human_gate').length,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function templateRecordView(record) {
  const summary = customTemplateSummary(record);
  return {
    ...structuredClone(record),
    nodeCount: summary.nodeCount,
    gateCount: summary.gateCount,
  };
}

export function runSummary(run) {
  const nodes = Object.values(run.nodes ?? {});
  const done = nodes.filter((node) => ['succeeded', 'failed', 'cancelled', 'skipped'].includes(node.status)).length;
  const pendingGates = [];
  for (const def of run.workflow?.nodes ?? []) {
    const node = run.nodes[def.id];
    if (def.type === 'human_gate' && node?.status === 'waiting_approval' && node.gate?.status === 'pending') {
      pendingGates.push({
        nodeId: def.id, title: def.title, instructions: def.instructions,
        checklist: Array.isArray(def.checklist) ? def.checklist : [],
        requireComment: def.requireComment === true,
        rejectTo: def.rejectTo ?? null,
      });
    }
  }
  const providers = [...new Set(nodes.map((node) => node.provider).filter(Boolean))];
  return {
    id: run.id, planId: run.planId, title: run.title, goal: run.goal, status: run.status,
    template: run.template, ...(run.templateName ? { templateName: run.templateName } : {}), workspace: run.workspace,
    createdAt: run.createdAt, updatedAt: run.updatedAt, startedAt: run.startedAt, endedAt: run.endedAt,
    progress: { done, total: nodes.length },
    pendingGates, providers,
    workspaceInfo: run.workspaceInfo ?? { mode: 'shared', available: false },
    autoReworkCount: run.autoReworks?.length ?? 0,
    budgetExceeded: run.budgetExceeded === true,
    usage: run.metrics?.tokens ?? { input: 0, output: 0, total: 0 },
    artifactCount: (run.artifacts ?? []).filter((artifact) => artifact.active !== false).length,
    source: run.source,
    ...(run.archivedAt ? { archivedAt: run.archivedAt } : {}),
    ...(run.pinned === true ? { pinned: true } : {}),
  };
}

/**
 * Read-only presentation DTO. Derived failure summaries are never persisted
 * over the raw error and evidence, which remain the source of truth.
 */
function presentRun(run) {
  const clone = structuredClone(run);
  let first = null;
  for (const [nodeId, node] of Object.entries(clone.nodes ?? {})) {
    if (node?.status !== 'failed') continue;
    const summary = buildFailureSummary({
      error: {
        name: 'NodeFailure', code: node.errorCode ?? '', message: node.error ?? '节点失败',
        ...(node.stderr ? { stderr: node.stderr } : {}),
        ...(Number.isInteger(node.exitCode) ? { exitCode: node.exitCode } : {}),
      },
      node: { ...node, id: nodeId },
      run: clone,
    });
    node.failureSummary = summary;
    first ??= summary;
  }
  if (first) clone.failureSummary = first;
  return clone;
}

function collectPendingGates(runs) {
  const result = [];
  for (const run of runs) {
    if (TERMINAL.has(run.status)) continue;
    for (const gate of runSummary(run).pendingGates) {
      result.push({ runId: run.id, runTitle: run.title, ...gate });
    }
  }
  return result;
}

function activeArtifactsForRun(run, nodeId) {
  return (run.artifacts ?? []).filter((artifact) => artifact.nodeId === nodeId && artifact.active !== false);
}

function requireId(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new LoopAutoGoError(`${field} 必须是非空字符串`, { code: 'BAD_REQUEST', status: 400 });
  }
  return value.trim();
}

function normalizeActor(value) {
  if (value && typeof value === 'object') {
    if (['host-peer', 'host-user'].includes(value.kind) && value.verified === true) {
      return {
        kind: value.kind, principalKind: String(value.principalKind ?? 'unknown').slice(0, 80),
        peerId: String(value.peerId ?? '').slice(0, 200),
        ...(typeof value.source === 'string' && value.source ? { source: value.source.slice(0, 120) } : {}),
        verified: true,
      };
    }
    if (value.kind === 'unverified-local') return { kind: 'unverified-local', verified: false };
  }
  return { kind: 'unverified-local', verified: false };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function sanitizeComment(comment) {
  if (comment === undefined || comment === null) return '';
  if (typeof comment !== 'string') throw new LoopAutoGoError('审核意见必须是文本', { code: 'INVALID_COMMENT' });
  const text = comment.trim();
  if (text.length > 4000) throw new LoopAutoGoError('审核意见不能超过 4000 个字符', { code: 'INVALID_COMMENT' });
  return text;
}

/**
 * Deterministic script node. Only workflows explicitly allowed by the user
 * and global settings can reach this function. The command is intentionally
 * authored by a human/agent in a custom workflow, not built from model output.
 */
async function runScriptNode({ command, workspace, artifactDir, signal, onStdout, onStderr, onActivity }) {
  const isWindows = process.platform === 'win32';
  const started = Date.now();
  const proc = await runProcess({
    file: isWindows ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh',
    args: isWindows ? ['/d', '/s', '/c', command] : ['-lc', command],
    cwd: workspace,
    env: { LOOPAUTOGO_ARTIFACT_DIR: artifactDir },
    stdinText: null,
    signal,
    onStdout, onStderr, onActivity,
    // cmd.exe must receive the authored command verbatim. Letting Node quote
    // the /c argument turns embedded quotes into backslash escapes that cmd
    // does not interpret, silently invoking a different command.
    windowsVerbatimArguments: isWindows,
  });
  if (signal?.aborted) throw signal.reason ?? abortError();
  if (proc.code !== 0) {
    const error = new LoopAutoGoError(`脚本退出码 ${proc.code ?? 'null'}${proc.stderr.trim() ? `：${clip(proc.stderr.trim(), 1500)}` : ''}`, { code: 'SCRIPT_FAILED' });
    error.exitCode = proc.code;
    error.stderr = proc.stderr.slice(-8000);
    throw error;
  }
  return {
    provider: 'script', model: 'deterministic', exitCode: 0,
    text: stripAnsi(proc.stdout || '脚本执行完成（无标准输出）'), stderr: stripAnsi(proc.stderr), usage: null,
    durationMs: Date.now() - started,
  };
}

function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

export function redactSecrets(text) {
  return String(text ?? '')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_KEY]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[REDACTED_KEY]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_KEY]')
    .replace(/\b(?:ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_KEY]')
    .replace(/(Authorization\s*[:=]\s*Basic\s+)[A-Za-z0-9+/=]{8,}/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|client[_-]?secret|private[_-]?key)\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1[REDACTED]');
}

function stripAnsi(text) {
  return String(text ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '');
}

function clip(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n…（已截断，原长度 ${value.length} 字符）`;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

function formatBytes(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / 1024 / 1024).toFixed(2)} MiB`;
}

function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}
