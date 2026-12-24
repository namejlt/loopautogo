import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { JsonStore, safeJoin } from './store.js';
import {
  DEFAULT_SETTINGS, cloneSettings, defaultWorkspace, publicSettings, validateSettings, assertExistingDir,
} from './settings.js';
import {
  generatePlanFromBrief, validateWorkflow, buildNodePrompt, ancestorsOf, descendantsOf, conversationToText,
  instantiateCustomTemplate, validateCustomTemplateWorkflow,
} from './planner.js';
import { builtinTemplateSummaries, BUILTIN_TEMPLATE_IDS } from './templates.js';
import { AdapterRegistry, resolveProviderForNode, runAgentProvider } from './adapters/index.js';
import { runProcess } from './adapters/process.js';
import { LoopAutoGoError, abortError, timeoutError, asLoopAutoGoError } from './errors.js';

const execFileAsync = promisify(execFile);
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
const MAX_OUTPUT = 32000;
const MAX_ERROR = 8000;
const MAX_EVENTS = 1500;
const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;
const MAX_CUSTOM_TEMPLATES = 50;
const CUSTOM_TEMPLATE_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * Durable orchestration service. The same instance backs UI RPC calls and
 * model-facing tools; only the bridge exposes the two human-only methods.
 */
export class OrchestratorEngine {
  constructor({ dataDir, registry = new AdapterRegistry(), now = () => Date.now(), idFactory } = {}) {
    if (!dataDir) throw new Error('dataDir is required');
    this.store = new JsonStore(dataDir);
    this.registry = registry;
    this.now = now;
    this.idFactory = idFactory ?? ((prefix) => `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`);
    this.settings = cloneSettings(DEFAULT_SETTINGS);
    this.plans = new Map();
    this.runs = new Map();
    this.customTemplates = new Map();
    this.controllers = new Map();
    this._ticking = new Set();
    this._tickAgain = new Set();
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
  }

  async _recoverRun(run) {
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
    const validated = validateCustomTemplateWorkflow(payload.workflow, this.settings);
    const at = this.now();
    const record = {
      id, title, description, workflow: validated.workflow,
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
    assertExistingDir(normalized.workspace, '工作目录');
    return this._createPlan(normalized);
  }

  async _createPlan(workflow) {
    const at = this.now();
    const plan = {
      id: this.idFactory('plan'),
      createdAt: at,
      updatedAt: at,
      ...structuredClone(workflow),
    };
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
    });
    assertExistingDir(workflow.workspace, '工作目录');
    const at = this.now();
    const run = {
      id: this.idFactory('run'),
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
    };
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
    return structuredClone(run);
  }

  async listRuns() {
    await this.ready;
    return [...this.runs.values()].map((run) => runSummary(run)).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getState(runId) {
    await this.ready;
    const providers = await this.detectProviders(false);
    const [plans, runs, templates] = await Promise.all([this.listPlans(), this.listRuns(), this.listTemplates()]);
    let run = null;
    if (runId) {
      const found = this.runs.get(runId);
      if (!found) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
      run = structuredClone(found);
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
      serverTime: this.now(),
    };
  }

  async control(runId, op) {
    await this.ready;
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    if (op === 'pause') return this._pause(run);
    if (op === 'resume') return this._resume(run);
    if (op === 'cancel') return this._cancel(run);
    if (op === 'retry') return this._retryRun(run);
    throw new LoopAutoGoError(`未知控制操作：${op}`, { code: 'INVALID_OPERATION' });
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
    this._pushEvent(run, 'run/resumed', '运行已继续');
    run.updatedAt = this.now();
    await this._persistRun(run);
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  async _cancel(run) {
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
    const entries = this._controllerEntries(run.id);
    for (const entry of entries) entry.controller.abort(abortError('用户取消了运行'));
    if (entries.length) {
      // Keep ownership until the tree is confirmed closed. taskkill can take
      // noticeably longer under CPU pressure; an early return would let a
      // retry/delete race the previous process and artifact directory.
      const settled = await this._awaitControllerEntries(entries, 10000);
      if (!settled) {
        this._pushEvent(run, 'log', '取消信号已发出，但仍有子进程尚未确认退出；请等待其结束后再重试或删除');
        await this._persistRun(run);
      }
    }
    return structuredClone(run);
  }

  async _retryRun(run) {
    if (!['failed', 'cancelled'].includes(run.status)) {
      throw new LoopAutoGoError('只有失败或已取消的运行可以重试', { code: 'INVALID_STATE', status: 409 });
    }
    if (this._controllerEntries(run.id).length) {
      throw new LoopAutoGoError('上一轮的子进程仍在退出，请稍后再重试', { code: 'RUN_STOPPING', status: 409 });
    }
    for (const node of Object.values(run.nodes)) {
      if (node.status === 'failed' || node.status === 'cancelled') {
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
    delete node.exitCode;
    delete node.model;
    delete node.usage;
    delete node.gate;
    delete node.prompt;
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
      if (!TERMINAL.has(run.status) && run.status !== 'paused') {
        const ready = this._readyNodes(run);
        for (const def of ready) {
          if (def.type === 'human_gate') this._openGate(run, def);
        }
        let active = Object.values(run.nodes).filter((node) => node.status === 'running').length;
        const cap = Math.max(1, Math.min(Number(this.settings.maxParallel) || 2, Number(run.policy?.maxParallel) || 2));
        for (const def of ready) {
          if (def.type === 'human_gate') continue;
          if (active >= cap) break;
          if (run.nodes[def.id].status !== 'pending') continue;
          this._startNode(run, def);
          active += 1;
        }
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

  _readyNodes(run) {
    const defs = run.workflow?.nodes ?? [];
    return defs.filter((def) => {
      const node = run.nodes[def.id];
      return node?.status === 'pending' && (def.dependsOn ?? []).every((dep) => run.nodes[dep]?.status === 'succeeded');
    });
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
    delete node.interrupted;
    node.artifacts = [];
    node.provider = def.type === 'script' ? 'script' : def.provider ?? 'auto';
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
    const allSucceeded = nodes.length > 0 && nodes.every((node) => node.status === 'succeeded');
    if (allSucceeded) {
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
    const artifactDir = path.join(this.store.artifactsDir, run.id, nodeId, `attempt-${attempt}`);
    try {
      await fs.mkdir(artifactDir, { recursive: true });
      let result;
      if (def.type === 'script') {
        if (!(this.settings.allowScriptNodes && run.policy?.allowScripts)) {
          throw new LoopAutoGoError('脚本节点未获允许：需要在设置中开启 allowScriptNodes，并在计划中允许脚本', { code: 'SCRIPT_DISABLED' });
        }
        node.provider = 'script';
        result = await runScriptNode({ command: def.command, workspace: run.workspace, artifactDir, signal: controller.signal });
      } else {
        const provider = await resolveProviderForNode(def.provider, this.settings, this.registry);
        if (!this._isLive(run, nodeId, attempt)) return;
        node.provider = provider;
        const history = node.history.at(-1);
        if (history && history.status === 'running') history.provider = provider;
        const dependencyOutputs = this._dependencyOutputs(run, def);
        const prompt = buildNodePrompt({
          workflow: run.workflow,
          node: def,
          workspace: run.workspace,
          artifactDir,
          dependencyOutputs,
          reworkFeedback: run.reworkFeedback?.[def.id] ?? [],
          attempt,
        });
        node.prompt = prompt;
        await this._persistRun(run);
        result = await runAgentProvider({
          provider, prompt, workspace: run.workspace, artifactDir, node, nodeDef: def,
          attempt, goal: run.goal, signal: controller.signal, settings: this.settings, registry: this.registry,
        });
      }
      if (!this._isLive(run, nodeId, attempt)) return;
      node.exitCode = result.exitCode ?? 0;
      node.output = clip(redactSecrets(stripAnsi(result.text ?? '')), MAX_OUTPUT);
      node.stderr = clip(redactSecrets(stripAnsi(result.stderr ?? '')), MAX_ERROR);
      node.provider = result.provider ?? node.provider;
      node.model = result.model ?? '';
      node.usage = result.usage ?? null;
      await this._collectNodeArtifacts(run, def, node, attempt, artifactDir, result);
      if (!this._isLive(run, nodeId, attempt)) return;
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
      }
      run.updatedAt = ended;
      this._pushEvent(run, 'node/succeeded', `节点完成：${def.title}`, {
        nodeId, attempt, data: { provider: node.provider, durationMs: node.durationMs, artifacts: node.artifacts.length },
      });
      await this._persistRun(run);
    } catch (error) {
      if (!this._isLive(run, nodeId, attempt)) return;
      const message = clip(redactSecrets(error?.message ?? String(error)), MAX_ERROR);
      const ended = this.now();
      node.stderr = clip(redactSecrets(stripAnsi(error?.stderr ?? '')), MAX_ERROR) || node.stderr || '';
      node.exitCode = Number.isInteger(error?.exitCode) ? error.exitCode : node.exitCode;
      const history = node.history.at(-1);
      const maxAttempts = Math.max(1, Number(def.maxAttempts ?? run.policy?.maxAttempts ?? this.settings.maxAttempts ?? 1));
      if (history && history.status === 'running') {
        history.endedAt = ended;
        history.error = clip(message, 2000);
        history.durationMs = Math.max(0, ended - (history.startedAt ?? ended));
      }
      if (node.attempt < maxAttempts && !this.disposed) {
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
        node.endedAt = ended;
        node.durationMs = Math.max(0, ended - (node.startedAt ?? ended));
        if (history && history.status === 'running') history.status = 'failed';
        run.updatedAt = ended;
        this._pushEvent(run, 'node/failed', `节点失败：${def.title}`, {
          nodeId, attempt, data: { error: clip(message, 1200) },
        });
      }
      await this._persistRun(run);
    } finally {
      clearTimeout(timer);
      try { resolveDone?.(); } catch {}
      if (this.controllers.get(key) === entry) this.controllers.delete(key);
      if (!this.disposed) queueMicrotask(() => this._tick(runId));
    }
  }

  _isLive(run, nodeId, attempt) {
    const node = run.nodes[nodeId];
    return Boolean(node && node.status === 'running' && node.attempt === attempt);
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

  async approveGate(runId, nodeId, comment = '') {
    await this.ready;
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    const clean = sanitizeComment(comment);
    const def = run.workflow.nodes.find((node) => node.id === nodeId && node.type === 'human_gate');
    if (!def) throw new LoopAutoGoError('指定节点不是人工审核关口', { code: 'NOT_A_GATE' });
    if (def.requireComment === true && !clean) {
      throw new LoopAutoGoError('该人工关口通过时必须填写审核意见/审批依据', { code: 'APPROVAL_COMMENT_REQUIRED' });
    }
    if (TERMINAL.has(run.status)) {
      throw new LoopAutoGoError('运行已经结束，不能再审批该关口', { code: 'RUN_ENDED', status: 409 });
    }
    const node = run.nodes[nodeId];
    if (run.status === 'cancelled' || !node || node.status !== 'waiting_approval' || node.gate?.status !== 'pending') {
      throw new LoopAutoGoError('该人工关口当前不在待审核状态', { code: 'GATE_NOT_PENDING', status: 409 });
    }
    const at = this.now();
    node.gate = { ...node.gate, status: 'approved', decidedAt: at, decidedBy: 'user', comment: clean };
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
    run.gateHistory.push({ gateId: nodeId, gateTitle: def.title, decision: 'approved', comment: clean, at, attempt: node.attempt });
    run.updatedAt = at;
    this._pushEvent(run, 'gate/approved', `人工审核通过：${def.title}${clean ? `（${clip(clean, 120)}）` : ''}`, { nodeId, attempt: node.attempt });
    await this._persistRun(run);
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  async rejectGate(runId, nodeId, { targetNodeId, comment } = {}) {
    await this.ready;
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
    const stillRunning = [...resetIds].filter((id) => run.nodes[id]?.status === 'running');
    if (stillRunning.length) {
      throw new LoopAutoGoError('退回范围仍有并行节点在运行，请等待其结束（或先暂停让当前尝试收尾）后再退回', {
        code: 'NODES_RUNNING', status: 409, details: { nodes: stillRunning },
      });
    }
    const at = this.now();
    run.gateHistory ??= [];
    run.gateHistory.push({ gateId: nodeId, gateTitle: def.title, decision: 'rejected', comment: clean, targetNodeId: target, at, attempt: node.attempt });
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
    if (!this.disposed) queueMicrotask(() => this._tick(run.id));
    return structuredClone(run);
  }

  _deactivateNodeArtifacts(run, nodeId) {
    for (const artifact of run.artifacts) {
      if (artifact.nodeId === nodeId && artifact.active !== false) artifact.active = false;
    }
  }

  // ---------------------------------------------------------------------
  // Artifacts and report

  async _collectNodeArtifacts(run, def, node, attempt, artifactDir, result) {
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
    await this._captureGitArtifacts(run, def, node, attempt, artifactDir, relativeBase, at);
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

  async _captureGitArtifacts(run, def, node, attempt, artifactDir, relativeBase, at) {
    let isRepo = false;
    try {
      const probe = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
        cwd: run.workspace, timeout: 4000, windowsHide: true, maxBuffer: 64 * 1024,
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
        cwd: run.workspace, timeout: 8000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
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
        cwd: run.workspace, timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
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
    const at = this.now();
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
    lines.push(`- 开始：${new Date(run.startedAt).toLocaleString('zh-CN', { hour12: false })}`);
    lines.push(`- 结束：${new Date(run.endedAt ?? at).toLocaleString('zh-CN', { hour12: false })}`);
    lines.push('');
    lines.push('## 节点结果');
    lines.push('');
    lines.push('| 节点 | 类型 | 执行器 | 尝试 | 耗时 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const def of run.workflow.nodes) {
      const node = run.nodes[def.id];
      lines.push(`| ${escapeCell(def.title)} | ${def.type} | ${escapeCell(node.provider ?? '—')} | ${node.attempt} | ${formatDuration(node.durationMs)} |`);
    }
    lines.push('');
    lines.push('## 人工审核记录');
    if (run.gateHistory?.length) {
      for (const item of run.gateHistory) {
        lines.push(`- ${new Date(item.at).toLocaleString('zh-CN', { hour12: false })} · ${item.decision === 'approved' ? '通过' : `退回 ${item.targetNodeId}`} · ${item.gateTitle}${item.comment ? `：${item.comment}` : ''}`);
      }
    } else {
      lines.push('- 本次运行未设置人工审核关口。');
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
    const run = this.runs.get(runId);
    if (!run) throw new LoopAutoGoError(`找不到运行：${runId}`, { code: 'RUN_NOT_FOUND', status: 404 });
    if (!TERMINAL.has(run.status)) throw new LoopAutoGoError('运行仍在进行，需先取消才能删除', { code: 'RUN_ACTIVE', status: 409 });
    if (this._controllerEntries(runId).length) {
      throw new LoopAutoGoError('仍有子进程尚未确认退出，暂不能删除该运行', { code: 'RUN_STOPPING', status: 409 });
    }
    this.runs.delete(runId);
    this._tickAgain.delete(runId);
    const artifactRoot = path.resolve(this.store.artifactsDir, runId);
    if (isInside(path.resolve(this.store.artifactsDir), artifactRoot)) {
      await this.store.enqueue(() => fs.rm(artifactRoot, { recursive: true, force: true }));
    }
    await this.store.enqueue(() => fs.rm(this._runFile(runId), { force: true }));
    return { id: runId };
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
  const done = nodes.filter((node) => ['succeeded', 'failed', 'cancelled'].includes(node.status)).length;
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
    artifactCount: (run.artifacts ?? []).filter((artifact) => artifact.active !== false).length,
    source: run.source,
  };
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
async function runScriptNode({ command, workspace, artifactDir, signal }) {
  const isWindows = process.platform === 'win32';
  const started = Date.now();
  const proc = await runProcess({
    file: isWindows ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh',
    args: isWindows ? ['/d', '/s', '/c', command] : ['-lc', command],
    cwd: workspace,
    env: { LOOPAUTOGO_ARTIFACT_DIR: artifactDir },
    stdinText: null,
    signal,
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
