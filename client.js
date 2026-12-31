/*
 * loopautogo — DSH Web client plugin.
 * Plain browser JavaScript: no JSX, no build step, no external dependencies.
 */
window.__ModuleLoader__.load({
    id: 'dsh-loopautogo',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useMemo, useCallback } = React;

    const PANEL_NAME = 'loopautogo';
    const PANEL_NAME_EN = 'loopautogo';
    let hostLocale = '';
    const localeListeners = new Set();
    function setHostLocale(value) {
      if (typeof value !== 'string' || !value || value === hostLocale) return;
      hostLocale = value;
      localeListeners.forEach((listener) => { try { listener(); } catch (_) {} });
    }

    function detectLang() {
      try {
        const nav = typeof navigator !== 'undefined' ? navigator : null;
        const raw = hostLocale || (nav && (nav.language || (nav.languages && nav.languages[0]))) || 'zh-CN';
        return /^zh\b|^zh-/i.test(String(raw)) ? 'zh' : 'en';
      } catch (_) {
        if (hostLocale) return /^zh\b|^zh-/i.test(hostLocale) ? 'zh' : 'en';
        return 'zh';
      }
    }
    function localeOf(lang) {
      return lang === 'zh' ? 'zh-CN' : 'en-US';
    }
    function copy() {
      return COPY[detectLang()];
    }
    let pendingLaunchDraft = null;
    const launchListeners = new Set();
    function queueLaunchDraft(draft) {
      pendingLaunchDraft = draft;
      launchListeners.forEach((listener) => { try { listener(); } catch (_) {} });
    }
    function blockText(blocks, kinds) {
      if (!Array.isArray(blocks)) return '';
      return blocks.filter((block) => block && (kinds.includes(block.type) || kinds.includes(block.kind)) && typeof block.text === 'string')
        .map((block) => block.text).join('\n').trim();
    }
    function conversationFromChat(chat, sessionId) {
      const nodes = (chat && chat.legacy && chat.legacy.nodes) || [];
      const turns = [];
      let latestUser = '';
      for (const node of nodes) {
        if (!node) continue;
        if (node.kind === 'user' || node.kind === 'steering') {
          const text = blockText(node.content, ['text']);
          if (text) { turns.push({ role: 'user', text }); latestUser = text; }
        } else if (node.kind === 'assistant') {
          const text = blockText(node.blocks, ['text']);
          if (text) turns.push({ role: 'assistant', text });
        }
      }
      let out = '';
      const kept = [];
      for (let i = turns.length - 1; i >= 0; i -= 1) {
        const prefix = (turns[i].role === 'user' ? '用户：' : '助手：');
        const chunk = prefix + turns[i].text;
        if (out.length + chunk.length + 2 > 29000 && kept.length > 0) break;
        kept.unshift(chunk);
        out = chunk + (out ? '\n\n' + out : '');
      }
      return { conversation: out.slice(-29000), goal: latestUser.slice(0, 240), title: firstGoalLine(latestUser, 60), sessionId: sessionId || undefined };
    }
    function fmt(template, vars) {
      return String(template).replace(/\{(\w+)\}/g, function (_, key) {
        return vars && vars[key] !== undefined ? String(vars[key]) : '';
      });
    }

    const COPY = {
      zh: {
        brand: {
          title: 'loopautogo',
          subtitle: '从对话到交付 · 多 Agent 并行 · 人工把关',
          local: '本机运行',
          newPlan: '从对话生成编排',
          refresh: '刷新',
          refreshAria: '刷新编排状态',
        },
        tabs: { aria: 'loopautogo 导航', desk: '编排台', runs: '运行记录', settings: '设置' },
        common: {
          close: '关闭', cancel: '取消', confirm: '确认', retry: '重试', save: '保存设置', saving: '保存中…',
          discard: '丢弃更改', loading: '加载中…', preview: '预览', download: '下载', downloading: '下载中…',
          open: '打开', delete: '删除', refresh: '刷新', optional: '可选', none: '—', dismiss: '关闭通知',
          closePreview: '关闭预览', expand: '展开', collapse: '收起', back: '返回',
        },
        errors: {
          network: '无法连接 loopautogo RPC。请确认插件 Host 已启用，然后重试。',
          forbidden: '请求被 Host 拒绝（403）。请从已认证的 DSH 页面重试。',
          unavailable: 'loopautogo 服务暂不可用（503）。请稍后重试或重新加载页面。',
          request: 'loopautogo 请求失败。',
          invalidJson: 'loopautogo 返回了无法解析的响应。',
          initTitle: '无法加载编排台',
          initDesc: '未能从本机 Host 读取状态。请检查 loopautogo 插件是否已在 DSH 中启用，然后重试。',
          connectionBanner: '状态刷新失败：{message} 当前显示上次成功的数据。',
          detailUnavailable: '无法显示该运行详情',
          detailUnavailableHint: '选择其他运行，或刷新后重试。',
          statusAria: '错误通知',
        },
        toasts: {
          planSaved: '计划已保存（未启动）。',
          planDeleted: '未启动的计划已删除。',
          runStarted: '编排已生成并开始运行。',
          approved: '审核已通过，流程继续。',
          rejected: '已退回返工，将重新执行所选上游节点。',
          deleted: '运行及其产物已删除。',
          paused: '运行已暂停。', resumed: '运行已继续。', cancelled: '运行已取消。', retried: '运行已重试。',
        },
        statuses: {
          pending: '待执行', running: '运行中', waiting_approval: '待审核', paused: '已暂停',
          succeeded: '成功', failed: '失败', cancelled: '已取消', skipped: '已跳过',
        },
        roles: {
          architect: '架构师', builder: '开发工程师', tester: '测试工程师', reviewer: '独立评审员',
          reporter: '交付汇总员', human: '人工审核员', custom: '自定义', script: '脚本',
        },
        nodeTypes: { agent: 'Agent', human_gate: '人工关口', script: '脚本节点' },
        templates: { standard: '标准交付', quick: '快速执行', custom: '自定义' },
        providerNames: {
          auto: '自动选择可用 CLI', mock: 'mock · 验收 / 演示', 'claude-code': 'Claude Code',
          codex: 'Codex CLI', opencode: 'OpenCode', dsh: 'DeepSeek Harness', script: '脚本',
        },
        sources: { conversation: '对话', brief: '需求摘要', manual: '手动', plan: '计划' },
        workspace: {
          title: '工作区隔离', worktree: 'Git worktree 隔离', shared: '共享目录',
          integrationBranch: '集成分支', integrationPath: '工作区路径', baseCommit: '基线提交', reason: '隔离说明',
          checkpoint: '检查点', checkpointNone: '尚无检查点', checkpointCount: '{n} 个检查点',
          autoRework: '自动返工', autoReworkCount: '{n} 次', budget: '运行预算', budgetOk: '预算未超限',
          budgetPaused: '预算已暂停', budgetExceeded: '预算已暂停：运行预算已用尽。继续将覆盖预算标记。',
          budgetOverridden: '预算已超限 · 已覆盖标记', tokenUsage: '运行 Token 用量',
          inputToken: '输入', outputToken: '输出', totalToken: '合计',
        },
        metrics: {
          title: '运行指标', subtitle: '本机聚合的运行质量、Token 与返工情况。',
          total: '运行总数', succeeded: '成功', failed: '失败', cancelled: '已取消', successRate: '成功率',
          avgDuration: '平均耗时', totalTokens: 'Token 总量', tokenSplit: '输入 {input} · 输出 {output}',
          autoReworks: '自动返工', manualReworks: '人工退回', budgetPauses: '预算暂停', totalRetries: '自动重试',
          title_attr: '',
        },
        diagnostics: {
          copy: '复制诊断信息', copying: '正在收集诊断信息…', toolTitle: '诊断工具',
          toolDesc: '收集脱敏后的运行、设置与执行器探测快照，用于排查问题。',
          runDesc: '复制当前运行的脱敏诊断快照。', copied: '诊断信息已复制到剪贴板。',
          fallbackTitle: '诊断信息（手动复制）', fallbackHint: '剪贴板不可用，请全选文本框内容并手动复制。',
          textAria: '脱敏诊断信息', close: '关闭诊断信息', failed: '收集诊断信息失败：{message}',
        },
        desk: {
          queueTitle: '任务队列', queueCount: '{n} 个运行',
          queueHint: '每 1.5 秒自动刷新 · 点击切换运行', pending: '待审核',
          pendingReviewAria: '有 loopautogo 运行等待人工审核，点击打开待审核运行',
          emptyEyebrow: '从一段需求开始',
          emptyTitle: '把对话变成可交付的编排',
          emptyDesc: 'loopautogo 把需求拆成带依赖的任务图，按并发上限调度多个 Agent，在关键关口停下来等你决定，并汇总每一步的产物。',
          flow: { conversation: '对话', plan: '计划', parallel: '并行 Agent', review: '人工审核', artifacts: '产物' },
          emptyCta: '从对话生成编排',
          emptyHint: '不会自动跳过人工审核；Agent 无法代替你批准。',
          selectHint: '从左侧选择一个运行查看详情。',
          loadingDetail: '正在加载运行详情…',
          runEyebrow: '运行详情', runGoal: '目标', metaWorkspace: '工作目录', metaExecutor: '执行器',
          metaTemplate: '模板', metaStarted: '开始时间', metaDuration: '耗时', metaUpdated: '更新时间',
          progress: '节点进度', progressAria: '节点进度 {done} / {total}',
          gateSummary: '{n} 个人工关口等待你的决定',
          gatePausedHint: '运行当前处于暂停状态。审核决定会被记录，但需点击“继续”才会调度后续节点。',
          chatLaunch: '生成编排', chatLaunchAria: '用当前对话创建 loopautogo 编排并打开已预填的创建弹窗',
          pause: '暂停', resume: '继续', cancelRun: '取消运行', retryRun: '重试', deleteRun: '删除运行',
          confirmDeleteTitle: '删除这个运行？',
          confirmDeleteDesc: '将永久删除运行 {id} 及其全部产物，无法恢复。',
          confirmDeleteOk: '确认删除',
          runningElapsed: '进行中', totalNodes: '{n} 个节点',
          savedTitle: '已保存但未启动的计划', savedCount: '{n} 个',
          savedStart: '启动', savedDelete: '删除',
          savedConfirm: '删除这个未启动的计划？', savedConfirmOk: '确认删除',
          savedNodes: '{n} 个节点', savedSavedAt: '保存于 {time}',
        },
        approval: {
          eyebrow: '等待你的决定', note: '仅你本人可批准，Agent 不能审批。',
          approve: '通过并继续', reject: '退回返工', confirmReject: '确认退回返工', cancelReject: '取消退回',
          targetLabel: '退回目标节点',
          targetHint: '选择需要重新执行的上游节点；它及其下游节点会被重置。',
          commentLabel: '审核意见（退回时必填）',
          commentPlaceholder: '通过可选填；退回请写明需要修改的具体内容…',
          commentRequired: '退回返工必须填写具体的修改意见。',
          targetRequired: '请选择要退回的上游节点。',
          checklistTitle: '人工审核检查清单',
          checklistHint: '请逐项核查后决定；清单只作审核提示，不会自动判定通过。',
          approvalCommentRequired: '该人工关口要求通过时也必须填写审批依据或同意理由。',
          commentLabelRequired: '审核意见 / 审批依据（通过和退回均必填）',
          noCandidates: '没有可退回的非人工上游节点，请改为通过或取消运行。',
          upstreamLabel: '上游与产物提示', upstreamNone: '没有上游节点', upstreamCount: '{title} · {n} 个产物',
          defaultRejectHint: '默认退回：{title}', defaultBadge: '默认', round: '第 {n} 次审核',
          pauseHint: '运行已暂停，审核后请点击“继续”。',
          checklistRequired: '请逐项确认检查清单。',
          checklistProgress: '已确认 {done} / {total} 项',
          checklistRequiredTag: '须逐项确认',
          automaticReworkHistory: '最近自动返工',
          automaticReworkEntry: '{from} → {to} · {time}',
          automaticReworkComment: '返工说明：{comment}',
          gateLatestError: '最近错误：{message}',
        },
        dag: {
          title: '任务 DAG', subtitle: '按依赖分层 · 同层并行', stage: '阶段 {n}', parallel: '{n} 路并行',
          nodeAria: '查看节点：{title}（{status}）', depends: '依赖：{deps}', noNodes: '计划中没有节点。',
          attempt: '尝试 {n}', gateTag: '人工关口',
          condition: '条件边：{value}', conditionsAria: '条件边：{value}', autoReworkTag: '自动返工 ×{n}',
          skippedTag: '已跳过', skippedSkip: '跳过',
        },
        node: {
          eyebrow: '节点详情', emptyTitle: '选择一个节点',
          emptyDesc: '点击 DAG 中的节点，查看执行器、提示词、输出、错误和当前产物。',
          role: '角色', executor: '执行器', model: '模型', attempt: '尝试次数', duration: '耗时',
          exitCode: '退出码', nodeId: '节点 ID', type: '节点类型',
          gateTitle: '人工审核结果', gateComment: '审核意见', gateTarget: '退回目标', gateAt: '决定时间',
          gateEmptyComment: '未填写意见。', gateRound: '第 {n} 次审核',
          reworkTitle: '返工反馈', reworkRound: '第 {n} 轮 · {from} · {time}',
          prompt: '节点提示词', output: '输出', outputEmpty: '该节点尚无输出。', stderr: '标准错误 (stderr)',
          artifactsTitle: '当前产物', artifactsEmpty: '该节点尚无当前产物。',
          error: '节点错误', lastError: '上次尝试错误', retryNote: '节点会按策略自动重试。',
          workspaceAccess: '工作区访问', workspacePath: '工作区路径', sessionId: '会话 ID',
          checkpoint: '工作检查点', checkpointCommit: '提交', checkpointBranch: '分支', changedFiles: '变更文件',
          additions: '新增行', deletions: '删除行', diffStat: '+{insertions} -{deletions}',
          tokenUsage: 'Token 用量', tokenInput: '输入', tokenOutput: '输出', tokenTotal: '合计',
          resultTitle: '结构化执行结果', verdict: '结论', summary: '摘要', route: '路由',
          findings: '发现项', severity: '严重级别', checks: '检查项', checkPassed: '通过', checkFailed: '未通过',
          checkUnknown: '未知', noFindings: '无发现项。', noChecks: '无检查项。',
          liveLog: '实时活动', liveLogTail: '日志尾部', liveLogEmpty: '暂无实时日志。',
          liveLogAria: '节点实时活动日志尾部', lastActivity: '最后活动', heartbeat: '最近心跳',
          heartbeatOnly: '最近心跳：{time}', noActivity: '尚未收到活动或心跳。',
          autoReworkCount: '自动返工 {n} 次', rawResult: '原始结果',
        },
        artifacts: {
          title: '产物', subtitle: '仅显示当前有效版本 · 最终报告置顶',
          kinds: { contract: '交付文件', stdout: '执行记录', diff: '变更差异', stderr: '错误日志', report: '最终报告', other: '其他' },
          finalBadge: '最终报告', system: '系统', empty: '尚无当前产物。节点完成后会在这里汇总。',
          previewAria: '预览产物：{name}', downloadAria: '下载产物：{name}', downloadError: '下载失败：{message}',
          previewTitle: '产物预览', loading: '正在读取产物…', emptyText: '（文件内容为空）',
          binary: '该文件是二进制或暂不支持内联预览。可下载文件，或从本机路径打开：',
          imageFailed: '图片无法解码显示。可下载文件，或从本机路径打开：',
          localPath: '本地路径', size: '大小', mediaType: '类型', imageAlt: '产物图片：{name}',
          readError: '无法读取产物', emptyForPreview: '未选择产物。', units: ['B', 'KiB', 'MiB', 'GiB'],
        },
        timeline: {
          title: '事件时间线', count: '{n} 条事件', expand: '展开事件时间线', collapse: '收起事件时间线',
          showing: '显示最近 {n} 条，共 {total} 条', empty: '尚无事件。运行启动后会在这里记录进展。', unknown: '事件',
          kinds: {
            'run/created': '创建运行', 'run/started': '开始运行', 'run/paused': '暂停', 'run/resumed': '继续',
            'run/cancelled': '取消', 'run/recovered': '恢复', 'run/succeeded': '运行成功', 'run/failed': '运行失败',
            'node/queued': '节点排队', 'node/started': '节点开始', 'node/retry': '自动重试',
            'node/succeeded': '节点完成', 'node/failed': '节点失败', 'gate/waiting': '等待审核',
            'gate/approved': '审核通过', 'gate/rejected': '退回返工', 'artifact/collected': '收集产物',
            'report/generated': '生成报告', log: '日志',
            'node/activity': '节点活动', 'node/heartbeat': '节点心跳', 'node/skipped': '节点跳过',
            'review/auto-rework': '自动返工', 'budget/paused': '预算暂停', 'workspace/prepared': '准备工作区',
            'node/checkpoint': '保存检查点', 'node/merged': '合并节点改动', 'node/merge_failed': '合并失败',
          },
        },
        runs: {
          title: '运行记录', subtitle: '{n} 个运行 · 点击标题打开编排台',
          emptyTitle: '还没有运行记录', emptyDesc: '从一段对话或需求摘要生成编排，启动后会在这里留下可追溯的记录。',
          create: '从对话生成编排', colTitle: '标题', colStatus: '状态', colProgress: '进度',
          colProvider: '执行器', colUpdated: '更新时间', colDuration: '耗时', colArtifacts: '产物', colActions: '操作',
          openAria: '打开运行：{title}', deleteAria: '删除运行：{title}',
          confirmTitle: '确认删除运行？', confirmDesc: '将永久删除「{title}」及其 {n} 个产物，无法恢复。',
          confirmOk: '确认删除', pending: '待审核', progressAria: '运行进度 {done} / {total}',
        },
        settings: {
          title: '设置', subtitle: '设置保存在本机 $DSH_HOME/loopautogo，不会上传。',
          policyTitle: '运行策略', policyDesc: '控制默认执行器、并发上限、超时与中断恢复。',
          defaultProvider: '默认执行器',
          defaultProviderHint: '新建编排未指定执行器时使用；“自动选择”会取第一个已启用且可用的 CLI。',
          maxParallel: '全局并发上限', maxParallelHint: '1–8；运行还会受计划自身的并发上限约束。',
          nodeTimeout: '单节点超时（秒）', nodeTimeoutHint: '10–7200 秒。',
          maxAttempts: '节点最大尝试次数', maxAttemptsHint: '1–5 次（含首次）。',
          autoStart: '生成后立即运行新计划', autoStartDesc: '关闭后，从对话生成的计划只保存，不自动启动。',
          allowScripts: '允许脚本节点', allowScriptsDesc: '允许工作流运行脚本类型节点。',
          allowScriptsRisk: '默认关闭。脚本节点会执行任意命令，并拥有当前用户权限；仅在你信任工作流来源时开启。',
          autoResume: 'Host 重启后自动恢复中断运行', autoResumeDesc: '开启后自动继续；关闭时恢复为暂停，等你确认。',
          workspaceTitle: '工作目录与演示', defaultWorkspace: '默认工作目录（可选）',
        defaultWorkspaceHint: '留空时新建编排需在弹窗中填写项目绝对路径；保存的值必须是存在的绝对路径。',
          mockDelay: '模拟延迟（毫秒）', mockDelayHint: '0–10000 ms，仅 mock 执行器用于演示调度与并发。',
          dataDirLabel: '数据存储目录', dataDirValue: '$DSH_HOME/loopautogo（本地）',
          providersTitle: '执行器', providersDesc: '启用 Agent CLI，并配置可执行文件覆盖、模型与权限模式。',
          probeHint: '探测结果反映已保存的设置；修改后请保存并重新探测。',
          mockTitle: 'mock · 常驻可用执行器', mockDesc: '仅验收/演示，不调用模型。始终可用，无需安装。',
          detect: '重新探测', detecting: '探测中…', detected: '执行器探测完成。',
          installed: '已安装', notInstalled: '未安装', available: '可用', unavailable: '不可用',
          enabled: '已启用', disabled: '已在设置中禁用', enabledForUse: '启用此执行器',
          enableDesc: '允许被手动选择或由“自动选择”命中。',
          version: '版本', path: '路径', reason: '说明',
          executable: '可执行文件覆盖', model: '模型（可选）', modelPlaceholder: '留空使用 CLI 默认模型',
          defaultCmd: '默认命令：{cmd}', permission: '权限模式', noPermissionOptions: '该执行器没有可选权限模式。',
          riskSuffix: '（放宽权限）', riskyTitle: '权限已放宽',
          riskyNote: '该模式可能允许 CLI 修改更多文件或跳过确认。请确认任务、工作目录与提示词可信。',
          saved: '所有更改已保存', dirty: '有未保存的更改', settingsSaved: '设置已保存。',
          fixErrors: '请先修正标有提示的字段。',
          invalidInt: '{label} 必须是 {min}–{max} 的整数。',
          invalidWorkspace: '默认工作目录必须是绝对路径，或留空。',
          disabledDefault: '默认执行器当前已禁用，请先启用它，或改为“自动选择”。',
          detectFailed: '探测失败：{message}', saveFailed: '保存失败：{message}',
          providerUnknown: '未探测',
          workspaceMode: '工作区隔离模式',
          workspaceModeHint: '自动：有 Git 仓库时创建隔离 worktree，否则使用共享目录；也可强制 worktree 或共享目录。',
          workspaceModeAuto: '自动（Git 仓库优先 worktree）',
          workspaceModeWorktree: '始终使用 Git worktree',
          workspaceModeShared: '共享目录（不隔离）',
          idleTimeoutSec: '空闲超时（秒）', idleTimeoutSecHint: '30–3600 秒；节点超过该时间无活动会被判为空闲超时。',
          autoReworkMax: '自动返工上限', autoReworkMaxHint: '0–3 次；0 表示关闭自动返工。',
          maxTokensPerRun: '单次运行 Token 上限', maxTokensPerRunHint: '0 表示不限制；否则必须 ≥ 1000，按输入与输出 Token 合计。',
          invalidWorkspaceMode: '请选择有效的工作区隔离模式（auto / worktree / shared）。',
          invalidTokenLimit: '单次运行 Token 上限必须是 0，或不小于 1000 的整数。',
        },
        create: {
          title: '从对话生成编排',
          subtitle: '粘贴需求或对话摘要；loopautogo 会生成带依赖的工作流，并按你选择的执行器运行。',
          closeAria: '关闭新建编排弹窗',
          conversation: '对话内容或需求摘要',
          conversationPlaceholder: '例如：为一个待办事项 Web 应用设计并实现添加、完成和筛选功能，补充测试并给出验收报告。',
          conversationHint: '必填 · 最多 30,000 字符。首个非空行会作为简短目标，全文作为对话上下文。',
          fillSample: '填入演示需求',
          sample: '为一个待办事项 Web 应用设计并实现添加、完成和筛选功能，补充测试并给出验收报告。',
          titleLabel: '编排标题（可选）', titlePlaceholder: '留空则根据目标自动生成', titleHint: '最多 120 字符。',
          workspaceLabel: '工作目录', workspacePlaceholder: 'C:\\projects\\my-app 或 /home/me/project',
          workspaceHint: '必填 · 必须是本机已存在的绝对路径，Agent 将在此目录执行任务。',
          template: '流程模板', templateStandard: '标准交付',
          templateStandardDesc: '方案设计 → 开发实现 → 并行测试与评审 → 交付汇总',
          templateQuick: '快速执行', templateQuickDesc: '实现与验证 → 交付汇总（适合小改动）',
          provider: '执行器', providerAuto: '自动选择可用 CLI', providerMock: 'mock · 仅验收/演示，不调用模型',
          providerHint: '不可用的执行器仍可选择，启动时会返回明确错误。',
          providerCurrentUnavailable: '当前执行器不可用：{reason} 建议改用 mock，或先到设置中配置。',
          providerCurrentDisabled: '当前执行器已在设置中禁用，请到设置中启用或改选。',
          providerNoReal: '未检测到可用的 Agent CLI。仍可使用 mock（仅验收/演示，不调用模型），或先到设置中配置执行器。',
          approvalCheck: '包含人工验收', approvalDesc: '在交付汇总后添加人工关口；只有你本人能通过或退回。',
          startCheck: '生成后立即运行', startDesc: '取消勾选则只保存计划，不启动运行。',
          goalPreview: '将发送的简短目标：{goal}',
          requiredConversation: '请填写对话内容或需求摘要。',
          requiredWorkspace: '请填写工作目录。',
          workspaceAbsolute: '工作目录必须是绝对路径（例如 C:\\project 或 /home/me/project）。',
          submitting: '生成中…', submitStart: '生成并运行', submitOnly: '生成编排',
          retryStart: '重试启动', modifyPlan: '修改内容并重新生成',
          planSavedStartFailed: '计划已保存，但启动失败：{message}',
          planSavedRetryHint: '点击“重试启动”继续，计划不会重复创建；也可返回修改。',
          startFailed: '启动失败：{message}',
          demoPrefix: '【演示需求】',
          busyNote: '正在处理，请稍候…',
        },
      },
      en: {
        brand: {
          title: 'loopautogo', subtitle: 'Conversation to delivery · Parallel agents · Human gate',
          local: 'On this device', newPlan: 'Plan from conversation', refresh: 'Refresh', refreshAria: 'Refresh orchestration state',
        },
        tabs: { aria: 'loopautogo navigation', desk: 'Desk', runs: 'Run history', settings: 'Settings' },
        common: {
          close: 'Close', cancel: 'Cancel', confirm: 'Confirm', retry: 'Retry', save: 'Save settings', saving: 'Saving…',
          discard: 'Discard changes', loading: 'Loading…', preview: 'Preview', download: 'Download', downloading: 'Downloading…',
          open: 'Open', delete: 'Delete', refresh: 'Refresh', optional: 'optional', none: '—', dismiss: 'Dismiss notification',
          closePreview: 'Close preview', expand: 'Expand', collapse: 'Collapse', back: 'Back',
        },
        errors: {
          network: 'Cannot reach the loopautogo RPC. Check that the plugin host is enabled, then retry.',
          forbidden: 'The host rejected this request (403). Retry from an authenticated DSH page.',
          unavailable: 'loopautogo is temporarily unavailable (503). Retry shortly or reload the page.',
          request: 'loopautogo request failed.',
          invalidJson: 'loopautogo returned a response that could not be parsed.',
          initTitle: 'Unable to load the desk',
          initDesc: 'State could not be read from the local host. Check that loopautogo is enabled in DSH, then retry.',
          connectionBanner: 'State refresh failed: {message} Showing the last successful data.',
          detailUnavailable: 'This run could not be displayed',
          detailUnavailableHint: 'Select another run, or refresh and try again.',
          statusAria: 'Error notification',
        },
        toasts: {
          planSaved: 'Plan saved, not started.', planDeleted: 'Unstarted plan deleted.', runStarted: 'Orchestration generated and started.',
          approved: 'Approved. The run can continue.', rejected: 'Sent back for rework. The selected upstream node will run again.',
          deleted: 'Run and its artifacts deleted.',
          paused: 'Run paused.', resumed: 'Run resumed.', cancelled: 'Run cancelled.', retried: 'Run retried.',
        },
        statuses: {
          pending: 'Pending', running: 'Running', waiting_approval: 'Awaiting review', paused: 'Paused',
          succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped',
        },
        roles: {
          architect: 'Architect', builder: 'Builder', tester: 'Tester', reviewer: 'Independent reviewer',
          reporter: 'Delivery reporter', human: 'Human reviewer', custom: 'Custom', script: 'Script',
        },
        nodeTypes: { agent: 'Agent', human_gate: 'Human gate', script: 'Script node' },
        templates: { standard: 'Standard delivery', quick: 'Quick run', custom: 'Custom' },
        providerNames: {
          auto: 'Auto-select available CLI', mock: 'mock · acceptance / demo', 'claude-code': 'Claude Code',
          codex: 'Codex CLI', opencode: 'OpenCode', dsh: 'DeepSeek Harness', script: 'Script',
        },
        sources: { conversation: 'Conversation', brief: 'Brief', manual: 'Manual', plan: 'Plan' },
        workspace: {
          title: 'Workspace isolation', worktree: 'Git worktree isolation', shared: 'Shared directory',
          integrationBranch: 'Integration branch', integrationPath: 'Workspace path', baseCommit: 'Base commit', reason: 'Isolation note',
          checkpoint: 'Checkpoint', checkpointNone: 'No checkpoint yet', checkpointCount: '{n} checkpoints',
          autoRework: 'Auto rework', autoReworkCount: '{n} times', budget: 'Run budget', budgetOk: 'Within budget',
          budgetPaused: 'Budget paused', budgetExceeded: 'Budget paused: the run budget is exhausted. Continuing will override the budget marker.',
          budgetOverridden: 'Budget exceeded · marker overridden', tokenUsage: 'Run token usage',
          inputToken: 'input', outputToken: 'output', totalToken: 'total',
        },
        metrics: {
          title: 'Run metrics', subtitle: 'Aggregated completion quality, token use and rework on this machine.',
          total: 'Total runs', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled', successRate: 'Success rate',
          avgDuration: 'Average duration', totalTokens: 'Total tokens', tokenSplit: 'input {input} · output {output}',
          autoReworks: 'Auto reworks', manualReworks: 'Manual reworks', budgetPauses: 'Budget pauses', totalRetries: 'Auto retries',
          title_attr: '',
        },
        diagnostics: {
          copy: 'Copy diagnostics', copying: 'Collecting diagnostics…', toolTitle: 'Diagnostics tool',
          toolDesc: 'Collect a redacted snapshot of runs, settings and executor probes to troubleshoot issues.',
          runDesc: 'Copy a redacted diagnostics snapshot for this run.', copied: 'Diagnostics copied to the clipboard.',
          fallbackTitle: 'Diagnostics (copy manually)', fallbackHint: 'The clipboard is unavailable. Select the text below and copy it manually.',
          textAria: 'Redacted diagnostics', close: 'Close diagnostics', failed: 'Failed to collect diagnostics: {message}',
        },
        desk: {
          queueTitle: 'Run queue', queueCount: '{n} runs', queueHint: 'Auto-refreshes every 1.5 s · click to switch runs',
          pendingReviewAria: 'loopautogo runs await human review. Open the pending run.',
          pending: 'Needs review', emptyEyebrow: 'Start with a conversation',
          emptyTitle: 'Turn a conversation into a deliverable run',
          emptyDesc: 'loopautogo turns a request into a dependency graph, schedules agents under a concurrency limit, pauses at human gates, and gathers every artifact.',
          flow: { conversation: 'Conversation', plan: 'Plan', parallel: 'Parallel agents', review: 'Human review', artifacts: 'Artifacts' },
          emptyCta: 'Plan from conversation', emptyHint: 'Human review is never skipped automatically. Agents cannot approve for you.',
          selectHint: 'Select a run on the left to see its details.', loadingDetail: 'Loading run details…',
          runEyebrow: 'Run detail', runGoal: 'Goal', metaWorkspace: 'Workspace', metaExecutor: 'Executors',
          metaTemplate: 'Template', metaStarted: 'Started', metaDuration: 'Duration', metaUpdated: 'Updated',
          progress: 'Node progress', progressAria: 'Node progress {done} / {total}',
          gateSummary: '{n} human gate needs your decision', gatePausedHint: 'This run is paused. Your review is recorded, but click Resume to schedule what follows.',
          chatLaunch: 'Orchestrate', chatLaunchAria: 'Create a loopautogo orchestration from this conversation and open the prefilled dialog',
          pause: 'Pause', resume: 'Resume', cancelRun: 'Cancel run', retryRun: 'Retry', deleteRun: 'Delete run',
          confirmDeleteTitle: 'Delete this run?', confirmDeleteDesc: 'Run {id} and all of its artifacts will be permanently deleted.',
          confirmDeleteOk: 'Delete permanently', runningElapsed: 'in progress', totalNodes: '{n} nodes',
          savedTitle: 'Saved plans not yet started', savedCount: '{n} plans',
          savedStart: 'Start', savedDelete: 'Delete',
          savedConfirm: 'Delete this unstarted plan?', savedConfirmOk: 'Delete plan',
          savedNodes: '{n} nodes', savedSavedAt: 'Saved {time}',
        },
        approval: {
          eyebrow: 'Your decision is required', note: 'Only you can approve. Agents cannot approve for you.',
          approve: 'Approve and continue', reject: 'Send back for rework', confirmReject: 'Confirm rework', cancelReject: 'Cancel rework',
          targetLabel: 'Rework target node', targetHint: 'Choose an upstream node to rerun. It and its downstream nodes will be reset.',
          commentLabel: 'Review comment (required for rework)',
          commentPlaceholder: 'Optional for approval; describe exactly what must change when sending back…',
          commentRequired: 'A specific comment is required when sending work back.',
          targetRequired: 'Choose an upstream node to send work back to.',
          checklistTitle: 'Review checklist',
          checklistHint: 'Check each item before deciding; the checklist is a prompt, not an automatic quality verdict.',
          approvalCommentRequired: 'This gate requires an approval rationale or comment even when approving.',
          commentLabelRequired: 'Review comment / approval rationale (required for approve and rework)',
          noCandidates: 'No non-human upstream node is available. Approve, or cancel the run.',
          upstreamLabel: 'Upstream and artifact hints', upstreamNone: 'No upstream nodes',
      upstreamCount: '{title} · {n} artifacts', defaultRejectHint: 'Default target: {title}', defaultBadge: 'default', round: 'Review attempt {n}',
          pauseHint: 'The run is paused. Click Resume after reviewing.',
          checklistRequired: 'Please confirm every checklist item.',
          checklistProgress: '{done} of {total} confirmed',
          checklistRequiredTag: 'Confirm each item',
          automaticReworkHistory: 'Recent automatic rework',
          automaticReworkEntry: '{from} → {to} · {time}',
          automaticReworkComment: 'Rework note: {comment}',
          gateLatestError: 'Latest error: {message}',
        },
        dag: {
          title: 'Task DAG', subtitle: 'Layered by dependency · parallel within a layer', stage: 'Stage {n}',
          parallel: '{n} parallel', nodeAria: 'Inspect node: {title} ({status})', depends: 'Depends on: {deps}',
          noNodes: 'The plan has no nodes.', attempt: 'attempt {n}', gateTag: 'Human gate',
          condition: 'Conditional edge: {value}', conditionsAria: 'Conditional edges: {value}', autoReworkTag: 'Auto rework ×{n}',
          skippedTag: 'Skipped', skippedSkip: 'skip',
        },
        node: {
          eyebrow: 'Node detail', emptyTitle: 'Select a node',
          emptyDesc: 'Click a node in the DAG to inspect its executor, prompt, output, errors and current artifacts.',
          role: 'Role', executor: 'Executor', model: 'Model', attempt: 'Attempts', duration: 'Duration',
          exitCode: 'Exit code', nodeId: 'Node ID', type: 'Node type',
          gateTitle: 'Human review result', gateComment: 'Review comment', gateTarget: 'Rework target',
          gateAt: 'Decided at', gateEmptyComment: 'No comment was entered.', gateRound: 'Review attempt {n}',
          reworkTitle: 'Rework feedback', reworkRound: 'Round {n} · {from} · {time}',
          prompt: 'Node prompt', output: 'Output', outputEmpty: 'This node has no output yet.', stderr: 'Standard error (stderr)',
          artifactsTitle: 'Current artifacts', artifactsEmpty: 'This node has no current artifacts.',
          error: 'Node error', lastError: 'Last attempt error', retryNote: 'The node will be retried according to policy.',
          workspaceAccess: 'Workspace access', workspacePath: 'Workspace path', sessionId: 'Session ID',
          checkpoint: 'Work checkpoint', checkpointCommit: 'Commit', checkpointBranch: 'Branch', changedFiles: 'Changed files',
          additions: 'Insertions', deletions: 'Deletions', diffStat: '+{insertions} -{deletions}',
          tokenUsage: 'Token usage', tokenInput: 'input', tokenOutput: 'output', tokenTotal: 'total',
          resultTitle: 'Structured execution result', verdict: 'Verdict', summary: 'Summary', route: 'Route',
          findings: 'Findings', severity: 'Severity', checks: 'Checks', checkPassed: 'Passed', checkFailed: 'Failed',
          checkUnknown: 'Unknown', noFindings: 'No findings.', noChecks: 'No checks.',
          liveLog: 'Live activity', liveLogTail: 'log tail', liveLogEmpty: 'No live log yet.',
          liveLogAria: 'Node live activity log tail', lastActivity: 'Last activity', heartbeat: 'Latest heartbeat',
          heartbeatOnly: 'Latest heartbeat: {time}', noActivity: 'No activity or heartbeat yet.',
          autoReworkCount: 'Auto rework ×{n}', rawResult: 'Raw result',
        },
        artifacts: {
          title: 'Artifacts', subtitle: 'Current versions only · final report first',
          kinds: { contract: 'Contract', stdout: 'Run log', diff: 'Diff', stderr: 'Error log', report: 'Final report', other: 'Other' },
          finalBadge: 'Final report', system: 'System', empty: 'No current artifacts yet. They will be collected here as nodes finish.',
          previewAria: 'Preview artifact: {name}', downloadAria: 'Download artifact: {name}', downloadError: 'Download failed: {message}',
          previewTitle: 'Artifact preview', loading: 'Reading artifact…', emptyText: '(empty file)',
          binary: 'This file is binary or cannot be previewed inline. Download it, or open it from the local path:',
          imageFailed: 'The image could not be decoded. Download it, or open it from the local path:',
          localPath: 'Local path', size: 'Size', mediaType: 'Media type', imageAlt: 'Artifact image: {name}',
          readError: 'Unable to read artifact', emptyForPreview: 'No artifact selected.', units: ['B', 'KiB', 'MiB', 'GiB'],
        },
        timeline: {
          title: 'Event timeline', count: '{n} events', expand: 'Expand event timeline', collapse: 'Collapse event timeline',
          showing: 'Showing the latest {n} of {total}', empty: 'No events yet. Progress will appear here once the run starts.', unknown: 'Event',
          kinds: {
            'run/created': 'Run created', 'run/started': 'Run started', 'run/paused': 'Paused', 'run/resumed': 'Resumed',
            'run/cancelled': 'Cancelled', 'run/recovered': 'Recovered', 'run/succeeded': 'Run succeeded', 'run/failed': 'Run failed',
            'node/queued': 'Node queued', 'node/started': 'Node started', 'node/retry': 'Auto retry',
            'node/succeeded': 'Node finished', 'node/failed': 'Node failed', 'gate/waiting': 'Awaiting review',
            'gate/approved': 'Approved', 'gate/rejected': 'Sent back for rework', 'artifact/collected': 'Artifact collected',
            'report/generated': 'Report generated', log: 'Log',
            'node/activity': 'Node activity', 'node/heartbeat': 'Node heartbeat', 'node/skipped': 'Node skipped',
            'review/auto-rework': 'Automatic rework', 'budget/paused': 'Budget paused', 'workspace/prepared': 'Workspace prepared',
            'node/checkpoint': 'Checkpoint saved', 'node/merged': 'Node changes merged', 'node/merge_failed': 'Merge failed',
          },
        },
        runs: {
          title: 'Run history', subtitle: '{n} runs · click a title to open it on the desk',
          emptyTitle: 'No runs yet', emptyDesc: 'Generate an orchestration from a conversation or brief. Started runs leave an inspectable record here.',
          create: 'Plan from conversation', colTitle: 'Title', colStatus: 'Status', colProgress: 'Progress', colProvider: 'Executors',
          colUpdated: 'Updated', colDuration: 'Duration', colArtifacts: 'Artifacts', colActions: 'Actions',
          openAria: 'Open run: {title}', deleteAria: 'Delete run: {title}',
          confirmTitle: 'Delete this run?', confirmDesc: '“{title}” and its {n} artifacts will be permanently deleted.',
          confirmOk: 'Delete permanently', pending: 'Needs review', progressAria: 'Run progress {done} / {total}',
        },
        settings: {
          title: 'Settings', subtitle: 'Settings are stored locally at $DSH_HOME/loopautogo and never uploaded.',
          policyTitle: 'Run policy', policyDesc: 'Control the default executor, concurrency, timeouts and interruption recovery.',
          defaultProvider: 'Default executor',
          defaultProviderHint: 'Used when a new plan leaves the executor unspecified. Auto picks the first enabled, available CLI.',
          maxParallel: 'Global concurrency limit', maxParallelHint: '1–8. A run is also limited by its plan concurrency.',
          nodeTimeout: 'Node timeout (seconds)', nodeTimeoutHint: '10–7200 seconds.',
          maxAttempts: 'Maximum node attempts', maxAttemptsHint: '1–5 attempts including the first.',
          autoStart: 'Start new plans immediately', autoStartDesc: 'When off, a plan generated from conversation is saved but not started.',
          allowScripts: 'Allow script nodes', allowScriptsDesc: 'Allow script-type nodes to run in workflows.',
          allowScriptsRisk: 'Off by default. Script nodes execute arbitrary commands with your user privileges. Enable only for workflows you trust.',
          autoResume: 'Resume interrupted runs after host restart', autoResumeDesc: 'When off, interrupted runs recover as paused and wait for you.',
          workspaceTitle: 'Workspace and demo', defaultWorkspace: 'Default workspace (optional)',
        defaultWorkspaceHint: 'Leave empty to enter the project path in the Create dialog. A saved value must be an existing absolute path.',
          mockDelay: 'Simulated delay (ms)', mockDelayHint: '0–10000 ms. Used only by mock to demonstrate scheduling and concurrency.',
          dataDirLabel: 'Data directory', dataDirValue: '$DSH_HOME/loopautogo (local)',
          providersTitle: 'Executors', providersDesc: 'Enable agent CLIs and configure command overrides, models and permission modes.',
          probeHint: 'Probe results reflect saved settings. After editing, save and probe again.',
          mockTitle: 'mock · always-available executor', mockDesc: 'Acceptance / demo only. Does not call a model. Always available, no installation needed.',
          detect: 'Probe again', detecting: 'Probing…', detected: 'Executor probe finished.',
          installed: 'Installed', notInstalled: 'Not installed', available: 'Available', unavailable: 'Unavailable',
          enabled: 'Enabled', disabled: 'Disabled in settings', enabledForUse: 'Enable this executor', enableDesc: 'Allow manual selection and auto-selection.',
          version: 'Version', path: 'Path', reason: 'Reason',
          executable: 'Executable override', model: 'Model (optional)', modelPlaceholder: 'Empty uses the CLI default model',
          defaultCmd: 'Default command: {cmd}', permission: 'Permission mode', noPermissionOptions: 'No permission modes for this executor.',
          riskSuffix: ' (broadened)', riskyTitle: 'Permissions broadened',
          riskyNote: 'This mode may let the CLI change more files or skip confirmations. Make sure the task, workspace and prompt are trusted.',
          saved: 'All changes saved', dirty: 'Unsaved changes', settingsSaved: 'Settings saved.',
          fixErrors: 'Fix the highlighted fields first.',
          invalidInt: '{label} must be an integer from {min} to {max}.',
          invalidWorkspace: 'Default workspace must be an absolute path, or empty.',
          disabledDefault: 'The default executor is disabled. Enable it first, or choose Auto.',
          detectFailed: 'Probe failed: {message}', saveFailed: 'Save failed: {message}', providerUnknown: 'Not probed',
          workspaceMode: 'Workspace isolation mode',
          workspaceModeHint: 'Auto uses an isolated worktree for Git repositories and the shared directory otherwise; you can also force either mode.',
          workspaceModeAuto: 'Auto (prefer worktree for Git repositories)',
          workspaceModeWorktree: 'Always use a Git worktree',
          workspaceModeShared: 'Shared directory (no isolation)',
          idleTimeoutSec: 'Idle timeout (seconds)', idleTimeoutSecHint: '30–3600 seconds; a node with no activity for this long is treated as idle-timed-out.',
          autoReworkMax: 'Automatic rework limit', autoReworkMaxHint: '0–3 times; 0 disables automatic rework.',
          maxTokensPerRun: 'Token limit per run', maxTokensPerRunHint: '0 means unlimited; otherwise it must be ≥ 1000, counting input and output tokens together.',
          invalidWorkspaceMode: 'Choose a valid workspace isolation mode (auto / worktree / shared).',
          invalidTokenLimit: 'The per-run token limit must be 0 or an integer of at least 1000.',
        },
        create: {
          title: 'Plan from conversation',
          subtitle: 'Paste a request or conversation summary. loopautogo builds a dependency-aware workflow and runs it with your chosen executor.',
          closeAria: 'Close new orchestration dialog',
          conversation: 'Conversation or requirement summary',
          conversationPlaceholder: 'Example: Design and implement add, complete and filter features for a to-do web app, add tests and produce an acceptance report.',
          conversationHint: 'Required · up to 30,000 characters. The first non-empty line becomes the short goal; the full text becomes conversation context.',
          fillSample: 'Fill demo request',
          sample: 'Design and implement add, complete and filter features for a to-do web app, add tests and produce an acceptance report.',
          titleLabel: 'Orchestration title (optional)', titlePlaceholder: 'Leave empty to derive one from the goal', titleHint: 'Up to 120 characters.',
          workspaceLabel: 'Workspace', workspacePlaceholder: 'C:\\projects\\my-app or /home/me/project',
          workspaceHint: 'Required · an existing absolute local path where agents will work.',
          template: 'Workflow template', templateStandard: 'Standard delivery',
          templateStandardDesc: 'Design → build → parallel test and review → delivery summary',
          templateQuick: 'Quick run', templateQuickDesc: 'Build and verify → delivery summary (for small changes)',
          provider: 'Executor', providerAuto: 'Auto-select an available CLI', providerMock: 'mock · acceptance/demo only, no model call',
          providerHint: 'Unavailable executors remain selectable; starting will return a clear error.',
          providerCurrentUnavailable: 'The selected executor is unavailable: {reason} Use mock instead, or configure it in Settings.',
          providerCurrentDisabled: 'The selected executor is disabled in Settings. Enable it or pick another one.',
          providerNoReal: 'No available agent CLI was detected. You can still use mock (acceptance/demo, no model call), or configure an executor in Settings.',
          approvalCheck: 'Include human acceptance', approvalDesc: 'Adds a human gate after the delivery summary. Only you can approve or send back.',
          startCheck: 'Start immediately after generation', startDesc: 'Uncheck to save the plan without starting a run.',
          goalPreview: 'Short goal to send: {goal}',
          requiredConversation: 'Enter a conversation or requirement summary.',
          requiredWorkspace: 'Enter a workspace.',
          workspaceAbsolute: 'Workspace must be an absolute path (for example C:\\project or /home/me/project).',
          submitting: 'Generating…', submitStart: 'Generate and run', submitOnly: 'Generate plan',
          retryStart: 'Retry start', modifyPlan: 'Edit and generate a new plan',
          planSavedStartFailed: 'The plan was saved, but starting failed: {message}',
          planSavedRetryHint: 'Click Retry start to continue without creating a duplicate plan, or go back and edit.',
          startFailed: 'Start failed: {message}', demoPrefix: '[Demo request] ', busyNote: 'Working, please wait…',
        },
      },
    };

    // v0.4 additions live in one vocabulary so every new path ships both
    // languages without coupling older screens to the newer workflow features.
    const EXTRA_COPY = {
      zh: {
        paramsTitle: '模板参数', paramsHint: '按模板声明填写；只会提交当前模板声明的变量。', required: '必填',
        invalidNumber: '请输入有效数字。', invalidJson: '请输入有效 JSON。', invalidChoice: '请选择有效选项。',
        presetsTitle: '启动预设', presetsDesc: '保存冻结的工作流，用它生成新的草稿计划；不会自动启动，也不会改写已有运行。',
        presetName: '预设名称', presetSource: '来源计划或运行', savePreset: '保存预设', deletePreset: '删除预设',
        usePreset: '使用预设', noPresets: '还没有启动预设。', noSources: '保存预设需要先有一个计划或运行。',
        presetSaved: '预设已保存', presetLaunched: '已生成预设草稿计划', presetDeleted: '预设已删除', duplicatePlan: '复制为草稿计划',
        duplicateRun: '复制为草稿计划', copiedDraft: '已复制为草稿计划', recentTemplate: '使用最近模板', recentApplied: '已填入最近使用的模板与字段',
        inboxTitle: '待我审核', inboxDesc: '来自所有运行的人工审批集中在这里；打开后仍需在原审批卡逐项检查，不会自动批准。',
        noInbox: '目前没有等待你审核的节点。', waiting: '已等待', openGate: '前往审批', risk: '风险', budget: '预算',
        artifacts: '产物', identity: '审批身份 / 来源', identityUnknown: '本机未验证身份', suspicious: '显示异常',
        notifyTitle: '离页通知', notifyDesc: '仅在你点击授权后，页面存活且检测到新的待审节点时显示浏览器通知；离开页面后不承诺送达。',
        notifyEnable: '启用浏览器通知', notifyBlocked: '浏览器未授予通知权限；页面内收件箱仍会更新。', notifyUnsupported: '此浏览器不支持通知。',
        rerunTitle: '重跑节点', rerunDesc: '先预览影响，再确认重跑。只重跑此节点的下游闭包；旧 attempt 作为只读历史保留。',
        selectNode: '选择要重跑的节点', previewRerun: '预览影响', previewStale: '修改了重跑字段，请重新预览。',
        instruction: '补充指令（可选）', provider: '执行器（可选）', model: '模型（可选）', effort: 'Effort（可选）',
        modelHint: '仅显示服务端返回的能力；未知或未声明时不伪造模型列表。',
        executionHint: '留空沿用服务端默认；显式填写会先按执行器能力校验，不支持或降级会如实记录。',
        sideEffects: '副作用确认', affected: '受影响的下游节点',
        rerunConfirm: '我了解重跑会影响上述节点并可能覆盖工作区产物，确认重跑', confirmRerun: '确认重跑', rerunDone: '节点重跑已提交',
        rerunUnavailable: '当前服务端尚未提供节点重跑能力。', rerunNoPreview: '必须先取得有效预览并确认影响，不能绕过二次确认。',
        previewExpired: '预览已过期，请重新预览。', noEligibleNodes: '没有可重跑的失败或已完成节点。', attempts: '历史尝试（只读）',
        rerunNow: '重跑此节点', cancel: '取消', close: '关闭',
        deliveryTitle: '交付设置', deliveryDesc: '默认全部关闭。只保存本地/远端名称、布尔开关；不保存 Token、密码或私钥，也不会自动合并。',
        deliveryLocal: '仅在本地保存产物', deliveryGithub: 'GitHub 交付', remote: '远端名称', draftPr: '创建草稿 PR（不自动合并）',
        watchChecks: '观察 CI 检查', createIssue: '创建交付 Issue', deliverySaved: '交付设置已保存',
        deliveryUnavailable: '当前服务端不支持该交付动作，工作流仍保持默认关闭。', deliverNow: '交付', refreshDelivery: '刷新交付状态',
        deliveryStatus: '交付状态', deliveryNotRun: '尚未交付', deliveryMode: '交付模式', deliveryBranch: '分支', deliveryPr: '草稿 PR', deliveryChecks: 'CI',
        deliveryPermissions: '服务端返回的权限或可用性', deliveryIssue: '创建交付 Issue', noMerge: 'LoopAutoGo 不会自动合并 PR。',
        capabilities: '执行器能力', capabilityUnknown: '未知（不猜测模型）', capabilityUnavailable: '该能力不可用，将沿用旧执行器行为或请求服务端降级。',
        preflight: '预检', runPreflight: '预检配置', preflightUnavailable: '当前服务端未提供预检能力，仍可提交并保留原始错误。',
        preflightOk: '预检通过', preflightBlocked: '预检发现阻塞项', reason: '原因', impact: '影响', advice: '建议', rerunScope: '重跑范围', applyAdvice: '按建议调整',
        failureTitle: '结构化失败摘要', noFailure: '暂无服务端结构化失败摘要。', retryFailed: '只重跑失败节点',
        historyFilters: '历史查询', search: '搜索标题、目标或 ID', status: '状态', all: '全部', archivedOnly: '仅归档',
        activeOnly: '未归档', pinnedOnly: '仅置顶', loadMore: '加载更多', archive: '归档', restore: '恢复', cleanup: '清理历史', cleanupPreview: '预览清理',
        cleanupConfirm: '确认清理', cleanupHint: '先预览候选、可释放字节与确认 token；不会清理待审/置顶或受保护的运行。', cleanupDone: '历史清理完成',
        historyUnavailable: '服务端分页不可用，显示现有 state 的兼容结果。', serverPagination: '服务端分页', localFallback: '本地兼容列表',
        nodeLog: '加载节点日志', nodeLogUnavailable: '按需节点日志接口尚未提供；下方仍显示现有节点输出，不会重复轮询。', nodeLogLoaded: '节点日志已加载',
        unknownAction: '当前服务端尚未提供此动作', confirmSideEffectsGeneric: '我确认理解此操作的影响',
        cleanupUnavailable: '当前服务端尚未提供预览或执行清理的能力；未发送清理请求。', cleanupTitle: '清理前请核对候选',
        historySearch: '搜索', historyStatus: '状态筛选', historyAllStatuses: '全部状态', historyArchived: '仅看归档',
        historyApply: '查询', historyPager: '历史分页', historyPrevious: '上一页', historyNext: '下一页', historyEmpty: '没有符合条件的历史记录。',
        copyDraft: '复制为草稿', draftCopiedHint: '角色、字段与工作流配置保留；生成停止的草稿，不自动启动、不改写原计划，审批仍按原规则触发。',
        preflightNeedsDraft: '请先在当前对话框生成草稿计划，再运行只读预检。',
        preflightAdvice: '建议优先修正预检阻塞项，再重跑受影响的节点或重新提交。', preflightScope: '节点重跑范围将在预览中列出，不能跳过二次确认。',
      },
      en: {
        paramsTitle: 'Template parameters', paramsHint: 'Fill the fields declared by this template; only declared variables are submitted.', required: 'Required',
        invalidNumber: 'Enter a valid number.', invalidJson: 'Enter valid JSON.', invalidChoice: 'Choose a valid option.',
        presetsTitle: 'Launch presets', presetsDesc: 'Save a frozen workflow and use it to create a new draft plan. It never auto-starts or edits existing runs.',
        presetName: 'Preset name', presetSource: 'Source plan or run', savePreset: 'Save preset', deletePreset: 'Delete preset',
        usePreset: 'Use preset', noPresets: 'No launch presets yet.', noSources: 'Save a preset after creating at least one plan or run.',
        presetSaved: 'Preset saved', presetLaunched: 'Draft plan created from preset', presetDeleted: 'Preset deleted', duplicatePlan: 'Copy as draft plan',
        duplicateRun: 'Copy as draft plan', copiedDraft: 'Copied as a draft plan', recentTemplate: 'Use recent template', recentApplied: 'Recent template and fields filled in',
        inboxTitle: 'Awaiting my review', inboxDesc: 'Human approvals from every run are collected here. Open the original approval card and check it manually; nothing is auto-approved.',
        noInbox: 'Nothing is waiting for your review.', waiting: 'Waiting', openGate: 'Open approval', risk: 'Risk', budget: 'Budget',
        artifacts: 'Artifacts', identity: 'Approver identity / source', identityUnknown: 'Identity not verified locally', suspicious: 'Display anomaly',
        notifyTitle: 'Background-page notifications', notifyDesc: 'Only after you grant permission, while this page stays alive, and when a new pending node appears. Delivery after leaving the page is not promised.',
        notifyEnable: 'Enable browser notifications', notifyBlocked: 'Browser notification permission is not granted; the in-page inbox still updates.', notifyUnsupported: 'This browser does not support notifications.',
        rerunTitle: 'Rerun node', rerunDesc: 'Preview the impact before confirming. Only this node and its downstream closure rerun; old attempts stay as read-only history.',
        selectNode: 'Node to rerun', previewRerun: 'Preview impact', previewStale: 'Rerun fields changed; preview again.',
        instruction: 'Additional instruction (optional)', provider: 'Executor (optional)', model: 'Model (optional)', effort: 'Effort (optional)',
        modelHint: 'Only server-reported capabilities are shown; unknown models are never invented.',
        executionHint: 'Leave empty for the server default. Explicit values are validated against executor capabilities; unsupported requests or downgrades are recorded truthfully.',
        sideEffects: 'Confirm side effects', affected: 'Affected downstream nodes',
        rerunConfirm: 'I understand the rerun affects the nodes above and may overwrite workspace artifacts; confirm rerun', confirmRerun: 'Confirm rerun', rerunDone: 'Node rerun submitted',
        rerunUnavailable: 'This server does not provide node rerun yet.', rerunNoPreview: 'A valid preview and explicit impact confirmation are required; there is no shortcut.',
        previewExpired: 'The preview expired; preview again.', noEligibleNodes: 'No failed or completed node is eligible to rerun.', attempts: 'Attempt history (read only)',
        rerunNow: 'Rerun this node', cancel: 'Cancel', close: 'Close',
        deliveryTitle: 'Delivery settings', deliveryDesc: 'Everything is off by default. Only local/remote names and booleans are saved; no token, password or key is stored, and no auto-merge occurs.',
        deliveryLocal: 'Save artifacts locally only', deliveryGithub: 'GitHub delivery', remote: 'Remote name', draftPr: 'Create draft PR (no auto-merge)',
        watchChecks: 'Watch CI checks', createIssue: 'Create delivery issue', deliverySaved: 'Delivery settings saved',
        deliveryUnavailable: 'This server does not support that delivery action; delivery remains off by default.', deliverNow: 'Deliver', refreshDelivery: 'Refresh delivery status',
        deliveryStatus: 'Delivery status', deliveryNotRun: 'Not delivered yet', deliveryMode: 'Delivery mode', deliveryBranch: 'Branch', deliveryPr: 'Draft PR', deliveryChecks: 'CI',
        deliveryPermissions: 'Server-reported permissions or availability', deliveryIssue: 'Create delivery issue', noMerge: 'LoopAutoGo never auto-merges a PR.',
        capabilities: 'Executor capabilities', capabilityUnknown: 'Unknown (no guessed models)', capabilityUnavailable: 'This capability is unavailable; the existing executor behavior applies or the server reports a downgrade.',
        preflight: 'Preflight', runPreflight: 'Preflight configuration', preflightUnavailable: 'This server has no preflight; you can still submit and see the original error.',
        preflightOk: 'Preflight passed', preflightBlocked: 'Preflight found blockers', reason: 'Reason', impact: 'Impact', advice: 'Advice', rerunScope: 'Rerun scope', applyAdvice: 'Apply advice',
        failureTitle: 'Structured failure summary', noFailure: 'No server-provided structured failure summary yet.', retryFailed: 'Rerun failed nodes only',
        historyFilters: 'History query', search: 'Search title, goal or ID', status: 'Status', all: 'All', archivedOnly: 'Archived only',
        activeOnly: 'Not archived', pinnedOnly: 'Pinned only', loadMore: 'Load more', archive: 'Archive', restore: 'Restore', cleanup: 'Clean history', cleanupPreview: 'Preview cleanup',
        cleanupConfirm: 'Confirm cleanup', cleanupHint: 'Preview candidates, reclaimable bytes and confirmation token first. Pending, pinned and protected runs are kept.', cleanupDone: 'History cleanup completed',
        historyUnavailable: 'Server pagination is unavailable; showing the compatible state snapshot.', serverPagination: 'Server pagination', localFallback: 'Local compatible list',
        nodeLog: 'Load node log', nodeLogUnavailable: 'The on-demand node log API is unavailable; existing node output stays below and is not polled repeatedly.', nodeLogLoaded: 'Node log loaded',
        unknownAction: 'This server does not provide this action yet', confirmSideEffectsGeneric: 'I understand the impact of this operation',
        cleanupUnavailable: 'This server cannot preview or execute cleanup yet; no cleanup request was sent.', cleanupTitle: 'Review cleanup candidates',
        historySearch: 'Search', historyStatus: 'Status filter', historyAllStatuses: 'All statuses', historyArchived: 'Archived only',
        historyApply: 'Search', historyPager: 'History pages', historyPrevious: 'Previous', historyNext: 'Next', historyEmpty: 'No matching history.',
        copyDraft: 'Copy as draft', draftCopiedHint: 'Roles, fields and workflow are kept; this creates a stopped draft plan and never starts it, edits the source or weakens approval gates.',
        preflightNeedsDraft: 'Create a draft plan with this dialog first, then run read-only preflight.',
        preflightAdvice: 'Fix blocking preflight findings first, then rerun affected nodes or resubmit.', preflightScope: 'The node rerun scope is listed in preview; it cannot skip explicit confirmation.',
      },
    };
    function extraCopy() { return EXTRA_COPY[detectLang() === 'zh' ? 'zh' : 'en']; }
    function errorMessage(err) { return err && err.message ? err.message : String(err); }
    function extraRpcUnavailable(err) { return Boolean(err && ['UNKNOWN_ACTION', 'NOT_FOUND', 'METHOD_NOT_ALLOWED'].includes(err.code)); }

    const RPC_URL = (() => {
      try {
        return new URL('api/loopautogo/rpc', document.baseURI).toString();
      } catch (_) {
        return 'api/loopautogo/rpc';
      }
    })();

    async function rpc(action, payload, signal) {
      const t = copy();
      let res;
      try {
        res = await fetch(RPC_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-loopautogo': '1' },
          credentials: 'same-origin',
          cache: 'no-store',
          body: JSON.stringify(Object.assign({ action: action }, payload || {})),
          signal: signal,
        });
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        const err = new Error(t.errors.network);
        err.code = 'NETWORK';
        throw err;
      }
      let data = null;
      try {
        data = await res.json();
      } catch (_) {
        data = null;
      }
      if (res.ok && data && data.ok === true) return data.value;
      const serverError = data && data.error && typeof data.error === 'object' ? data.error : {};
      let message;
      if (res.status === 403) {
        message = t.errors.forbidden + (serverError.message ? ' ' + serverError.message : '');
      } else if (res.status === 503) {
        message = t.errors.unavailable + (serverError.message ? ' ' + serverError.message : '');
      } else if (serverError.message) {
        message = 'HTTP ' + res.status + ' · ' + serverError.message;
      } else if (res.ok) {
        message = t.errors.invalidJson;
      } else {
        message = t.errors.request + ' HTTP ' + res.status + (res.statusText ? ' ' + res.statusText : '');
      }
      const err = new Error(message);
      err.code = serverError.code || 'HTTP_' + res.status;
      err.status = res.status;
      err.details = serverError.details;
      throw err;
    }

    const DEFAULT_COMMANDS = { 'claude-code': 'claude', codex: 'codex', opencode: 'opencode', dsh: 'dsh' };
    const PROVIDER_IDS = ['claude-code', 'codex', 'opencode', 'dsh'];
    const RISKY_PERMISSIONS = { bypassPermissions: true, 'danger-full-access': true };
    const FALLBACK_PERMISSIONS = {
      'claude-code': ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'],
      codex: ['read-only', 'workspace-write', 'danger-full-access'],
      opencode: ['safe', 'auto'],
      dsh: ['workspace-write', 'danger-full-access'],
    };
    const TERMINAL_STATUSES = { succeeded: true, failed: true, cancelled: true, skipped: true };
    const EVENT_META = {
      'run/created': ['file', 'idle'], 'run/started': ['play', 'brand'], 'run/paused': ['pause', 'warn'],
      'run/resumed': ['play', 'brand'], 'run/cancelled': ['square', 'idle'], 'run/recovered': ['refresh', 'warn'],
      'run/succeeded': ['check', 'success'], 'run/failed': ['alert', 'error'], 'node/queued': ['clock', 'idle'],
      'node/started': ['play', 'brand'], 'node/retry': ['refresh', 'warn'], 'node/succeeded': ['check', 'success'],
      'node/failed': ['alert', 'error'], 'gate/waiting': ['lock', 'warn'], 'gate/approved': ['shield', 'success'],
      'gate/rejected': ['refresh', 'warn'], 'artifact/collected': ['file', 'brand'],
      'report/generated': ['file', 'success'], log: ['terminal', 'idle'],
      'node/activity': ['message', 'idle'], 'node/heartbeat': ['clock', 'idle'], 'node/skipped': ['chevronRight', 'idle'],
      'review/auto-rework': ['refresh', 'warn'], 'budget/paused': ['pause', 'warn'],
      'workspace/prepared': ['folder', 'brand'], 'node/checkpoint': ['check', 'brand'],
      'node/merged': ['check', 'success'], 'node/merge_failed': ['alert', 'error'],
    };

    function statusTone(status) {
      if (status === 'running') return 'brand';
      if (status === 'waiting_approval' || status === 'paused') return 'warn';
      if (status === 'succeeded') return 'success';
      if (status === 'failed') return 'error';
      return 'idle';
    }
    function statusLabel(status, t) {
      return (t.statuses && t.statuses[status]) || status || '—';
    }
    function roleLabel(role, t) {
      return (t.roles && t.roles[role]) || role || '—';
    }
    function providerLabel(id, t) {
      if (!id) return '—';
      return (t.providerNames && t.providerNames[id]) || id;
    }
    function templateLabel(id, t) {
      return (t.templates && t.templates[id]) || id || '—';
    }
    function kindLabel(kind, t) {
      return (t.artifacts.kinds && t.artifacts.kinds[kind]) || t.artifacts.kinds.other;
    }
    function eventLabel(type, t) {
      return (t.timeline.kinds && t.timeline.kinds[type]) || t.timeline.unknown;
    }
    function formatBytes(size, t) {
      const n = Number(size);
      if (!Number.isFinite(n) || n < 0) return '—';
      const units = t.artifacts.units;
      let value = n;
      let unit = 0;
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
      }
      return (unit === 0 ? String(Math.round(value)) : value.toFixed(value >= 10 ? 1 : 2)) + ' ' + units[unit];
    }
    function formatDuration(ms) {
      const n = Number(ms);
      if (!Number.isFinite(n) || n < 0) return '—';
      if (n < 1000) return Math.round(n) + ' ms';
      if (n < 60000) return (n / 1000).toFixed(n < 10000 ? 2 : 1) + ' s';
      if (n < 3600000) return Math.floor(n / 60000) + 'm ' + Math.round((n % 60000) / 1000) + 's';
      return Math.floor(n / 3600000) + 'h ' + Math.floor((n % 3600000) / 60000) + 'm';
    }
    function finiteNumber(value) {
      if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
    function formatCount(value) {
      const n = finiteNumber(value);
      if (n === null) return '—';
      const rounded = Math.round(n);
      try { return rounded.toLocaleString(localeOf(detectLang())); } catch (_) { return String(rounded); }
    }
    function formatPercent(value) {
      const n = finiteNumber(value);
      if (n === null) return '—';
      const percent = n > 0 && n <= 1 ? n * 100 : n;
      const bounded = Math.max(0, Math.min(100, percent));
      return bounded.toFixed(1).replace(/\.0$/, '') + '%';
    }
    function verdictTone(value) {
      const v = String(value == null ? '' : value).toLowerCase();
      if (/(^|_)(pass|passed|success|succeeded|ok|approve|approved|green)(_|$)|^pass$/.test(v)) return 'success';
      if (/(fail|error|block|reject|critical|deny|red)/.test(v)) return 'error';
      if (/(warn|review|change|rework|pending|hold|needs)/.test(v)) return 'warn';
      if (/(info|note|skip)/.test(v)) return 'idle';
      return 'brand';
    }
    function severityTone(value) {
      const v = String(value == null ? '' : value).toLowerCase();
      if (/(critical|blocker|fatal|error|high|fail)/.test(v)) return 'error';
      if (/(warn|medium|moderate|major)/.test(v)) return 'warn';
      if (/(low|info|note|minor|ok|pass)/.test(v)) return 'brand';
      return 'idle';
    }
    function readableValue(value) {
      if (value === null || value === undefined) return '';
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      try { return JSON.stringify(value); } catch (_) { return String(value); }
    }
    function tokenParts(usage) {
      if (usage === null || usage === undefined) return null;
      if (typeof usage === 'number' || typeof usage === 'string') {
        const total = finiteNumber(usage);
        return total === null ? null : { input: null, output: null, total: total };
      }
      if (typeof usage !== 'object' || Array.isArray(usage)) return null;
      const input = finiteNumber(usage.input !== undefined ? usage.input : (usage.inputTokens !== undefined ? usage.inputTokens : usage.promptTokens));
      const output = finiteNumber(usage.output !== undefined ? usage.output : (usage.outputTokens !== undefined ? usage.outputTokens : usage.completionTokens));
      let total = finiteNumber(usage.total !== undefined ? usage.total : usage.totalTokens);
      if (total === null && (input !== null || output !== null)) total = (input || 0) + (output || 0);
      if (input === null && output === null && total === null) return null;
      return { input: input, output: output, total: total };
    }
    function localDate(value, lang, withSeconds) {
      const date = new Date(value);
      if (!value || !Number.isFinite(date.getTime())) return '—';
      try {
        return date.toLocaleString(localeOf(lang), {
          year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
          second: withSeconds ? '2-digit' : undefined, hour12: false,
        });
      } catch (_) {
        return date.toLocaleString();
      }
    }
    function shortDate(value, lang) {
      const date = new Date(value);
      if (!value || !Number.isFinite(date.getTime())) return '—';
      try {
        return date.toLocaleString(localeOf(lang), {
          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
        });
      } catch (_) {
        return date.toLocaleString();
      }
    }
    function clockTime(value, lang) {
      const date = new Date(value);
      if (!value || !Number.isFinite(date.getTime())) return '--:--:--';
      try {
        return date.toLocaleTimeString(localeOf(lang), { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      } catch (_) {
        return '--:--:--';
      }
    }
    function clampText(text, max) {
      const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
      return s.length > max ? s.slice(0, max - 1) + '…' : s;
    }
    function looksAbsolute(value) {
      return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\/.test(value) || /^\//.test(value);
    }
    function firstGoalLine(text, max) {
      const line = String(text || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || String(text || '').trim();
      return line.length > max ? line.slice(0, max) : line;
    }
    function sameJson(a, b) {
      try {
        return JSON.stringify(a) === JSON.stringify(b);
      } catch (_) {
        return false;
      }
    }
    function clone(value) {
      try {
        return JSON.parse(JSON.stringify(value));
      } catch (_) {
        return value;
      }
    }
    function listOf(value) { return Array.isArray(value) ? value : []; }
    function templateParamDefs(template) {
      return listOf(template && template.params).filter((def) => def && typeof def.key === 'string' && def.key);
    }
    function initialTemplateValues(template) {
      const out = {};
      templateParamDefs(template).forEach((def) => { out[def.key] = def.default === undefined || def.default === null ? '' : String(def.default); });
      return out;
    }
    // Validate only variables declared by the selected template. The backend
    // remains authoritative; this mirrors its scalar constraint and gives
    // immediate field-level feedback before generatePlan.
    function validateTemplateVariables(template, rawValues, x) {
      const values = rawValues && typeof rawValues === 'object' ? rawValues : {};
      const variables = {};
      const errors = {};
      templateParamDefs(template).forEach((def) => {
        const value = values[def.key] === undefined || values[def.key] === null ? '' : String(values[def.key]);
        const type = String(def.type || 'string').toLowerCase();
        if (!value.trim()) {
          if (def.required) errors[def.key] = x.required;
          return;
        }
        if (type === 'number' || type === 'integer') {
          const number = Number(value);
          if (!Number.isFinite(number) || (type === 'integer' && !Number.isInteger(number))) { errors[def.key] = x.invalidNumber; return; }
          variables[def.key] = number;
        } else if (type === 'boolean') {
          if (value !== 'true' && value !== 'false') { errors[def.key] = x.invalidChoice; return; }
          variables[def.key] = value === 'true';
        } else if (type === 'enum' || type === 'select') {
          const choices = listOf(def.options || def.enum || def.choices).map((item) => String(typeof item === 'object' && item ? (item.value ?? item.id) : item));
          if (choices.length && !choices.includes(value)) { errors[def.key] = x.invalidChoice; return; }
          variables[def.key] = value;
        } else if (type === 'json' || type === 'object') {
          try { JSON.parse(value); variables[def.key] = value; } catch (_) { errors[def.key] = x.invalidJson; }
        } else {
          variables[def.key] = value;
        }
      });
      return { ok: Object.keys(errors).length === 0, variables: variables, errors: errors };
    }
    function buildLaunchDraft(base, patch) {
      const current = base && typeof base === 'object' ? base : {};
      const next = patch && typeof patch === 'object' ? patch : {};
      const out = Object.assign({}, current);
      ['title', 'workspace', 'template', 'provider'].forEach((key) => {
        if (typeof next[key] === 'string') out[key] = next[key];
      });
      // A copied draft may never weaken a source approval requirement and is
      // always a draft. The operator can still explicitly start it later.
      out.includeApproval = Boolean(current.includeApproval) || next.includeApproval === true;
      out.startNow = false;
      if (next.variables && typeof next.variables === 'object' && !Array.isArray(next.variables)) out.variables = Object.assign({}, next.variables);
      return out;
    }
    function rerunEligibleNodes(run) {
      const defs = listOf(run && run.workflow && run.workflow.nodes);
      return defs.filter((def) => {
        const terminal = Boolean(run && ['paused', 'succeeded', 'failed', 'cancelled'].includes(run.status));
        const pending = listOf(run && run.pendingGates).length > 0;
        if (!def || !def.id || def.type !== 'agent' || !terminal || pending) return false;
        const node = run.nodes && run.nodes[def.id];
        return Boolean(node && ['failed', 'succeeded'].includes(node.status));
      });
    }
    function rerunFieldKey(fields) {
      const source = fields && typeof fields === 'object' ? fields : {};
      return JSON.stringify(['instructions', 'provider', 'model', 'effort'].map((key) => [key, String(source[key] || '').trim()]));
    }
    function rerunPreviewToken(preview) {
      return preview && preview.previewId ? String(preview.previewId) : '';
    }
    function historyQueryParams(filters) {
      const value = filters && typeof filters === 'object' ? filters : {};
      const out = { limit: Number.isInteger(Number(value.limit)) ? Math.max(1, Math.min(100, Number(value.limit))) : 20 };
      if (typeof value.q === 'string' && value.q.trim()) out.q = value.q.trim().slice(0, 200);
      if (['running', 'paused', 'succeeded', 'failed', 'cancelled'].includes(value.status)) out.status = value.status;
      if (typeof value.archived === 'boolean') out.archived = value.archived;
      if (typeof value.cursor === 'string' && value.cursor) out.cursor = value.cursor;
      return out;
    }
    function safeDeliverySettings(value) {
      const source = value && typeof value === 'object' ? value : {};
      const out = { mode: source.mode === 'github' ? 'github' : 'local' };
      if (typeof source.remote === 'string' && /^[A-Za-z0-9._/-]{1,80}$/.test(source.remote.trim())) out.remote = source.remote.trim();
      ['createDraftPr', 'createIssue', 'watchChecks'].forEach((key) => {
        if (typeof source[key] === 'boolean') out[key] = source[key];
      });
      // Deliberately whitelist: no token/password/privateKey/credential field
      // can travel from the browser to saveSettings through this adapter.
      return out;
    }
    function gateNotificationKey(gate) {
      return gate ? [gate.runId || '', gate.nodeId || '', gate.attempt === undefined ? '' : gate.attempt].join(':') : '';
    }
    function newGateNotifications(previous, gates) {
      const seen = previous instanceof Set ? previous : new Set(listOf(previous));
      return listOf(gates).filter((gate) => {
        const key = gateNotificationKey(gate);
        return key && !seen.has(key);
      });
    }
    function approvalIdentity(gate) {
      const source = gate && (gate.decision || gate.actor || gate.identity || {});
      const name = source && (source.displayName || source.name || source.id || source.email);
      const origin = source && (source.source || source.provider || source.origin || source.channel);
      return { name: typeof name === 'string' && name ? name.slice(0, 160) : '', origin: typeof origin === 'string' && origin ? origin.slice(0, 80) : '', verified: Boolean(source && source.verified === true) };
    }
    function artifactIsActive(artifact) {
      return artifact && artifact.active !== false;
    }
    function pendingGateNodes(run) {
      if (!run || !run.workflow || !Array.isArray(run.workflow.nodes)) return [];
      return run.workflow.nodes.filter((def) => {
        if (!def || def.type !== 'human_gate') return false;
        const node = run.nodes && run.nodes[def.id];
        return Boolean(node && node.status === 'waiting_approval' && node.gate && node.gate.status === 'pending');
      });
    }
    function computeGateCandidates(run, gateDef) {
      const defs = (run && run.workflow && run.workflow.nodes) || [];
      const byId = new Map(defs.map((d) => [d.id, d]));
      const distances = new Map();
      const queue = [];
      const direct = (gateDef && gateDef.dependsOn) || [];
      direct.forEach((id) => {
        if (byId.has(id) && !distances.has(id)) {
          distances.set(id, 1);
          queue.push(id);
        }
      });
      while (queue.length) {
        const id = queue.shift();
        const def = byId.get(id);
        const deps = (def && def.dependsOn) || [];
        deps.forEach((dep) => {
          if (byId.has(dep) && !distances.has(dep)) {
            distances.set(dep, distances.get(id) + 1);
            queue.push(dep);
          }
        });
      }
      return Array.from(distances.entries())
        .map(([id, distance]) => ({ def: byId.get(id), distance: distance }))
        .filter((item) => item.def && item.def.type !== 'human_gate')
        .sort((a, b) => a.distance - b.distance || defs.indexOf(a.def) - defs.indexOf(b.def));
    }
    function computeDagLayers(nodes) {
      const defs = Array.isArray(nodes) ? nodes : [];
      const byId = new Map(defs.map((d) => [d.id, d]));
      const memo = new Map();
      const visiting = new Set();
      function level(id) {
        if (memo.has(id)) return memo.get(id);
        if (visiting.has(id)) return 0;
        visiting.add(id);
        const def = byId.get(id);
        let max = -1;
        ((def && def.dependsOn) || []).forEach((dep) => {
          if (byId.has(dep)) max = Math.max(max, level(dep));
        });
        visiting.delete(id);
        const value = max + 1;
        memo.set(id, value);
        return value;
      }
      const map = new Map();
      defs.forEach((def, index) => {
        const lv = level(def.id);
        if (!map.has(lv)) map.set(lv, []);
        map.get(lv).push({ def: def, index: index });
      });
      return Array.from(map.entries()).sort((a, b) => a[0] - b[0]).map(([lv, items]) => ({ level: lv, items: items }));
    }
    function eventMeta(type) {
      return EVENT_META[type] || ['info', 'idle'];
    }
    function safeBase64Bytes(b64) {
      const clean = String(b64 || '').replace(/\s+/g, '');
      const binary = atob(clean);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }
    function triggerBlobDownload(result, fallbackName) {
      const rawName = String(result.name || fallbackName || 'artifact.bin');
      const name = rawName.replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '') || 'artifact.bin';
      const bytes = safeBase64Bytes(result.base64);
      const blob = new Blob([bytes], { type: result.mediaType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      a.setAttribute('rel', 'noopener');
      document.body.appendChild(a);
      try {
        a.click();
      } finally {
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
    }

    const ICONS = {
      loop: [
        ['path', { d: 'M15.8 5.3 8.2 9.1' }], ['path', { d: 'M6.3 13.8 10 18.9' }],
        ['path', { d: 'M15.2 19.2 17 12.3' }], ['circle', { cx: 17.2, cy: 4.4, r: 2.1 }],
        ['circle', { cx: 5.8, cy: 11.8, r: 2.1 }], ['circle', { cx: 12.2, cy: 20, r: 2.1 }],
      ],
      plus: [['path', { d: 'M12 5v14' }], ['path', { d: 'M5 12h14' }]],
      refresh: [
        ['path', { d: 'M20 11a8 8 0 0 0-14.9-3.5' }], ['path', { d: 'M4 4v4h4' }],
        ['path', { d: 'M4 13a8 8 0 0 0 14.9 3.5' }], ['path', { d: 'M20 20v-4h-4' }],
      ],
      play: [['path', { d: 'M7 4.5 20 12 7 19.5z' }]],
      pause: [['rect', { x: 6, y: 4, width: 4, height: 16, rx: 1 }], ['rect', { x: 14, y: 4, width: 4, height: 16, rx: 1 }]],
      square: [['rect', { x: 5, y: 5, width: 14, height: 14, rx: 2 }]],
      trash: [
        ['path', { d: 'M4 7h16' }], ['path', { d: 'M9 7V4h6v3' }], ['path', { d: 'M6 7l1 13h10l1-13' }],
        ['path', { d: 'M10 11v5' }], ['path', { d: 'M14 11v5' }],
      ],
      sliders: [
        ['path', { d: 'M4 6h10' }], ['path', { d: 'M18 6h2' }], ['path', { d: 'M4 12h2' }],
        ['path', { d: 'M10 12h10' }], ['path', { d: 'M4 18h8' }], ['path', { d: 'M16 18h4' }],
        ['circle', { cx: 16, cy: 6, r: 2 }], ['circle', { cx: 8, cy: 12, r: 2 }], ['circle', { cx: 14, cy: 18, r: 2 }],
      ],
      history: [
        ['path', { d: 'M3 12a9 9 0 1 0 3-6.7' }], ['path', { d: 'M3 4v5h5' }],
        ['path', { d: 'M12 7v5l3 2' }],
      ],
      download: [['path', { d: 'M12 3v12' }], ['path', { d: 'm7 10 5 5 5-5' }], ['path', { d: 'M4 20h16' }]],
      eye: [
        ['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z' }],
        ['circle', { cx: 12, cy: 12, r: 3 }],
      ],
      check: [['path', { d: 'm4 12.5 5 5L20 6.5' }]],
      x: [['path', { d: 'M6 6l12 12' }], ['path', { d: 'M18 6 6 18' }]],
      alert: [['path', { d: 'M12 3 2.5 20h19L12 3z' }], ['path', { d: 'M12 9v5' }], ['path', { d: 'M12 17.2v.1' }]],
      clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
      folder: [['path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }]],
      file: [['path', { d: 'M6 3h8l4 4v14H6z' }], ['path', { d: 'M14 3v4h4' }]],
      shield: [
        ['path', { d: 'M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6l8-3z' }],
        ['path', { d: 'm9 12 2 2 4-4' }],
      ],
      terminal: [
        ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
        ['path', { d: 'm7 9 3 3-3 3' }], ['path', { d: 'M13 15h4' }],
      ],
      cpu: [
        ['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }], ['rect', { x: 9, y: 9, width: 6, height: 6, rx: 1 }],
        ['path', { d: 'M9 2v4' }], ['path', { d: 'M15 2v4' }], ['path', { d: 'M9 18v4' }], ['path', { d: 'M15 18v4' }],
        ['path', { d: 'M2 9h4' }], ['path', { d: 'M2 15h4' }], ['path', { d: 'M18 9h4' }], ['path', { d: 'M18 15h4' }],
      ],
      arrowRight: [['path', { d: 'M4 12h15' }], ['path', { d: 'm13 6 6 6-6 6' }]],
      arrowLeft: [['path', { d: 'M20 12H5' }], ['path', { d: 'm11 6-6 6 6 6' }]],
      archive: [['rect', { x: 3, y: 4, width: 18, height: 5, rx: 1 }], ['path', { d: 'M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9' }], ['path', { d: 'M10 13h4' }]],
      save: [['path', { d: 'M5 3h12l2 2v16H5z' }], ['path', { d: 'M8 3v6h8V3' }], ['path', { d: 'M8 21v-7h8v7' }]],
      upload: [['path', { d: 'M12 21V9' }], ['path', { d: 'm7 14 5-5 5 5' }], ['path', { d: 'M4 4h16' }]],
      search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'm20 20-4-4' }]],
      chevronDown: [['path', { d: 'm6 9 6 6 6-6' }]],
      chevronRight: [['path', { d: 'm9 6 6 6-6 6' }]],
      lock: [
        ['rect', { x: 4, y: 10, width: 16, height: 11, rx: 2 }],
        ['path', { d: 'M8 10V7a4 4 0 0 1 8 0v3' }], ['path', { d: 'M12 14v3' }],
      ],
      info: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 11v6' }], ['path', { d: 'M12 7.2v.1' }]],
      message: [['path', { d: 'M4 5h16v11H9l-5 4z' }], ['path', { d: 'M8 9h8' }], ['path', { d: 'M8 12h5' }]],
      list: [['path', { d: 'M8 6h12' }], ['path', { d: 'M8 12h12' }], ['path', { d: 'M8 18h12' }], ['path', { d: 'M4 6h.1' }], ['path', { d: 'M4 12h.1' }], ['path', { d: 'M4 18h.1' }]],
      copy: [
        ['rect', { x: 8, y: 8, width: 12, height: 12, rx: 2 }],
        ['path', { d: 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2' }],
      ],
    };

    function Icon(props) {
      const name = props && props.name;
      const size = (props && props.size) || 18;
      const shapes = ICONS[name] || ICONS.info;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
        focusable: 'false', className: 'lf-icon' + (props && props.className ? ' ' + props.className : ''),
      }, shapes.map((shape, index) => h(shape[0], Object.assign({ key: index }, shape[1]))));
    }

    function Spinner(props) {
      const size = (props && props.size) || 16;
      return h('svg', { className: 'lf-spinner', width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
        h('circle', { cx: 12, cy: 12, r: 9, fill: 'none', stroke: 'currentColor', strokeOpacity: 0.25, strokeWidth: 2.5 }),
        h('path', { d: 'M21 12a9 9 0 0 0-9-9', fill: 'none', stroke: 'currentColor', strokeWidth: 2.5, strokeLinecap: 'round' }));
    }

    function StatusPill(props) {
      const t = copy();
      const status = props.status || 'pending';
      const tone = statusTone(status);
      return h('span', { className: 'lf-pill lf-pill-' + tone + (props.small ? ' lf-pill-sm' : '') },
        h('span', { className: 'lf-dot' + (status === 'running' ? ' lf-dot-running' : ''), 'aria-hidden': 'true' }),
        h('span', null, statusLabel(status, t)));
    }

    function Button(props) {
      const variant = props.variant || 'secondary';
      const size = props.size || 'md';
      const busy = Boolean(props.busy);
      const disabled = Boolean(props.disabled) || busy;
      const rest = {};
      Object.keys(props).forEach((key) => {
        if (!['variant', 'size', 'busy', 'disabled', 'icon', 'children', 'type', 'className'].includes(key)) rest[key] = props[key];
      });
      const classes = ['lf-btn', 'lf-btn-' + variant, size === 'sm' ? 'lf-btn-sm' : '', props.className || ''].filter(Boolean).join(' ');
      return h('button', Object.assign({ type: props.type || 'button', className: classes, disabled: disabled, 'aria-busy': busy || undefined }, rest),
        busy ? h(Spinner, { size: 14 }) : (props.icon ? h(Icon, { name: props.icon, size: size === 'sm' ? 14 : 16 }) : null),
        props.children !== undefined && props.children !== null ? h('span', { className: 'lf-btn-label' }, props.children) : null);
    }

    function Toggle(props) {
      const id = props.id;
      return h('label', { className: 'lf-switch-row' + (props.disabled ? ' is-disabled' : ''), htmlFor: id },
        h('span', { className: 'lf-switch-text' },
          h('span', { className: 'lf-switch-label', id: id + '-label' }, props.label),
          props.description ? h('span', { className: 'lf-switch-desc', id: id + '-desc' }, props.description) : null),
        h('span', { className: 'lf-switch-control' },
          h('input', {
            id: id, type: 'checkbox', className: 'lf-switch-input', checked: Boolean(props.checked), disabled: Boolean(props.disabled),
            role: 'switch', 'aria-checked': Boolean(props.checked), 'aria-labelledby': id + '-label', 'aria-describedby': props.description ? id + '-desc' : undefined,
            onChange: (event) => props.onChange(Boolean(event.target.checked)),
          }),
          h('span', { className: 'lf-switch-track', 'aria-hidden': 'true' }, h('span', { className: 'lf-switch-thumb' }))));
    }

    function Toast(props) {
      const t = copy();
      const toast = props.toast;
      if (!toast) return null;
      const isError = toast.kind === 'error';
      return h('div', { className: 'lf-toast' + (isError ? ' lf-toast-error' : ' lf-toast-success'), role: isError ? 'alert' : 'status', 'aria-atomic': 'true' },
        h(Icon, { name: isError ? 'alert' : 'check', size: 17, className: isError ? 'lf-fg-error' : 'lf-fg-success' }),
        h('div', { className: 'lf-toast-text' }, toast.text),
        h('button', { type: 'button', className: 'lf-btn lf-btn-ghost lf-btn-sm lf-icon-only', onClick: props.onClose, 'aria-label': t.common.dismiss },
          h(Icon, { name: 'x', size: 14 })));
    }

    function Modal(props) {
      const dialogRef = useRef(null);
      const busyRef = useRef(Boolean(props.busy));
      const closeRef = useRef(props.onClose);
      busyRef.current = Boolean(props.busy);
      closeRef.current = props.onClose;
      useEffect(() => {
        if (!props.open) return undefined;
        const previous = document.activeElement;
        const dialog = dialogRef.current;
        const selector = props.initialFocusSelector || 'textarea:not([disabled]), input:not([disabled]), select:not([disabled]), button:not([disabled])';
        const timer = setTimeout(() => {
          if (!dialogRef.current) return;
          const target = dialogRef.current.querySelector(selector) || dialogRef.current.querySelector('button:not([disabled])');
          if (target && typeof target.focus === 'function') target.focus();
        }, 0);
        function onKeyDown(event) {
          if (event.key === 'Escape') {
            if (!busyRef.current) {
              event.preventDefault();
              closeRef.current();
            }
            return;
          }
          if (event.key !== 'Tab' || !dialogRef.current) return;
          const focusable = Array.from(dialogRef.current.querySelectorAll(
            'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )).filter((el) => el.offsetParent !== null || el === document.activeElement);
          if (!focusable.length) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
        document.addEventListener('keydown', onKeyDown);
        return () => {
          clearTimeout(timer);
          document.removeEventListener('keydown', onKeyDown);
          if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
            try { previous.focus(); } catch (_) { /* noop */ }
          }
        };
      }, [props.open]);
      if (!props.open) return null;
      const onBackdrop = (event) => {
        if (event.target === event.currentTarget && !busyRef.current) closeRef.current();
      };
      return h('div', { className: 'lf-modal-backdrop', onMouseDown: onBackdrop },
        h('div', {
          ref: dialogRef, className: 'lf-modal' + (props.wide ? ' lf-modal-wide' : ''), role: 'dialog', 'aria-modal': 'true',
          'aria-labelledby': props.titleId, 'aria-busy': props.busy || undefined,
        }, props.children));
    }

    function EmptyDesk(props) {
      const t = copy();
      const steps = [
        ['message', t.desk.flow.conversation], ['list', t.desk.flow.plan], ['cpu', t.desk.flow.parallel],
        ['shield', t.desk.flow.review], ['folder', t.desk.flow.artifacts],
      ];
      return h('section', { className: 'lf-card lf-empty', 'aria-labelledby': 'lf-empty-title' },
        h('div', { className: 'lf-empty-icon' }, h(Icon, { name: 'loop', size: 34 })),
        h('div', { className: 'lf-eyebrow' }, t.desk.emptyEyebrow),
        h('h2', { id: 'lf-empty-title' }, t.desk.emptyTitle),
        h('p', { className: 'lf-empty-desc' }, t.desk.emptyDesc),
        h('div', { className: 'lf-flow', role: 'list', 'aria-label': t.desk.emptyTitle },
          steps.map((step, index) => h(React.Fragment, { key: step[1] },
            h('div', { className: 'lf-flow-step', role: 'listitem' }, h(Icon, { name: step[0], size: 16 }), h('span', null, step[1])),
            index < steps.length - 1 ? h('span', { className: 'lf-flow-arrow', 'aria-hidden': 'true' }, h(Icon, { name: 'arrowRight', size: 16 })) : null))),
        h(Button, { variant: 'primary', icon: 'plus', onClick: props.onCreate }, t.desk.emptyCta),
        h('p', { className: 'lf-empty-hint' }, h(Icon, { name: 'lock', size: 13 }), h('span', null, t.desk.emptyHint)));
    }

    function DiagnosticsControl(props) {
      const t = copy();
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [fallback, setFallback] = useState(null);
      const fallbackRef = useRef(null);
      useEffect(function () {
        if (fallback !== null && fallbackRef.current) {
          fallbackRef.current.focus();
          try { fallbackRef.current.select(); } catch (_) { /* selection is best effort */ }
        }
      }, [fallback]);
      async function collect() {
        if (busy) return;
        setBusy(true);
        setError('');
        setFallback(null);
        try {
          const result = await props.onDiagnostics(props.runId || undefined);
          if (result && result.copied === false) setFallback(typeof result.text === 'string' ? result.text : '');
          else if (typeof result === 'string') setFallback(result);
        } catch (err) {
          setError(fmt(t.diagnostics.failed, { message: err && err.message ? err.message : String(err) }));
        } finally {
          setBusy(false);
        }
      }
      function closeFallback() {
        setFallback(null);
      }
      const settings = props.placement === 'settings';
      const control = h('div', { className: (settings ? 'lf-card lf-settings-section ' : '') + 'lf-diagnostics-control' },
        props.label || props.desc ? h('div', { className: 'lf-diagnostics-copy' },
          props.label ? h('h3', null, props.label) : null,
          props.desc ? h('p', { className: 'lf-hint' }, props.desc) : null) : null,
        h(Button, {
          variant: props.variant || 'secondary', size: props.size || 'md', icon: 'copy', busy: busy, disabled: busy,
          className: 'lf-diagnostics-btn', onClick: collect,
        }, busy ? t.diagnostics.copying : (props.buttonLabel || t.diagnostics.copy)),
        error ? h('div', { className: 'lf-banner lf-banner-error lf-diagnostics-error', role: 'alert' },
          h(Icon, { name: 'alert', size: 15 }), h('span', { className: 'lf-grow' }, error),
          h(Button, { size: 'sm', variant: 'ghost', onClick: collect, disabled: busy }, t.common.retry)) : null);
      return h(React.Fragment, null, control,
        fallback !== null ? h(Modal, {
          open: true, titleId: 'lf-diagnostics-title', onClose: closeFallback, initialFocusSelector: 'textarea',
        },
          h('div', { className: 'lf-modal-head' },
            h('div', { className: 'lf-modal-heading' },
              h('h2', { id: 'lf-diagnostics-title' }, t.diagnostics.fallbackTitle),
              h('p', { className: 'lf-modal-sub' }, t.diagnostics.fallbackHint)),
            h('button', { type: 'button', className: 'lf-btn lf-btn-ghost lf-btn-sm lf-icon-only', onClick: closeFallback, 'aria-label': t.diagnostics.close },
              h(Icon, { name: 'x', size: 14 }))),
          h('div', { className: 'lf-modal-body' },
            h('textarea', {
              ref: fallbackRef, className: 'lf-textarea lf-mono lf-diagnostics-text', readOnly: true, value: fallback,
              rows: 16, spellCheck: false, 'aria-label': t.diagnostics.textAria, onFocus: (event) => event.target.select(),
            })),
          h('div', { className: 'lf-modal-foot' },
            h(Button, { icon: 'check', onClick: closeFallback }, t.diagnostics.close))) : null);
    }

    function MetricsSummary(props) {
      const t = copy();
      const m = props.metrics && typeof props.metrics === 'object' && !Array.isArray(props.metrics) ? props.metrics : null;
      function metric(key, formatter) {
        const value = m ? finiteNumber(m[key]) : null;
        return value === null ? '—' : formatter(value);
      }
      const counts = [t.metrics.succeeded, t.metrics.failed, t.metrics.cancelled].map(function (label, index) {
        const key = ['succeeded', 'failed', 'cancelled'][index];
        return label + ' ' + (m && finiteNumber(m[key]) !== null ? formatCount(m[key]) : '—');
      }).join(' · ');
      const tokenHint = m && (finiteNumber(m.inputTokens) !== null || finiteNumber(m.outputTokens) !== null)
        ? fmt(t.metrics.tokenSplit, { input: formatCount(m.inputTokens), output: formatCount(m.outputTokens) }) : '';
      const retryHint = m && finiteNumber(m.totalRetries) !== null ? t.metrics.totalRetries + ' ' + formatCount(m.totalRetries) : '';
      const cards = [
        { key: 'total', label: t.metrics.total, value: metric('total', formatCount), hint: counts },
        { key: 'successRate', label: t.metrics.successRate, value: metric('successRate', formatPercent), hint: '' },
        { key: 'avgDurationMs', label: t.metrics.avgDuration, value: metric('avgDurationMs', formatDuration), hint: '' },
        { key: 'totalTokens', label: t.metrics.totalTokens, value: metric('totalTokens', formatCount), hint: tokenHint },
        { key: 'autoReworks', label: t.metrics.autoReworks, value: metric('autoReworks', formatCount), hint: retryHint },
        { key: 'manualReworks', label: t.metrics.manualReworks, value: metric('manualReworks', formatCount), hint: '' },
        { key: 'budgetPauses', label: t.metrics.budgetPauses, value: metric('budgetPauses', formatCount), hint: '' },
      ];
      return h('section', { className: 'lf-card lf-metrics', 'aria-labelledby': 'lf-metrics-title' },
        h('div', { className: 'lf-section-head' },
          h('div', null,
            h('h2', { id: 'lf-metrics-title' }, t.metrics.title),
            h('div', { className: 'lf-section-sub' }, t.metrics.subtitle))),
        h('div', { className: 'lf-metrics-grid', role: 'list', 'aria-label': t.metrics.title },
          cards.map(function (card) {
            return h('div', { className: 'lf-metric-card', role: 'listitem', key: card.key, 'data-metric': card.key },
              h('span', { className: 'lf-metric-label' }, card.label),
              h('strong', { className: 'lf-metric-value lf-mono' }, card.value),
              card.hint ? h('span', { className: 'lf-metric-hint' }, card.hint) : null);
          })));
    }

    function ApprovalCard(props) {
      const t = copy();
      const lang = detectLang();
      const run = props.run;
      const def = props.gateDef;
      const node = (run.nodes && run.nodes[def.id]) || {};
      const candidates = useMemo(() => computeGateCandidates(run, def), [run.workflow, def]);
      const initialTarget = useMemo(() => {
        const requested = (node.gate && node.gate.rejectTo) || def.rejectTo;
        const explicit = requested && candidates.find((item) => item.def.id === requested);
        return explicit ? explicit.def.id : (candidates[0] ? candidates[0].def.id : '');
      }, [candidates, def, node.gate]);
      const [comment, setComment] = useState('');
      const [target, setTarget] = useState(initialTarget);
      const [rejecting, setRejecting] = useState(false);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [fieldError, setFieldError] = useState('');
      const [checklistError, setChecklistError] = useState('');
      const [checkedIndexes, setCheckedIndexes] = useState(function () { return new Set(); });
      const textareaRef = useRef(null);

      const byId = useMemo(() => new Map(run.workflow.nodes.map((item) => [item.id, item])), [run.workflow]);
      const checklist = Array.isArray(def.checklist) ? def.checklist : [];
      const requireChecklist = def.requireChecklist === true && checklist.length > 0;
      const checkedItems = checklist.filter((_, index) => checkedIndexes.has(index));
      const autoHistory = (Array.isArray(run.autoReworkHistory) ? run.autoReworkHistory : [])
        .filter((item) => item && typeof item === 'object').slice(-3).reverse();
      const gateError = (node.gate && (node.gate.error || node.gate.lastError)) || node.error || null;
      function titleOfNode(id) {
        const found = byId.get(id);
        return found ? (found.title || found.id) : (id || '—');
      }
      const upstream = useMemo(() => (def.dependsOn || []).map((id) => byId.get(id)).filter(Boolean), [def, byId]);
      const upstreamArtifacts = useMemo(() => {
        const ids = new Set(def.dependsOn || []);
        return (run.artifacts || []).filter((artifact) => artifactIsActive(artifact) && ids.has(artifact.nodeId));
      }, [run.artifacts, def]);
      const attempt = Number.isFinite(Number(node.attempt)) && Number(node.attempt) > 0 ? Number(node.attempt) : null;

      async function approve() {
        if (busy) return;
        setError('');
        setFieldError('');
        if (def.requireComment === true && !comment.trim()) {
          setFieldError(t.approval.approvalCommentRequired);
          if (textareaRef.current) textareaRef.current.focus();
          return;
        }
        if (requireChecklist && checkedItems.length !== checklist.length) {
          setChecklistError(t.approval.checklistRequired);
          const missingIndex = checklist.findIndex((_, index) => !checkedIndexes.has(index));
          const missingInput = missingIndex >= 0 && typeof document !== 'undefined'
            ? document.getElementById('lf-gate-check-' + def.id + '-' + missingIndex) : null;
          if (missingInput && typeof missingInput.focus === 'function') missingInput.focus();
          return;
        }
        setBusy('approve');
        try {
          await props.onApprove(run.id, def.id, comment.trim(), { checkedItems: requireChecklist ? checkedItems : [] });
        } catch (err) {
          setError(err && err.message ? err.message : String(err));
        } finally {
          setBusy('');
        }
      }
      async function reject() {
        if (busy) return;
        setError('');
        setFieldError('');
        if (!candidates.length || !target) {
          setFieldError(t.approval.targetRequired);
          return;
        }
        if (!comment.trim()) {
          setFieldError(t.approval.commentRequired);
          if (textareaRef.current) textareaRef.current.focus();
          return;
        }
        setBusy('reject');
        try {
          await props.onReject(run.id, def.id, target, comment.trim());
        } catch (err) {
          setError(err && err.message ? err.message : String(err));
        } finally {
          setBusy('');
        }
      }

      return h('section', {
        className: 'lf-approval', 'aria-labelledby': 'lf-approval-title-' + def.id,
        'data-gate-id': def.id,
      },
        h('div', { className: 'lf-approval-head' },
          h('div', { className: 'lf-approval-heading' },
            h('div', { className: 'lf-approval-icon' }, h(Icon, { name: 'lock', size: 19 })),
            h('div', null,
              h('div', { className: 'lf-eyebrow lf-eyebrow-warn' }, t.approval.eyebrow, attempt ? ' · ' + fmt(t.approval.round, { n: attempt }) : ''),
              h('h3', { id: 'lf-approval-title-' + def.id }, def.title || t.nodeTypes.human_gate))),
          h('span', { className: 'lf-pill lf-pill-warn' }, h('span', { className: 'lf-dot lf-dot-running', 'aria-hidden': 'true' }), statusLabel('waiting_approval', t))),
        h('div', { className: 'lf-approval-note', role: 'note' }, h(Icon, { name: 'shield', size: 16 }), h('span', null, t.approval.note)),
        def.instructions ? h('p', { className: 'lf-approval-instructions' }, def.instructions) : null,
        checklist.length
          ? h('div', { className: 'lf-upstream lf-gate-checklist' },
            h('div', { className: 'lf-upstream-label lf-gate-checklist-head' },
              h('span', null, t.approval.checklistTitle),
              requireChecklist ? h('span', { className: 'lf-tag lf-tag-warn' }, t.approval.checklistRequiredTag) : null,
              requireChecklist ? h('span', { className: 'lf-gate-checklist-progress' }, fmt(t.approval.checklistProgress, { done: checkedItems.length, total: checklist.length })) : null),
            requireChecklist
              ? h('div', {
                className: 'lf-gate-checklist-list lf-gate-checklist-controls', role: 'group', 'aria-label': t.approval.checklistTitle,
                'aria-describedby': checklistError ? 'lf-gate-checklist-error-' + def.id : undefined,
              }, checklist.map((item, index) => {
                const inputId = 'lf-gate-check-' + def.id + '-' + index;
                return h('label', { className: 'lf-check lf-gate-check-item', key: index, htmlFor: inputId },
                  h('input', {
                    id: inputId, type: 'checkbox', checked: checkedIndexes.has(index), disabled: Boolean(busy),
                    onChange: (event) => {
                      const checked = Boolean(event.target.checked);
                      setCheckedIndexes((previous) => {
                        const next = new Set(previous);
                        if (checked) next.add(index); else next.delete(index);
                        return next;
                      });
                      if (checklistError) setChecklistError('');
                    },
                  }),
                  h('span', { className: 'lf-gate-check-text' }, item));
              }))
              : h('ul', { className: 'lf-gate-checklist-list' }, checklist.map((item, index) => h('li', { key: index }, item))),
            checklistError ? h('p', { className: 'lf-field-error', id: 'lf-gate-checklist-error-' + def.id, role: 'alert' }, checklistError) : null,
            h('p', { className: 'lf-hint' }, t.approval.checklistHint))
          : null,
        run.status === 'paused' ? h('div', { className: 'lf-banner lf-banner-warn', role: 'status' }, h(Icon, { name: 'pause', size: 15 }), h('span', { className: 'lf-grow' }, t.approval.pauseHint)) : null,
        gateError ? h('div', { className: 'lf-banner lf-banner-error lf-gate-latest-error', role: 'alert' },
          h(Icon, { name: 'alert', size: 15 }), h('span', { className: 'lf-grow' }, fmt(t.approval.gateLatestError, { message: readableValue(gateError) }))) : null,
        autoHistory.length ? h('div', { className: 'lf-gate-rework-history', role: 'note', 'aria-label': t.approval.automaticReworkHistory },
          h('div', { className: 'lf-upstream-label' }, t.approval.automaticReworkHistory),
          autoHistory.map((item, index) => h('div', { className: 'lf-gate-rework-item', key: index },
            h('div', { className: 'lf-feedback-meta' }, fmt(t.approval.automaticReworkEntry, {
              from: item.fromTitle || titleOfNode(item.from), to: item.targetNodeId ? titleOfNode(item.targetNodeId) : '—',
              time: localDate(item.at, lang, true),
            })),
            item.comment ? h('p', null, fmt(t.approval.automaticReworkComment, { comment: String(item.comment) })) : null))) : null,
        h('div', { className: 'lf-upstream' },
          h('div', { className: 'lf-upstream-label' }, t.approval.upstreamLabel),
          upstream.length
            ? h('div', { className: 'lf-upstream-list' }, upstream.map((dep) => {
              const count = upstreamArtifacts.filter((artifact) => artifact.nodeId === dep.id).length;
              return h('span', { className: 'lf-upstream-chip', key: dep.id },
                h(Icon, { name: dep.type === 'human_gate' ? 'shield' : (dep.type === 'script' ? 'terminal' : 'file'), size: 13 }),
                h('span', null, fmt(t.approval.upstreamCount, { title: dep.title || dep.id, n: count })));
            }))
            : h('span', { className: 'lf-hint' }, t.approval.upstreamNone)),
        h('div', { className: 'lf-field' },
          h('label', { className: 'lf-label', htmlFor: 'lf-gate-comment-' + def.id }, def.requireComment === true ? t.approval.commentLabelRequired : t.approval.commentLabel),
          h('textarea', {
            id: 'lf-gate-comment-' + def.id, ref: textareaRef, className: 'lf-textarea lf-gate-comment',
            value: comment, onChange: (event) => { setComment(event.target.value); if (fieldError) setFieldError(''); },
            placeholder: t.approval.commentPlaceholder, maxLength: 4000, rows: 3, disabled: Boolean(busy),
            'aria-invalid': fieldError ? 'true' : undefined, 'aria-describedby': fieldError ? 'lf-gate-error-' + def.id : undefined,
          }),
          fieldError ? h('p', { className: 'lf-field-error', id: 'lf-gate-error-' + def.id, role: 'alert' }, fieldError) : null),
        error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' },
          h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, error)) : null,
        rejecting ? h('div', { className: 'lf-reject-panel' },
          h('div', { className: 'lf-field' },
            h('label', { className: 'lf-label', htmlFor: 'lf-gate-target-' + def.id }, t.approval.targetLabel),
            h('select', {
              id: 'lf-gate-target-' + def.id, className: 'lf-select', value: target, disabled: Boolean(busy) || !candidates.length,
              onChange: (event) => { setTarget(event.target.value); if (fieldError) setFieldError(''); },
            }, candidates.length
              ? candidates.map((item) => h('option', { key: item.def.id, value: item.def.id }, (item.def.title || item.def.id) + (item.def.id === initialTarget ? ' · ' + t.approval.defaultBadge : '')))
              : h('option', { value: '' }, t.approval.noCandidates)),
            h('p', { className: 'lf-hint' }, t.approval.targetHint),
            !candidates.length ? h('p', { className: 'lf-field-error' }, t.approval.noCandidates) : null),
          h('div', { className: 'lf-approval-actions' },
            h(Button, { variant: 'ghost', disabled: Boolean(busy), onClick: () => { setRejecting(false); setFieldError(''); } }, t.approval.cancelReject),
            h(Button, { variant: 'danger', icon: 'refresh', busy: busy === 'reject', disabled: Boolean(busy) || !candidates.length, onClick: reject }, t.approval.confirmReject)))
          : null,
        h('div', { className: 'lf-approval-actions' },
          !rejecting ? h(Button, { variant: 'warn', icon: 'refresh', disabled: Boolean(busy), onClick: () => { setRejecting(true); setError(''); } }, t.approval.reject) : null,
          h(Button, { variant: 'primary', icon: 'check', busy: busy === 'approve', disabled: Boolean(busy), onClick: approve }, t.approval.approve)));
    }

    function DagBoard(props) {
      const t = copy();
      const run = props.run;
      const nodes = (run.workflow && run.workflow.nodes) || [];
      const layers = useMemo(() => computeDagLayers(nodes), [nodes]);
      const selectedId = props.selectedNodeId;
      function defsLabel(deps) {
        if (!deps || !deps.length) return t.desk.metaTemplate ? '—' : '—';
        const byId = new Map(nodes.map((def) => [def.id, def]));
        return deps.map((id) => (byId.get(id) && byId.get(id).title) || id).join(', ');
      }
      function durationOf(node) {
        if (!node) return null;
        if (Number.isFinite(Number(node.durationMs))) return Number(node.durationMs);
        if (node.startedAt && node.endedAt) {
          const delta = new Date(node.endedAt).getTime() - new Date(node.startedAt).getTime();
          return Number.isFinite(delta) && delta >= 0 ? delta : null;
        }
        return null;
      }
      function conditionValue(value) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          return Object.keys(value).map((key) => key + '=' + readableValue(value[key])).join(', ');
        }
        return readableValue(value);
      }
      function edgeConditionText(edge) {
        if (!edge || typeof edge !== 'object') return '';
        const hasWhen = edge.when !== undefined && edge.when !== null && edge.when !== '';
        const hasDefault = edge.default !== undefined && edge.default !== null && edge.default !== false && edge.default !== '';
        if (!hasWhen && !hasDefault) return '';
        const parts = [];
        if (hasWhen) {
          const whenText = conditionValue(edge.when);
          if (whenText) parts.push(/^when\b/i.test(whenText) ? whenText : 'when ' + whenText);
        }
        if (hasDefault) {
          if (typeof edge.default === 'string' && !['true', 'default'].includes(edge.default) && edge.default.trim()) {
            parts.push(/^default\b/i.test(edge.default.trim()) ? edge.default.trim() : 'default ' + edge.default.trim());
          } else if (typeof edge.default === 'string') {
            parts.push('default');
          } else {
            parts.push('default');
          }
        }
        return parts.join(', ');
      }
      const edges = Array.isArray(run.edges) ? run.edges
        : (Array.isArray(run.workflow && run.workflow.edges) ? run.workflow.edges : []);
      const autoHistory = Array.isArray(run.autoReworkHistory) ? run.autoReworkHistory : [];
      return h('section', { className: 'lf-card lf-card-pad lf-dag-block', 'aria-labelledby': 'lf-dag-title' },
        h('div', { className: 'lf-section-head' },
          h('div', null,
            h('h3', { id: 'lf-dag-title' }, t.dag.title),
            h('div', { className: 'lf-section-sub' }, t.dag.subtitle)),
          h('span', { className: 'lf-section-sub' }, fmt(t.desk.totalNodes, { n: nodes.length }))),
        !nodes.length ? h('p', { className: 'lf-muted' }, t.dag.noNodes) : h('div', { className: 'lf-dag-scroll', tabIndex: 0, 'aria-label': t.dag.title },
          h('div', { className: 'lf-dag' }, layers.map((layer, layerIndex) => {
            const isParallel = layer.items.length > 1;
            return h(React.Fragment, { key: 'layer-' + layer.level },
              h('div', { className: 'lf-dag-col' + (isParallel ? ' is-parallel' : '') },
                h('div', { className: 'lf-dag-col-head' },
                  h('span', null, fmt(t.dag.stage, { n: layer.level + 1 })),
                  isParallel ? h('span', { className: 'lf-parallel-tag' }, fmt(t.dag.parallel, { n: layer.items.length })) : null),
                h('div', { className: 'lf-dag-col-nodes' + (isParallel ? ' is-parallel' : '') },
                  layer.items.map((item) => {
                    const def = item.def;
                    const node = (run.nodes && run.nodes[def.id]) || {};
                    const status = node.status || 'pending';
                    const selected = selectedId === def.id;
                    const isGate = def.type === 'human_gate';
                    const isScript = def.type === 'script';
                    const iconName = isGate ? 'shield' : (isScript ? 'terminal' : 'cpu');
                    const executor = isGate ? t.roles.human : providerLabel(node.provider || def.provider || 'auto', t);
                    const dur = durationOf(node);
                    const attempt = Number(node.attempt);
                    const depends = (def.dependsOn || []).map((id) => {
                      const dep = nodes.find((candidate) => candidate.id === id);
                      return dep ? (dep.title || dep.id) : id;
                    });
                    const conditions = [];
                    edges.forEach((edge) => {
                      if (!edge || (edge.to !== def.id && edge.target !== def.id)) return;
                      const text = edgeConditionText(edge);
                      if (text && !conditions.includes(text)) conditions.push(text);
                    });
                    const autoReworkCount = autoHistory.filter((item) => item && item.targetNodeId === def.id).length;
                    const skipped = status === 'skipped';
                    const result = node.result && typeof node.result === 'object' && !Array.isArray(node.result) ? node.result : null;
                    const verdict = result && result.verdict !== undefined && result.verdict !== null && result.verdict !== ''
                      ? readableValue(result.verdict) : '';
                    const conditionTitle = conditions.length ? fmt(t.dag.conditionsAria, { value: conditions.join(' · ') }) : '';
                    const cardTitle = [depends.length ? fmt(t.dag.depends, { deps: depends.join(', ') }) : '', conditionTitle].filter(Boolean).join(' · ');
                    return h('button', {
                      key: def.id, type: 'button', className: 'lf-node-card' + (selected ? ' is-selected' : '') + (isGate ? ' is-gate' : '')
                        + (skipped ? ' is-skipped' : '') + (autoReworkCount > 0 ? ' is-auto-reworked' : ''),
                      onClick: () => props.onSelectNode(def.id), 'aria-pressed': selected,
                      'aria-label': fmt(t.dag.nodeAria, { title: def.title || def.id, status: statusLabel(status, t) }),
                      title: cardTitle || undefined,
                    },
                      h('div', { className: 'lf-node-top' },
                        h('span', { className: 'lf-node-index' }, String(item.index + 1).padStart(2, '0')),
                        h('span', { className: 'lf-node-title' }, def.title || def.id),
                        h(Icon, { name: iconName, size: 15, className: 'lf-node-type-icon' })),
                      h('div', { className: 'lf-node-role' },
                        h('span', null, roleLabel(def.role, t)),
                        def.type && def.type !== 'agent' ? h('span', { className: 'lf-node-type-tag' }, t.nodeTypes[def.type] || def.type) : null),
                      h(StatusPill, { status: status, small: true }),
                      verdict ? h('span', { className: 'lf-pill lf-pill-sm lf-pill-' + verdictTone(verdict) + ' lf-verdict-badge', title: t.node.verdict }, verdict) : null,
                      h('div', { className: 'lf-node-foot' },
                        h('span', { className: 'lf-mini-tag', title: executor }, clip(executor, 22)),
                        Number.isFinite(attempt) && attempt > 0 ? h('span', { className: 'lf-mini-tag' }, fmt(t.dag.attempt, { n: attempt })) : null,
                        dur !== null ? h('span', { className: 'lf-mini-tag' }, formatDuration(dur)) : null,
                        isGate ? h('span', { className: 'lf-mini-tag lf-mini-tag-warn' }, t.dag.gateTag) : null,
                        autoReworkCount > 0 ? h('span', { className: 'lf-mini-tag lf-mini-tag-warn lf-mini-tag-rework', title: fmt(t.node.autoReworkCount, { n: autoReworkCount }) }, fmt(t.dag.autoReworkTag, { n: autoReworkCount })) : null,
                        skipped ? h('span', { className: 'lf-mini-tag lf-mini-tag-skip' }, t.dag.skippedTag) : null,
                        conditions.map((condition, conditionIndex) => h('span', {
                          className: 'lf-mini-tag lf-mini-tag-condition', key: 'condition-' + conditionIndex,
                          title: fmt(t.dag.condition, { value: condition }),
                        }, condition))));
                  }))),
              layerIndex < layers.length - 1 ? h('div', { className: 'lf-dag-connector', 'aria-hidden': 'true' }, h(Icon, { name: 'arrowRight', size: 17 })) : null);
          }))));
      function clip(value, max) {
        const s = String(value || '');
        return s.length > max ? s.slice(0, max - 1) + '…' : s;
      }
    }

    function gateStatusText(gate, t) {
      const status = gate && gate.status;
      if (status === 'pending') return t.statuses.waiting_approval;
      if (status === 'approved') return t.timeline.kinds['gate/approved'];
      if (status === 'rejected') return t.timeline.kinds['gate/rejected'];
      return statusLabel(status, t);
    }
    function gateStatusTone(gate) {
      const status = gate && gate.status;
      if (status === 'approved') return 'success';
      if (status === 'rejected' || status === 'pending') return 'warn';
      return 'idle';
    }
    function finalArtifactOf(run) {
      if (!run || !run.finalReport) return null;
      const active = (run.artifacts || []).filter(artifactIsActive);
      const ref = run.finalReport;
      const id = typeof ref === 'string' ? ref : (ref && ref.id);
      if (id) {
        const byId = active.find((artifact) => artifact.id === id);
        if (byId) return byId;
      }
      const byName = active.find((artifact) => artifact.name === 'FINAL_REPORT.md' && artifact.kind === 'report');
      if (byName) return byName;
      if (ref && typeof ref === 'object' && !ref.id && ref.name) {
        return active.find((artifact) => artifact.name === ref.name) || null;
      }
      return null;
    }

    function NodePanel(props) {
      const t = copy();
      const lang = detectLang();
      const run = props.run;
      const def = props.def;
      const node = props.node || {};
      const liveLog = node.liveLog === undefined || node.liveLog === null ? '' : String(node.liveLog);
      const liveLogTail = liveLog.length > 6000 ? liveLog.slice(-6000) : liveLog;
      const liveLogRef = useRef(null);
      useEffect(function () {
        const el = liveLogRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      }, [liveLogTail, def && def.id]);
      if (!def) {
        return h('section', { className: 'lf-card lf-node-detail', 'aria-label': t.node.eyebrow },
          h('div', { className: 'lf-node-empty' },
            h('div', { className: 'lf-node-empty-icon' }, h(Icon, { name: 'cpu', size: 25 })),
            h('h3', null, t.node.emptyTitle),
            h('p', null, t.node.emptyDesc)));
      }
      const titleOf = (id) => {
        if (!id) return '—';
        const found = (run.workflow.nodes || []).find((item) => item.id === id);
        return found ? (found.title || id) : id;
      };
      const status = node.status || 'pending';
      const errorText = node.error || node.lastError;
      const gate = node.gate && typeof node.gate === 'object' ? node.gate : null;
      const reworks = Array.isArray(run.reworkFeedback && run.reworkFeedback[def.id]) ? run.reworkFeedback[def.id] : [];
      const nodeArtifacts = (run.artifacts || []).filter((artifact) => artifactIsActive(artifact) && artifact.nodeId === def.id);
      const duration = Number.isFinite(Number(node.durationMs)) ? Number(node.durationMs)
        : (node.startedAt && node.endedAt ? new Date(node.endedAt).getTime() - new Date(node.startedAt).getTime() : null);
      const provider = node.provider || def.provider || (def.type === 'human_gate' ? 'human' : 'auto');
      const executor = def.type === 'human_gate' ? t.roles.human : (def.type === 'script' ? t.nodeTypes.script : providerLabel(provider, t));
      const model = node.model || def.model || null;
      const attempt = Number.isFinite(Number(node.attempt)) ? Number(node.attempt) : 0;
      const typeLabel = t.nodeTypes[def.type] || def.type || '—';
      const promptText = (node.prompt !== undefined && node.prompt !== null && String(node.prompt)) || def.instructions || '';
      const result = node.result && typeof node.result === 'object' && !Array.isArray(node.result) ? node.result : null;
      const findings = result && Array.isArray(result.findings) ? result.findings : [];
      const checks = result && Array.isArray(result.checks) ? result.checks : [];
      const verdictText = result && result.verdict !== undefined && result.verdict !== null && result.verdict !== ''
        ? readableValue(result.verdict) : '';
      const summaryText = result && result.summary !== undefined && result.summary !== null ? readableValue(result.summary) : '';
      const routeText = result && result.route !== undefined && result.route !== null && result.route !== ''
        ? readableValue(result.route) : '';
      const checkpoint = node.checkpoint == null ? null
        : (typeof node.checkpoint === 'string' ? { commit: node.checkpoint }
          : (typeof node.checkpoint === 'object' && !Array.isArray(node.checkpoint) ? node.checkpoint : null));
      const usage = tokenParts(node.tokenUsage);
      const usageBits = usage ? [
        usage.input !== null ? t.node.tokenInput + ' ' + formatCount(usage.input) : '',
        usage.output !== null ? t.node.tokenOutput + ' ' + formatCount(usage.output) : '',
        usage.total !== null ? t.node.tokenTotal + ' ' + formatCount(usage.total) : '',
      ].filter(Boolean) : [];
      const workspaceAccess = node.workspaceAccess !== undefined && node.workspaceAccess !== null ? readableValue(node.workspaceAccess) : '';
      const workspacePath = node.workspacePath !== undefined && node.workspacePath !== null ? stringValue(node.workspacePath) : '';
      const sessionId = node.sessionId !== undefined && node.sessionId !== null && node.sessionId !== '' ? readableValue(node.sessionId) : '';
      function stringValue(value) {
        if (typeof value === 'string') return value;
        return readableValue(value);
      }
      function validTime(value) {
        if (value === undefined || value === null || value === '') return false;
        return Number.isFinite(new Date(value).getTime());
      }
      function changedFilesText(value) {
        if (Array.isArray(value)) return formatCount(value.length);
        if (finiteNumber(value) !== null) return formatCount(value);
        return readableValue(value) || '—';
      }
      function findingItem(item, index) {
        if (item === null || item === undefined) return null;
        if (typeof item !== 'object' || Array.isArray(item)) {
          return h('li', { className: 'lf-finding-item', key: index }, h('span', { className: 'lf-finding-text' }, readableValue(item)));
        }
        const rawSeverity = item.severity !== undefined ? item.severity : item.level;
        const severity = rawSeverity !== undefined && rawSeverity !== null && rawSeverity !== '' ? readableValue(rawSeverity) : '';
        const title = item.title !== undefined && item.title !== '' ? readableValue(item.title)
          : (item.name !== undefined && item.name !== '' ? readableValue(item.name) : '');
        const rawMessage = item.message !== undefined ? item.message
          : (item.detail !== undefined ? item.detail : item.description);
        const message = rawMessage !== undefined && rawMessage !== null && rawMessage !== '' ? readableValue(rawMessage)
          : (title ? '' : readableValue(item));
        return h('li', { className: 'lf-finding-item', key: index },
          severity ? h('span', { className: 'lf-tag lf-tag-' + severityTone(severity) + ' lf-finding-severity' }, severity) : null,
          h('div', { className: 'lf-finding-body' },
            title ? h('strong', null, title) : null,
            message ? h('span', { className: 'lf-finding-message' }, message) : null));
      }
      function checkItem(item, index) {
        if (item === null || item === undefined) return null;
        if (typeof item !== 'object' || Array.isArray(item)) {
          return h('li', { className: 'lf-check-entry', key: index },
            h('span', { className: 'lf-tag lf-tag-idle' }, t.node.checkUnknown),
            h('span', { className: 'lf-check-body' }, readableValue(item)));
        }
        const title = item.name !== undefined && item.name !== '' ? readableValue(item.name)
          : (item.title !== undefined && item.title !== '' ? readableValue(item.title)
            : (item.label !== undefined && item.label !== '' ? readableValue(item.label) : ''));
        const rawStatus = item.status !== undefined ? item.status : (typeof item.passed === 'boolean' ? (item.passed ? 'passed' : 'failed') : '');
        const statusText = readableValue(rawStatus);
        const lowered = statusText.toLowerCase();
        const passed = item.passed === true || /^(pass|passed|success|succeeded|ok|true)$/.test(lowered);
        const failed = item.passed === false || /^(fail|failed|error|false|blocked|failure)$/.test(lowered);
        const tone = passed ? 'success' : (failed ? 'error' : (/(warn|pending|skipped|unknown)/.test(lowered) ? (/(warn|pending)/.test(lowered) ? 'warn' : 'idle') : 'idle'));
        const label = passed ? t.node.checkPassed : (failed ? t.node.checkFailed : (statusText || t.node.checkUnknown));
        const rawDetail = item.detail !== undefined ? item.detail : (item.message !== undefined ? item.message : item.reason);
        const detail = rawDetail !== undefined && rawDetail !== null && rawDetail !== '' ? readableValue(rawDetail) : '';
        return h('li', { className: 'lf-check-entry', key: index },
          h('span', { className: 'lf-tag lf-tag-' + tone + ' lf-check-status' }, label),
          h('div', { className: 'lf-check-body' },
            title ? h('strong', null, title) : (!detail ? h('span', null, statusText || t.node.checkUnknown) : null),
            detail ? h('span', { className: 'lf-check-detail' }, detail) : null));
      }
      return h('section', { className: 'lf-card lf-node-detail', 'aria-labelledby': 'lf-node-detail-title' },
        h('div', { className: 'lf-section-head' },
          h('div', null,
            h('div', { className: 'lf-eyebrow' }, t.node.eyebrow),
            h('h3', { id: 'lf-node-detail-title' }, def.title || def.id)),
          h(StatusPill, { status: status })),
        h('div', { className: 'lf-kv-grid' },
          kv(t.node.role, roleLabel(def.role, t)),
          kv(t.node.type, typeLabel),
          kv(t.node.executor, executor),
          model ? kv(t.node.model, model) : null,
          kv(t.node.attempt, String(attempt) + (def.maxAttempts ? ' / ' + def.maxAttempts : '')),
          duration !== null && Number.isFinite(duration) && duration >= 0 ? kv(t.node.duration, formatDuration(duration)) : null,
          Number.isFinite(Number(node.exitCode)) ? kv(t.node.exitCode, String(node.exitCode)) : null,
          kv(t.node.nodeId, def.id),
          workspaceAccess ? kv(t.node.workspaceAccess, workspaceAccess) : null,
          workspacePath ? kv(t.node.workspacePath, h('code', { className: 'lf-path lf-workspace-path' }, workspacePath), true) : null,
          sessionId ? kv(t.node.sessionId, h('code', { className: 'lf-mono lf-session-id' }, sessionId), true) : null,
          usage ? kv(t.node.tokenUsage, h('span', { className: 'lf-token-usage' }, usageBits.join(' · '))) : null),
        checkpoint ? h('div', { className: 'lf-checkpoint-card' },
          h('div', { className: 'lf-subhead' }, h(Icon, { name: 'file', size: 15 }), h('strong', null, t.node.checkpoint)),
          h('div', { className: 'lf-kv-grid' },
            checkpoint.commit !== undefined && checkpoint.commit !== null && checkpoint.commit !== ''
              ? kv(t.node.checkpointCommit, h('code', { className: 'lf-mono lf-commit-code' }, readableValue(checkpoint.commit))) : null,
            checkpoint.branch !== undefined && checkpoint.branch !== null && checkpoint.branch !== ''
              ? kv(t.node.checkpointBranch, h('code', { className: 'lf-mono' }, readableValue(checkpoint.branch))) : null,
            checkpoint.changedFiles !== undefined || finiteNumber(checkpoint.insertions) !== null || finiteNumber(checkpoint.deletions) !== null
              ? kv(t.node.changedFiles, h('span', { className: 'lf-checkpoint-diff' },
                checkpoint.changedFiles !== undefined && checkpoint.changedFiles !== null
                  ? h('span', { className: 'lf-checkpoint-files' }, changedFilesText(checkpoint.changedFiles)) : null,
                finiteNumber(checkpoint.insertions) !== null
                  ? h('span', { className: 'lf-diff-add lf-mono' }, '+' + formatCount(checkpoint.insertions)) : null,
                finiteNumber(checkpoint.deletions) !== null
                  ? h('span', { className: 'lf-diff-del lf-mono' }, '-' + formatCount(checkpoint.deletions)) : null)) : null)) : null,
        gate ? h('div', { className: 'lf-gate-result' },
          h('div', { className: 'lf-gate-result-head' },
            h('strong', null, t.node.gateTitle),
            h('span', { className: 'lf-pill lf-pill-' + gateStatusTone(gate) + ' lf-pill-sm' }, gateStatusText(gate, t))),
          h('div', { className: 'lf-kv-grid' },
            kv(t.node.gateComment, gate.comment ? gate.comment : t.node.gateEmptyComment, true),
            gate.targetNodeId ? kv(t.node.gateTarget, titleOf(gate.targetNodeId)) : null,
            gate.decidedAt ? kv(t.node.gateAt, localDate(gate.decidedAt, lang, true)) : null,
            Number.isFinite(Number(gate.round)) && Number(gate.round) > 0 ? kv(t.node.gateRound, String(gate.round)) : null)) : null,
        result ? h('div', { className: 'lf-result-card' },
          h('div', { className: 'lf-result-head' },
            h('strong', null, t.node.resultTitle),
            verdictText ? h('span', { className: 'lf-pill lf-pill-sm lf-pill-' + verdictTone(verdictText) + ' lf-verdict-badge' }, verdictText) : null),
          summaryText ? h('div', { className: 'lf-result-summary-row' },
            h('span', { className: 'lf-result-label' }, t.node.summary), h('p', { className: 'lf-result-summary' }, summaryText)) : null,
          routeText ? h('div', { className: 'lf-result-summary-row' },
            h('span', { className: 'lf-result-label' }, t.node.route), h('code', { className: 'lf-mono lf-result-route' }, routeText)) : null,
          h('div', { className: 'lf-result-group' },
            h('span', { className: 'lf-result-label' }, t.node.findings + ' (' + findings.length + ')'),
            findings.length ? h('ul', { className: 'lf-result-list lf-findings-list' }, findings.map(findingItem))
              : h('p', { className: 'lf-result-empty' }, t.node.noFindings)),
          h('div', { className: 'lf-result-group' },
            h('span', { className: 'lf-result-label' }, t.node.checks + ' (' + checks.length + ')'),
            checks.length ? h('ul', { className: 'lf-result-list lf-checks-list' }, checks.map(checkItem))
              : h('p', { className: 'lf-result-empty' }, t.node.noChecks))) : null,
        errorText ? h('div', { className: 'lf-error-card' },
          h('div', { className: 'lf-error-card-head' }, h(Icon, { name: 'alert', size: 15 }),
            h('strong', null, node.error ? t.node.error : t.node.lastError)),
          h('pre', null, String(errorText)),
          !node.error && node.lastError && !TERMINAL_STATUSES[status] ? h('div', { className: 'lf-error-note' }, h(Icon, { name: 'refresh', size: 13 }), h('span', null, t.node.retryNote)) : null) : null,
        reworks.length ? h('div', { className: 'lf-feedback-card' },
          h('div', { className: 'lf-feedback-head' }, h(Icon, { name: 'refresh', size: 15 }), h('strong', null, t.node.reworkTitle)),
          reworks.map((item, index) => h('div', { className: 'lf-feedback-item', key: index },
            h('div', { className: 'lf-feedback-meta' }, fmt(t.node.reworkRound, {
              n: item.round || index + 1, from: item.fromTitle || titleOf(item.from) || '—', time: localDate(item.at, lang, true),
            })),
            h('p', null, item.comment || t.node.gateEmptyComment)))) : null,
        liveLogTail || status === 'running' || validTime(node.lastActivityAt) || validTime(node.heartbeatAt)
          ? h('div', { className: 'lf-live-activity' },
            h('div', { className: 'lf-subhead' }, h(Icon, { name: 'terminal', size: 15 }), h('strong', null, t.node.liveLog),
              h('span', { className: 'lf-count-text' }, t.node.liveLogTail)),
            h('div', { className: 'lf-live-meta' },
              validTime(node.lastActivityAt) ? h('span', { className: 'lf-live-time-item lf-live-last-activity' },
                h(Icon, { name: 'clock', size: 13 }),
                h('span', null, t.node.lastActivity + ' ' + localDate(node.lastActivityAt, lang, true))) : null,
              validTime(node.heartbeatAt) ? h('span', { className: 'lf-live-time-item lf-live-heartbeat', title: t.node.heartbeat },
                h(Icon, { name: 'refresh', size: 13 }),
                h('span', null, fmt(t.node.heartbeatOnly, { time: localDate(node.heartbeatAt, lang, true) }))) : null,
              !validTime(node.lastActivityAt) && !validTime(node.heartbeatAt)
                ? h('span', { className: 'lf-hint' }, t.node.noActivity) : null),
            liveLogTail.trim()
              ? h('pre', {
                ref: liveLogRef, className: 'lf-pre lf-live-log', tabIndex: 0, 'aria-label': t.node.liveLogAria,
              }, liveLogTail)
              : h('div', { className: 'lf-live-empty' }, t.node.liveLogEmpty)) : null,
        promptText ? h('details', { className: 'lf-details' },
          h('summary', null, t.node.prompt, h('span', { className: 'lf-details-extra' }, ' · ' + formatBytes(new TextEncoder().encode(promptText).length, t))),
          h('div', { className: 'lf-details-body' },
            h('pre', { className: 'lf-pre', tabIndex: 0, 'aria-label': t.node.prompt }, promptText))) : null,
        h('div', { className: 'lf-output-block' },
          h('div', { className: 'lf-subhead' }, h('strong', null, t.node.output)),
          node.output !== undefined && node.output !== null && String(node.output).length > 0
            ? h('pre', { className: 'lf-pre', tabIndex: 0, 'aria-label': t.node.output }, String(node.output))
            : h('div', { className: 'lf-output-empty' }, t.node.outputEmpty)),
        node.stderr && String(node.stderr).trim() ? h('details', { className: 'lf-details lf-details-error' },
          h('summary', null, t.node.stderr),
          h('div', { className: 'lf-details-body' },
            h('pre', { className: 'lf-pre lf-pre-error', tabIndex: 0, 'aria-label': t.node.stderr }, String(node.stderr)))) : null,
        h('div', { className: 'lf-output-block' },
          h('div', { className: 'lf-subhead' }, h('strong', null, t.node.artifactsTitle), h('span', { className: 'lf-count-text' }, String(nodeArtifacts.length))),
          nodeArtifacts.length
            ? h('div', { className: 'lf-node-artifacts' }, nodeArtifacts.map((artifact) => h('div', { className: 'lf-node-artifact', key: artifact.id },
              h(Icon, { name: 'file', size: 15 }),
              h('div', { className: 'lf-node-artifact-main' },
                h('div', { className: 'lf-node-artifact-name' }, artifact.name),
                h('div', { className: 'lf-artifact-meta' },
                  h('span', { className: 'lf-kind-badge' }, kindLabel(artifact.kind, t)),
                  h('span', null, formatBytes(artifact.size, t)),
                  h('span', null, artifact.mediaType || '—'))),
              h(Button, { size: 'sm', icon: 'eye', onClick: () => props.onPreview(artifact), 'aria-label': fmt(t.artifacts.previewAria, { name: artifact.name }) }, t.common.preview))))
            : h('div', { className: 'lf-output-empty' }, t.node.artifactsEmpty)));

      function kv(label, value, wrap) {
        return h('div', { className: 'lf-kv' + (wrap ? ' lf-kv-wide' : '') },
          h('span', { className: 'lf-kv-label' }, label),
          h('span', { className: 'lf-kv-value' }, value));
      }
    }

    function ArtifactPreviewModal(props) {
      const t = copy();
      const artifact = props.artifact;
      const [loading, setLoading] = useState(true);
      const [result, setResult] = useState(null);
      const [error, setError] = useState('');
      const [attempt, setAttempt] = useState(0);
      const [downloadBusy, setDownloadBusy] = useState(false);
      const [downloadError, setDownloadError] = useState('');
      const [imageFailed, setImageFailed] = useState(false);
      useEffect(() => {
        const controller = new AbortController();
        let alive = true;
        setLoading(true);
        setError('');
        setResult(null);
        setImageFailed(false);
        props.onReadArtifact(props.runId, artifact.id, controller.signal).then((value) => {
          if (!alive) return;
          setResult(value);
          setLoading(false);
        }).catch((err) => {
          if (!alive || (err && err.name === 'AbortError')) return;
          setError(err && err.message ? err.message : String(err));
          setLoading(false);
        });
        return () => { alive = false; controller.abort(); };
      }, [props.runId, artifact.id, attempt]);
      async function download() {
        if (!result || downloadBusy) return;
        setDownloadBusy(true);
        setDownloadError('');
        try {
          triggerBlobDownload(result, artifact.name);
        } catch (err) {
          setDownloadError(fmt(t.artifacts.downloadError, { message: err && err.message ? err.message : String(err) }));
        } finally {
          setDownloadBusy(false);
        }
      }
      const mediaType = (result && result.mediaType) || artifact.mediaType || 'application/octet-stream';
      const isImage = /^image\//i.test(mediaType);
      const localPath = (result && result.path) || artifact.path || artifact.relativePath || '';
      let body;
      if (loading) {
        body = h('div', { className: 'lf-preview-state', role: 'status' }, h(Spinner, { size: 20 }), h('span', null, t.artifacts.loading));
      } else if (error) {
        body = h('div', { className: 'lf-banner lf-banner-error', role: 'alert' },
          h(Icon, { name: 'alert', size: 17 }),
          h('div', { className: 'lf-grow' },
            h('strong', null, t.artifacts.readError + '：'),
            h('div', null, error)),
          h(Button, { size: 'sm', icon: 'refresh', onClick: () => setAttempt((n) => n + 1) }, t.common.retry));
      } else if (result && result.textual) {
        body = h('pre', { className: 'lf-pre lf-preview-pre', tabIndex: 0, 'aria-label': result.name || artifact.name },
          result.text !== undefined && result.text !== null && result.text !== '' ? result.text : t.artifacts.emptyText);
      } else if (result && isImage && result.base64 && !imageFailed) {
        body = h('div', { className: 'lf-preview-image-wrap' },
          h('img', {
            className: 'lf-preview-image', alt: fmt(t.artifacts.imageAlt, { name: result.name || artifact.name }),
            src: 'data:' + mediaType + ';base64,' + result.base64, onError: () => setImageFailed(true),
          }));
      } else {
        body = h('div', { className: 'lf-binary-note' + (result && isImage && imageFailed ? ' lf-binary-error' : '') },
          h(Icon, { name: 'file', size: 23 }),
          h('div', null,
            h('p', null, result && isImage && imageFailed ? t.artifacts.imageFailed : t.artifacts.binary),
            h('p', { className: 'lf-binary-type' }, mediaType + ' · ' + formatBytes((result && result.size) || artifact.size, t)),
            localPath ? h('div', { className: 'lf-local-path' }, h('span', { className: 'lf-kv-label' }, t.artifacts.localPath), h('code', { className: 'lf-path' }, localPath)) : null));
      }
      return h(Modal, { open: true, titleId: 'lf-preview-title', onClose: props.onClose, wide: true, initialFocusSelector: '.lf-modal-close' },
        h('div', { className: 'lf-modal-head' },
          h('div', { className: 'lf-modal-heading' },
            h('div', { className: 'lf-eyebrow' }, t.artifacts.previewTitle),
            h('h2', { id: 'lf-preview-title' }, (result && result.name) || artifact.name || t.artifacts.previewTitle)),
          h('button', { type: 'button', className: 'lf-btn lf-btn-ghost lf-btn-sm lf-icon-only lf-modal-close', onClick: props.onClose, 'aria-label': t.common.closePreview },
            h(Icon, { name: 'x', size: 17 }))),
        h('div', { className: 'lf-modal-body lf-preview-body' },
          h('div', { className: 'lf-preview-meta' },
            h('span', { className: 'lf-kind-badge' }, kindLabel(artifact.kind, t)),
            mediaType ? h('span', { className: 'lf-mini-tag' }, mediaType) : null,
            h('span', { className: 'lf-mini-tag' }, formatBytes((result && result.size) || artifact.size, t)),
            localPath ? h('span', { className: 'lf-preview-path', title: localPath }, localPath) : null),
          downloadError ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' },
            h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, downloadError)) : null,
          h('div', { className: 'lf-preview-content' }, body)),
        h('div', { className: 'lf-modal-foot' },
          h(Button, { variant: 'primary', icon: 'download', busy: downloadBusy, disabled: loading || Boolean(error) || !result, onClick: download }, downloadBusy ? t.common.downloading : t.common.download),
          h(Button, { onClick: props.onClose }, t.common.close)));
    }

    function ArtifactPanel(props) {
      const t = copy();
      const lang = detectLang();
      const run = props.run;
      const [downloadingId, setDownloadingId] = useState('');
      const [downloadError, setDownloadError] = useState('');
      const active = useMemo(() => (run.artifacts || []).filter(artifactIsActive), [run.artifacts]);
      const finalArtifact = useMemo(() => finalArtifactOf(run), [run.finalReport, run.artifacts]);
      const groups = useMemo(() => {
        const order = ['contract', 'stdout', 'diff', 'stderr', 'report', 'other'];
        const rest = active.filter((artifact) => !finalArtifact || artifact.id !== finalArtifact.id);
        const result = [];
        order.forEach((kind) => {
          const items = rest.filter((artifact) => {
            const k = artifact.kind || 'other';
            return kind === 'other' ? order.indexOf(k) === -1 || k === 'other' : k === kind;
          });
          if (items.length) result.push({ key: kind, label: kindLabel(kind, t), items: items });
        });
        return result;
      }, [active, finalArtifact, lang]);
      const nodeTitles = useMemo(() => {
        const map = new Map();
        ((run.workflow && run.workflow.nodes) || []).forEach((def) => map.set(def.id, def.title || def.id));
        return map;
      }, [run.workflow]);
      async function download(artifact) {
        if (downloadingId) return;
        setDownloadingId(artifact.id);
        setDownloadError('');
        try {
          const result = await props.onReadArtifact(run.id, artifact.id);
          triggerBlobDownload(result, artifact.name);
        } catch (err) {
          setDownloadError(fmt(t.artifacts.downloadError, { message: err && err.message ? err.message : String(err) }));
        } finally {
          setDownloadingId('');
        }
      }
      function row(artifact, isFinal) {
        const nodeTitle = artifact.nodeId ? (nodeTitles.get(artifact.nodeId) || artifact.nodeId) : t.artifacts.system;
        return h('article', { className: 'lf-artifact-item' + (isFinal ? ' lf-artifact-final' : ''), key: artifact.id, 'aria-label': artifact.name },
          h('div', { className: 'lf-artifact-top' },
            h(Icon, { name: isFinal ? 'shield' : 'file', size: 16, className: isFinal ? 'lf-fg-brand' : '' }),
            h('div', { className: 'lf-artifact-name' }, artifact.name),
            h('span', { className: 'lf-kind-badge' + (isFinal ? ' lf-kind-final' : '') }, isFinal ? t.artifacts.finalBadge : kindLabel(artifact.kind, t))),
          h('div', { className: 'lf-artifact-meta' },
            h('span', { className: 'lf-artifact-node', title: nodeTitle }, h(Icon, { name: 'cpu', size: 12 }), h('span', null, nodeTitle)),
            h('span', null, formatBytes(artifact.size, t)),
            artifact.mediaType ? h('span', { className: 'lf-artifact-mime' }, artifact.mediaType) : null),
          h('div', { className: 'lf-artifact-actions' },
            h(Button, { size: 'sm', icon: 'eye', onClick: () => props.onPreview(artifact), 'aria-label': fmt(t.artifacts.previewAria, { name: artifact.name }) }, t.common.preview),
            h(Button, { size: 'sm', icon: 'download', busy: downloadingId === artifact.id, disabled: Boolean(downloadingId) && downloadingId !== artifact.id, onClick: () => download(artifact), 'aria-label': fmt(t.artifacts.downloadAria, { name: artifact.name }) }, downloadingId === artifact.id ? t.common.downloading : t.common.download)));
      }
      return h('section', { className: 'lf-card lf-card-pad lf-artifacts-panel', 'aria-labelledby': 'lf-artifacts-title' },
        h('div', { className: 'lf-section-head' },
          h('div', null,
            h('h3', { id: 'lf-artifacts-title' }, t.artifacts.title),
            h('div', { className: 'lf-section-sub' }, t.artifacts.subtitle)),
          h('span', { className: 'lf-count-text' }, String(active.length))),
        downloadError ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert', style: { marginBottom: '10px' } },
          h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, downloadError)) : null,
        active.length
          ? h('div', { className: 'lf-artifacts' },
            finalArtifact ? h('div', { className: 'lf-artifact-group' },
              h('div', { className: 'lf-artifact-group-title' }, h(Icon, { name: 'shield', size: 12 }), h('span', null, t.artifacts.finalBadge)),
              row(finalArtifact, true)) : null,
            groups.map((group) => h('div', { className: 'lf-artifact-group', key: group.key },
              h('div', { className: 'lf-artifact-group-title' }, group.label),
              group.items.map((artifact) => row(artifact, false)))))
          : h('div', { className: 'lf-empty-inline' }, h(Icon, { name: 'folder', size: 22 }), h('p', null, t.artifacts.empty)));
    }

    function EventTimeline(props) {
      const t = copy();
      const lang = detectLang();
      const run = props.run;
      const [expanded, setExpanded] = useState(true);
      const events = Array.isArray(run.events) ? run.events : [];
      const recent = events.slice(-20).reverse();
      const nodeTitles = useMemo(() => {
        const map = new Map();
        ((run.workflow && run.workflow.nodes) || []).forEach((def) => map.set(def.id, def.title || def.id));
        return map;
      }, [run.workflow]);
      return h('section', { className: 'lf-card lf-card-pad lf-timeline', 'aria-labelledby': 'lf-timeline-title' },
        h('div', { className: 'lf-section-head lf-timeline-head' },
          h('div', null,
            h('h3', { id: 'lf-timeline-title' }, t.timeline.title),
            h('div', { className: 'lf-section-sub' }, fmt(t.timeline.count, { n: events.length }))),
          h('button', {
            type: 'button', className: 'lf-link-btn lf-inline-icon-btn', 'aria-expanded': expanded, 'aria-controls': 'lf-timeline-body',
            onClick: () => setExpanded((value) => !value), 'aria-label': expanded ? t.timeline.collapse : t.timeline.expand,
          }, h('span', null, expanded ? t.common.collapse : t.common.expand), h(Icon, { name: expanded ? 'chevronDown' : 'chevronRight', size: 14 }))),
        !expanded ? null : (recent.length
          ? h('div', { id: 'lf-timeline-body' },
            events.length > recent.length ? h('div', { className: 'lf-hint lf-timeline-limit' }, fmt(t.timeline.showing, { n: recent.length, total: events.length })) : null,
            h('ol', { className: 'lf-timeline-list' }, recent.map((event, index) => {
              const meta = eventMeta(event.type);
              const nodeTitle = event.nodeId ? nodeTitles.get(event.nodeId) : null;
              return h('li', { className: 'lf-event', key: event.seq !== undefined ? event.seq : index },
                h('time', { className: 'lf-event-time', dateTime: event.at || undefined }, clockTime(event.at, lang)),
                h('span', { className: 'lf-event-icon lf-fg-' + meta[1] }, h(Icon, { name: meta[0], size: 15 })),
                h('div', { className: 'lf-event-body' },
                  h('div', { className: 'lf-event-kind' }, eventLabel(event.type, t), nodeTitle ? h('span', { className: 'lf-event-node' }, ' · ' + nodeTitle) : null),
                  h('div', { className: 'lf-event-message' }, event.message || '—')));
            })))
          : h('div', { id: 'lf-timeline-body', className: 'lf-empty-inline lf-empty-inline-small' }, h(Icon, { name: 'history', size: 21 }), h('p', null, t.timeline.empty))));
    }

    function runProgress(run) {
      const defs = (run && run.workflow && run.workflow.nodes) || [];
      let done = 0;
      defs.forEach((def) => {
        const node = run.nodes && run.nodes[def.id];
        if (node && TERMINAL_STATUSES[node.status]) done += 1;
      });
      return { done: done, total: defs.length, percent: defs.length ? Math.round((done / defs.length) * 100) : 0 };
    }
    function summaryProgress(summary) {
      if (!summary || !summary.progress || typeof summary.progress !== 'object') return { done: 0, total: 0 };
      const done = Number(summary.progress.done) || 0;
      const total = Number(summary.progress.total) || 0;
      return { done: done, total: total };
    }

    function RunDetail(props) {
      const t = copy();
      const x = extraCopy();
      const lang = detectLang();
      const run = props.run;
      const [busyOp, setBusyOp] = useState('');
      const [actionError, setActionError] = useState('');
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [previewArtifact, setPreviewArtifact] = useState(null);
      const [rerunNode, setRerunNode] = useState(null);
      const gates = pendingGateNodes(run);
      const rerunCandidates = rerunEligibleNodes(run);
      const progress = runProgress(run);
      const isTerminal = Boolean(TERMINAL_STATUSES[run.status]);
      const defs = (run.workflow && run.workflow.nodes) || [];
      const selectedDef = defs.find((def) => def.id === props.selectedNodeId) || null;
      const selectedNode = selectedDef && run.nodes ? run.nodes[selectedDef.id] : null;
      const started = run.startedAt ? new Date(run.startedAt).getTime() : NaN;
      const ended = run.endedAt ? new Date(run.endedAt).getTime() : (isTerminal ? new Date(run.updatedAt || run.startedAt || 0).getTime() : Date.now());
      const elapsed = Number.isFinite(started) && Number.isFinite(ended) && ended >= started ? ended - started : null;
      const providers = [];
      defs.forEach((def) => {
        const node = run.nodes && run.nodes[def.id];
        const id = (node && node.provider) || def.provider;
        if (id && id !== 'auto' && !providers.includes(id)) providers.push(id);
      });
      if (!providers.length) providers.push('auto');
      const wsInfo = run.workspaceInfo && typeof run.workspaceInfo === 'object' ? run.workspaceInfo : null;
      const wsMode = wsInfo && wsInfo.mode === 'worktree' ? 'worktree' : 'shared';
      const checkpointCount = defs.reduce((count, def) => count + (run.nodes && run.nodes[def.id] && run.nodes[def.id].checkpoint ? 1 : 0), 0);
      const autoReworkCount = Number.isFinite(Number(run.autoReworkCount)) ? Number(run.autoReworkCount) : (Array.isArray(run.autoReworkHistory) ? run.autoReworkHistory.length : 0);
      const runTokens = tokenParts(run.usage);
      const tokenLimit = finiteNumber(run.policy && run.policy.maxTokensPerRun);

      async function operate(op) {
        if (busyOp) return;
        setBusyOp(op);
        setActionError('');
        try {
          await props.onControl(run.id, op);
          setConfirmDelete(false);
        } catch (err) {
          setActionError(err && err.message ? err.message : String(err));
        } finally {
          setBusyOp('');
        }
      }
      async function remove() {
        if (busyOp) return;
        setBusyOp('delete');
        setActionError('');
        try {
          await props.onDeleteRun(run.id);
        } catch (err) {
          setActionError(err && err.message ? err.message : String(err));
          setBusyOp('');
        }
      }
      let controlButtons = [];
      if (run.status === 'running' || run.status === 'waiting_approval') {
        controlButtons.push(h(Button, { key: 'pause', icon: 'pause', busy: busyOp === 'pause', disabled: Boolean(busyOp), onClick: () => operate('pause') }, t.desk.pause));
      }
      if (run.status === 'paused') {
        controlButtons.push(h(Button, { key: 'resume', variant: gates.length ? 'secondary' : 'primary', icon: 'play', busy: busyOp === 'resume', disabled: Boolean(busyOp), onClick: () => operate('resume') }, t.desk.resume));
      }
      if (!isTerminal) {
        controlButtons.push(h(Button, { key: 'cancel', variant: 'ghost', className: 'lf-btn-quiet-danger', icon: 'square', busy: busyOp === 'cancel', disabled: Boolean(busyOp), onClick: () => operate('cancel') }, t.desk.cancelRun));
      }
      if (run.status === 'failed' || run.status === 'cancelled') {
        controlButtons.push(h(Button, { key: 'retry', variant: 'primary', icon: 'refresh', busy: busyOp === 'retry', disabled: Boolean(busyOp), onClick: () => operate('retry') }, t.desk.retryRun));
      }
      if (rerunCandidates.length) {
        controlButtons.push(h(Button, {
          key: 'rerun', icon: 'refresh', disabled: Boolean(busyOp),
          onClick: () => setRerunNode((selectedDef && rerunCandidates.some((def) => def.id === selectedDef.id)) ? selectedDef.id : rerunCandidates[0].id),
        }, x.rerunNow));
      }
      if (isTerminal && !confirmDelete) {
        controlButtons.push(h(Button, { key: 'delete', variant: 'ghost', className: 'lf-btn-quiet-danger', icon: 'trash', disabled: Boolean(busyOp), onClick: () => { setConfirmDelete(true); setActionError(''); } }, t.desk.deleteRun));
      }
      if (typeof props.onDiagnostics === 'function') {
        controlButtons.push(h(DiagnosticsControl, {
          key: 'diagnostics', runId: run.id, onDiagnostics: props.onDiagnostics,
          variant: 'ghost', size: 'sm', buttonLabel: t.diagnostics.copy,
        }));
      }

      return h('div', { className: 'lf-detail' },
        h('section', { className: 'lf-card lf-run-head', 'aria-labelledby': 'lf-run-title' },
          h('div', { className: 'lf-run-head-top' },
            h('div', { className: 'lf-run-heading' },
              h('div', { className: 'lf-eyebrow' }, h(Icon, { name: 'loop', size: 13 }), t.desk.runEyebrow),
              h('div', { className: 'lf-run-title-row' },
                h('h2', { id: 'lf-run-title' }, run.title || t.desk.runEyebrow),
                h(StatusPill, { status: run.status }))),
            h('div', { className: 'lf-run-actions', role: 'group', 'aria-label': t.desk.runEyebrow + ' — ' + t.runs.colActions }, controlButtons)),
          gates.length ? h('div', { className: 'lf-gate-alert', role: 'status' },
            h(Icon, { name: 'lock', size: 16 }), h('strong', null, fmt(t.desk.gateSummary, { n: gates.length }))) : null,
          actionError ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' },
            h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, actionError)) : null,
          run.budgetExceeded ? h('div', { className: 'lf-banner lf-banner-warn lf-budget-banner', role: 'status' },
            h(Icon, { name: 'alert', size: 16 }),
            h('span', { className: 'lf-grow' }, run.budgetOverride ? t.workspace.budgetOverridden : t.workspace.budgetExceeded)) : null,
          h('div', { className: 'lf-run-context', 'aria-label': t.workspace.title },
            wsInfo ? h('span', { className: 'lf-context-chip ' + (wsMode === 'worktree' ? 'lf-context-chip-brand' : 'lf-context-chip-muted') },
              h(Icon, { name: wsMode === 'worktree' ? 'folder' : 'alert', size: 13 }),
              h('span', null, t.workspace[wsMode] || wsMode)) : null,
            wsInfo && wsInfo.integrationBranch ? h('span', { className: 'lf-context-chip' },
              h('span', null, t.workspace.integrationBranch + '：'), h('code', { className: 'lf-mono' }, readableValue(wsInfo.integrationBranch))) : null,
            wsInfo && wsInfo.integrationPath ? h('span', { className: 'lf-context-chip lf-context-path', title: wsInfo.integrationPath },
              h('span', null, t.workspace.integrationPath + '：'), h('code', { className: 'lf-mono' }, clampText(wsInfo.integrationPath, 48))) : null,
            wsInfo && wsInfo.reason ? h('span', { className: 'lf-context-chip lf-context-chip-warn', title: readableValue(wsInfo.reason) },
              h('span', null, t.workspace.reason + '：' + readableValue(wsInfo.reason))) : null,
            checkpointCount ? h('span', { className: 'lf-context-chip' }, h(Icon, { name: 'check', size: 13 }), h('span', null, fmt(t.workspace.checkpointCount, { n: checkpointCount }))) : null,
            autoReworkCount ? h('span', { className: 'lf-context-chip lf-context-chip-warn' }, h(Icon, { name: 'refresh', size: 13 }), h('span', null, fmt(t.workspace.autoReworkCount, { n: autoReworkCount }))) : null,
            runTokens ? h('span', { className: 'lf-context-chip', title: t.workspace.tokenUsage },
              h(Icon, { name: 'terminal', size: 13 }),
              h('span', null, t.workspace.totalToken + ' ' + formatCount(runTokens.total) +
                (tokenLimit !== null && tokenLimit > 0 ? ' / ' + formatCount(tokenLimit) : '') +
                (runTokens.input !== null || runTokens.output !== null ? '（' + fmt(t.workspace.inputToken) + ' ' + (runTokens.input === null ? '—' : formatCount(runTokens.input)) + ' · ' + t.workspace.outputToken + ' ' + (runTokens.output === null ? '—' : formatCount(runTokens.output)) + '）' : ''))) : null,
            tokenLimit !== null && tokenLimit > 0 ? h('span', { className: 'lf-context-chip ' + (run.budgetExceeded ? 'lf-context-chip-error' : 'lf-context-chip-muted') },
              h('span', null, t.workspace.budget + '：' + (run.budgetExceeded ? t.workspace.budgetPaused : t.workspace.budgetOk))) : null),
          confirmDelete ? h('div', { className: 'lf-confirm', role: 'alertdialog', 'aria-labelledby': 'lf-confirm-title' },
            h('div', { className: 'lf-confirm-icon' }, h(Icon, { name: 'trash', size: 18 })),
            h('div', { className: 'lf-confirm-text' },
              h('strong', { id: 'lf-confirm-title' }, t.desk.confirmDeleteTitle),
              h('p', null, fmt(t.desk.confirmDeleteDesc, { id: run.id }))),
            h('div', { className: 'lf-confirm-actions' },
              h(Button, { size: 'sm', disabled: Boolean(busyOp), onClick: () => setConfirmDelete(false) }, t.common.cancel),
              h(Button, { size: 'sm', variant: 'danger-solid', icon: 'trash', busy: busyOp === 'delete', disabled: Boolean(busyOp), onClick: remove }, t.desk.confirmDeleteOk))) : null,
          h('div', { className: 'lf-goal' },
            h('div', { className: 'lf-kv-label' }, t.desk.runGoal),
            h('div', { className: 'lf-goal-text' }, run.goal || '—')),
          h('div', { className: 'lf-meta-grid' },
            meta(t.desk.metaWorkspace, h('code', { className: 'lf-path', title: run.workspace || '' }, run.workspace || '—')),
            meta(t.desk.metaExecutor, providers.map((id) => providerLabel(id, t)).join(' · ')),
            meta(t.desk.metaTemplate, templateLabel(run.template || (run.plan && run.plan.template), t)),
            meta(t.desk.metaStarted, localDate(run.startedAt || run.createdAt, lang, true)),
            meta(t.desk.metaDuration, isTerminal ? (elapsed !== null ? formatDuration(elapsed) : '—') : (elapsed !== null ? formatDuration(elapsed) + ' · ' + t.desk.runningElapsed : t.desk.runningElapsed)),
            meta(t.desk.metaUpdated, localDate(run.updatedAt, lang, true))),
          h('div', { className: 'lf-progress-row' },
            h('div', {
              className: 'lf-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': progress.total || 0,
              'aria-valuenow': progress.done, 'aria-label': fmt(t.desk.progressAria, { done: progress.done, total: progress.total }),
            }, h('div', { className: 'lf-progress-bar', style: { width: Math.max(0, Math.min(100, progress.percent)) + '%' } })),
            h('div', { className: 'lf-progress-text' },
              h('span', null, progress.done + ' / ' + progress.total),
              h('span', { className: 'lf-progress-dot' }, '·'),
              h('span', null, progress.percent + '%')))),
        gates.map((gateDef) => h(ApprovalCard, {
          key: run.id + ':' + gateDef.id, run: run, gateDef: gateDef, onApprove: props.onApprove, onReject: props.onReject,
        })),
        h(FailureSummary, {
          run: run,
          onRetryFailed: rerunCandidates.length ? () => {
            const failed = rerunCandidates.find((def) => run.nodes && run.nodes[def.id] && run.nodes[def.id].status === 'failed') || rerunCandidates[0];
            setRerunNode(failed.id);
          } : null,
        }),
        h(DeliveryRunCard, {
          run: run, permissions: run.deliveryPermissions || run.delivery?.permissions,
          onDeliver: props.onDeliver, onRefreshDelivery: props.onRefreshDelivery, onCreateIssue: props.onCreateIssue,
        }),
        h('div', { className: 'lf-detail-grid' },
          h('div', { className: 'lf-col' },
            h(DagBoard, { run: run, selectedNodeId: props.selectedNodeId, onSelectNode: props.onSelectNode }),
            h(NodePanel, { run: run, def: selectedDef, node: selectedNode, onPreview: setPreviewArtifact }),
            selectedNode && selectedDef && rerunCandidates.some((def) => def.id === selectedDef.id) ? h('div', { className: 'lf-extra-inline' },
              h(Button, { size: 'sm', variant: 'warn', icon: 'refresh', disabled: Boolean(busyOp), onClick: () => setRerunNode(selectedDef.id) }, x.rerunNow)) : null,
            h(NodeLogCard, { runId: run.id, nodeId: selectedDef ? selectedDef.id : '', node: selectedNode })),
          h('div', { className: 'lf-col' },
            h(ArtifactPanel, { run: run, onReadArtifact: props.onReadArtifact, onPreview: setPreviewArtifact }),
            h(EventTimeline, { run: run }))),
        previewArtifact ? h(ArtifactPreviewModal, {
          key: previewArtifact.id, runId: run.id, artifact: previewArtifact, onReadArtifact: props.onReadArtifact,
          onClose: () => setPreviewArtifact(null),
        }) : null,
        rerunNode ? h(RerunModal, { run: run, initialNodeId: rerunNode, onClose: () => setRerunNode(null), onDone: props.onRefresh, onNotify: props.onNotify }) : null);

      function meta(label, value) {
        return h('div', { className: 'lf-meta' }, h('div', { className: 'lf-kv-label' }, label), h('div', { className: 'lf-meta-value' }, value));
      }
    }

    function SavedPlans(props) {
      const t = copy();
      const lang = detectLang();
      const plans = props.plans || [];
      const [busyId, setBusyId] = useState('');
      const [confirmId, setConfirmId] = useState(null);
      const [error, setError] = useState('');
      if (!plans.length) return null;
      async function start(plan) {
        if (busyId) return;
        setBusyId(plan.id);
        setError('');
        try {
          await props.onStart(plan.id);
        } catch (err) {
          setError(err && err.message ? err.message : String(err));
        } finally {
          setBusyId('');
        }
      }
      async function remove(plan) {
        if (busyId) return;
        setBusyId(plan.id);
        setError('');
        try {
          await props.onDelete(plan.id);
          setConfirmId(null);
        } catch (err) {
          setError(err && err.message ? err.message : String(err));
        } finally {
          setBusyId('');
        }
      }
      async function duplicate(plan) {
        if (busyId || typeof props.onDuplicatePlan !== 'function') return;
        setBusyId('copy:' + plan.id);
        setError('');
        try { await props.onDuplicatePlan(plan.id); }
        catch (err) { setError(err && err.message ? err.message : String(err)); }
        finally { setBusyId(''); }
      }
      return h('section', { className: 'lf-card lf-saved', 'aria-labelledby': 'lf-saved-title' },
        h('div', { className: 'lf-saved-head' },
          h('div', { className: 'lf-saved-heading' },
            h('h2', { id: 'lf-saved-title' }, t.desk.savedTitle),
            h('span', { className: 'lf-section-sub' }, fmt(t.desk.savedCount, { n: plans.length })))),
        error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' },
          h(Icon, { name: 'alert', size: 15 }), h('span', { className: 'lf-grow' }, error)) : null,
        h('div', { className: 'lf-saved-list' }, plans.map((plan) => {
          const confirming = confirmId === plan.id;
          const busy = busyId === plan.id;
          const meta = [
            templateLabel(plan.template, t),
            fmt(t.desk.savedNodes, { n: plan.nodeCount || 0 }),
            fmt(t.desk.savedSavedAt, { time: shortDate(plan.createdAt, lang) }),
          ];
          return h('div', { className: 'lf-saved-item', key: plan.id },
            h('div', { className: 'lf-saved-main' },
              h('div', { className: 'lf-saved-name' }, plan.title || plan.goal || plan.id),
              h('div', { className: 'lf-saved-meta' },
                meta.join(' · '),
                plan.workspace ? h('span', { className: 'lf-saved-path', title: plan.workspace }, ' · ' + clampText(plan.workspace, 52)) : null)),
            confirming
              ? h('div', { className: 'lf-saved-actions' },
                h('span', { className: 'lf-saved-confirm' }, t.desk.savedConfirm),
                h(Button, { size: 'sm', variant: 'danger-solid', busy: busy, disabled: Boolean(busyId), onClick: () => remove(plan) }, t.desk.savedConfirmOk),
                h(Button, { size: 'sm', variant: 'ghost', disabled: Boolean(busyId), onClick: () => setConfirmId(null) }, t.common.cancel))
              : h('div', { className: 'lf-saved-actions' },
                h(Button, { size: 'sm', variant: 'primary', icon: 'play', busy: busy, disabled: Boolean(busyId), onClick: () => start(plan) }, t.desk.savedStart),
                typeof props.onDuplicatePlan === 'function' ? h(Button, { size: 'sm', icon: 'copy', busy: busyId === 'copy:' + plan.id, disabled: Boolean(busyId), title: extraCopy().draftCopiedHint, onClick: () => duplicate(plan) }, extraCopy().copyDraft) : null,
                h(Button, { size: 'sm', variant: 'ghost', icon: 'trash', disabled: Boolean(busyId), onClick: () => { setError(''); setConfirmId(plan.id); } }, t.desk.savedDelete)));
        })));
    }

    function OrchestrationPage(props) {
      const t = copy();
      const lang = detectLang();
      const data = props.data;
      const selectedRun = props.selectedRun;
      const [selectedNodeId, setSelectedNodeId] = useState(null);
      const lastRunIdRef = useRef(null);
      const runs = useMemo(() => {
        return (data.runs || []).slice().sort((a, b) => {
          const ta = new Date(a.updatedAt || a.createdAt || 0).getTime();
          const tb = new Date(b.updatedAt || b.createdAt || 0).getTime();
          return tb - ta;
        });
      }, [data.runs]);
      const pendingByRun = useMemo(() => {
        const map = new Map();
        (data.pendingGates || []).forEach((gate) => {
          if (!gate || !gate.runId) return;
          map.set(gate.runId, (map.get(gate.runId) || 0) + 1);
        });
        return map;
      }, [data.pendingGates]);
      const savedPlans = useMemo(() => {
        const launched = new Set((data.runs || []).map((run) => run.planId).filter(Boolean));
        return (data.plans || []).filter((plan) => plan && plan.id && !launched.has(plan.id))
          .slice().sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      }, [data.plans, data.runs]);
      useEffect(() => {
        if (!selectedRun) {
          lastRunIdRef.current = null;
          setSelectedNodeId(null);
          return;
        }
        const defs = (selectedRun.workflow && selectedRun.workflow.nodes) || [];
        const runChanged = lastRunIdRef.current !== selectedRun.id;
        lastRunIdRef.current = selectedRun.id;
        if (!runChanged && selectedNodeId && defs.some((def) => def.id === selectedNodeId)) return;
        const pending = pendingGateNodes(selectedRun);
        setSelectedNodeId(pending.length ? pending[0].id : (defs[0] ? defs[0].id : null));
      }, [selectedRun]);

      const saved = savedPlans.length ? h(SavedPlans, {
        plans: savedPlans, onStart: props.onStartExisting, onDelete: props.onDeletePlan,
        onDuplicatePlan: props.onDuplicatePlan,
      }) : null;
      const presets = h(PresetPanel, { data: data, onRefresh: props.onRefresh, onNotify: props.onNotify });
      const metrics = data.metrics && typeof data.metrics === 'object' ? h(MetricsSummary, { metrics: data.metrics }) : null;
      if (!runs.length) {
        return h(React.Fragment, null, metrics, presets, h('div', { className: 'lf-desk-empty' }, saved, h(EmptyDesk, { onCreate: props.onOpenCreate })));
      }

      const queue = h('aside', { className: 'lf-card lf-queue', 'aria-labelledby': 'lf-queue-title' },
        h('div', { className: 'lf-queue-head' },
          h('h2', { id: 'lf-queue-title' }, t.desk.queueTitle),
          h('span', { className: 'lf-section-sub' }, fmt(t.desk.queueCount, { n: runs.length }))),
        h('div', { className: 'lf-queue-list' }, runs.map((summary) => {
          const selected = summary.id === props.selectedRunId;
          const progress = summaryProgress(summary);
          const pendingCount = pendingByRun.get(summary.id) || (summary.pendingGates && summary.pendingGates.length) || 0;
          const tone = statusTone(summary.status);
          const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
          return h('button', {
            key: summary.id, type: 'button', className: 'lf-queue-item' + (selected ? ' is-selected' : ''), onClick: () => props.onSelectRun(summary.id),
            'aria-pressed': selected, 'aria-current': selected ? 'true' : undefined,
          },
            h('span', { className: 'lf-run-dot lf-dot-' + tone, 'aria-hidden': 'true' }),
            h('span', { className: 'lf-queue-main' },
              h('span', { className: 'lf-queue-title' }, summary.title || summary.goal || summary.id),
              h('span', { className: 'lf-queue-meta' },
                h('span', { className: 'lf-fg-' + tone }, statusLabel(summary.status, t)),
                h('span', { className: 'lf-sep', 'aria-hidden': 'true' }, '·'),
                h('span', { className: 'lf-mono' }, progress.done + '/' + progress.total),
                h('span', { className: 'lf-sep', 'aria-hidden': 'true' }, '·'),
                h('time', { dateTime: summary.updatedAt || undefined, title: localDate(summary.updatedAt, lang, true) }, shortDate(summary.updatedAt, lang))),
              h('span', { className: 'lf-queue-progress', 'aria-hidden': 'true' }, h('span', { className: 'lf-queue-progress-bar', style: { width: Math.max(0, Math.min(100, percent)) + '%' } })),
              pendingCount ? h('span', { className: 'lf-queue-pending' }, h(Icon, { name: 'lock', size: 11 }), h('span', null, t.desk.pending + (pendingCount > 1 ? ' ×' + pendingCount : ''))) : null));
        })),
        h('div', { className: 'lf-queue-foot' }, h(Icon, { name: 'refresh', size: 12 }), h('span', null, t.desk.queueHint)));

      let detail;
      if (selectedRun) {
        detail = h(RunDetail, {
          key: selectedRun.id,
          run: selectedRun, selectedNodeId: selectedNodeId, onSelectNode: setSelectedNodeId,
          onControl: props.onControl, onDeleteRun: props.onDeleteRun, onApprove: props.onApprove, onReject: props.onReject,
          onReadArtifact: props.onReadArtifact, onDiagnostics: props.onDiagnostics,
          onRefresh: props.onRefresh, onNotify: props.onNotify,
        });
      } else if (props.selectedRunId && props.detailLoading) {
        detail = h('div', { className: 'lf-detail' },
          h('div', { className: 'lf-card lf-card-pad lf-detail-loading', role: 'status' },
            h(Spinner, { size: 22 }), h('span', null, t.desk.loadingDetail),
            h('div', { className: 'lf-skeleton lf-skeleton-line' }), h('div', { className: 'lf-skeleton lf-skeleton-line lf-skeleton-short' })));
      } else if (props.selectedRunId) {
        detail = h('div', { className: 'lf-detail' },
          h('div', { className: 'lf-card lf-state lf-state-compact', role: 'alert' },
            h('div', { className: 'lf-state-icon lf-state-icon-error' }, h(Icon, { name: 'alert', size: 24 })),
            h('h3', null, t.errors.detailUnavailable), h('p', null, t.errors.detailUnavailableHint),
            h(Button, { icon: 'refresh', onClick: props.onRefresh }, t.common.retry)));
      } else {
        detail = h('div', { className: 'lf-detail' },
          h('div', { className: 'lf-card lf-state lf-state-compact' },
            h('div', { className: 'lf-state-icon' }, h(Icon, { name: 'list', size: 24 })),
            h('p', null, t.desk.selectHint)));
      }
      return h(React.Fragment, null, metrics, presets, saved, h('div', { className: 'lf-desk' }, queue, detail));
    }

    function RunsTable(props) {
      const t = copy();
      const x = extraCopy();
      const lang = detectLang();
      const data = props.data;
      const [confirmId, setConfirmId] = useState(null);
      const [busyId, setBusyId] = useState('');
      const [error, setError] = useState('');
      const [search, setSearch] = useState('');
      const [filters, setFilters] = useState({ limit: 20, status: '', q: '', archived: false });
      const [cursorStack, setCursorStack] = useState(['']);
      const [history, setHistory] = useState(null);
      const [historyError, setHistoryError] = useState('');
      const [historyNonce, setHistoryNonce] = useState(0);
      const [archiveId, setArchiveId] = useState('');
      const [cleanup, setCleanup] = useState(null);
      const [cleanupBusy, setCleanupBusy] = useState('');
      const cursor = cursorStack[cursorStack.length - 1] || '';
      const baseRuns = useMemo(() => (data.runs || []).slice().sort((a, b) => {
        return new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime();
      }), [data.runs]);
      const runs = useMemo(() => {
        if (history) return history.items;
        // A host without queryRuns keeps the original state projection, with
        // local filtering as the honest fallback.
        const q = String(filters.q || '').trim().toLowerCase();
        return baseRuns.filter((run) => {
          if (filters.status && run.status !== filters.status) return false;
          if (filters.archived !== Boolean(run.archivedAt)) return false;
          if (q && !String([run.id, run.title, run.goal].filter(Boolean).join(' ')).toLowerCase().includes(q)) return false;
          return true;
        });
      }, [history, baseRuns, filters]);
      useEffect(function () {
        let alive = true;
        async function load() {
          try {
            const result = await rpc('queryRuns', historyQueryParams(Object.assign({}, filters, { cursor: cursor })));
            if (!alive) return;
            setHistory(result && Array.isArray(result.items) ? result : null);
            setHistoryError('');
          } catch (err) {
            if (!alive) return;
            setHistory(null);
            setHistoryError(extraRpcUnavailable(err) ? '' : errorMessage(err));
          }
        }
        void load();
        return function () { alive = false; };
      }, [filters, cursor, historyNonce]);
      async function archive(run) {
        if (archiveId) return;
        setArchiveId(run.id); setError('');
        try {
          await rpc(run.archivedAt ? 'restoreRun' : 'archiveRun', { runId: run.id });
          setHistoryNonce((value) => value + 1);
        } catch (err) { setError(errorMessage(err)); }
        finally { setArchiveId(''); }
      }
      async function previewCleanup() {
        if (cleanupBusy) return;
        setCleanupBusy('preview'); setError('');
        try {
          const result = await rpc('previewCleanup', { keepPinned: true });
          setCleanup(result || null);
        } catch (err) { setError(extraRpcUnavailable(err) ? x.cleanupUnavailable : errorMessage(err)); }
        finally { setCleanupBusy(''); }
      }
      async function confirmCleanup() {
        if (!cleanup || cleanupBusy) return;
        setCleanupBusy('confirm'); setError('');
        try {
          await rpc('cleanupRuns', { candidateIds: cleanup.candidateIds, confirmToken: cleanup.confirmToken });
          setCleanup(null);
          setHistoryNonce((value) => value + 1);
          if (props.onDeleted) await props.onDeleted();
        } catch (err) { setError(errorMessage(err)); }
        finally { setCleanupBusy(''); }
      }
      function applyFilters(event) {
        if (event) event.preventDefault();
        setCursorStack(['']);
        setFilters({ limit: filters.limit, status: filters.status, q: search.trim(), archived: filters.archived });
      }
      function changePage(nextCursor) {
        if (!nextCursor) return;
        setCursorStack((stack) => stack.concat([nextCursor]));
      }
      function previousPage() {
        setCursorStack((stack) => stack.length > 1 ? stack.slice(0, -1) : stack);
      }
      const pendingByRun = useMemo(() => {
        const map = new Map();
        (data.pendingGates || []).forEach((gate) => {
          if (gate && gate.runId) map.set(gate.runId, (map.get(gate.runId) || 0) + 1);
        });
        return map;
      }, [data.pendingGates]);
      async function remove(run) {
        if (busyId) return;
        setBusyId(run.id);
        setError('');
        try {
          await props.onDeleteRun(run.id);
          setConfirmId(null);
        } catch (err) {
          setError(err && err.message ? err.message : String(err));
        } finally {
          setBusyId('');
        }
      }
      function durationOf(run) {
        const start = run.startedAt ? new Date(run.startedAt).getTime() : NaN;
        if (!Number.isFinite(start)) return '—';
        const terminal = Boolean(TERMINAL_STATUSES[run.status]);
        const end = terminal ? new Date(run.endedAt || run.updatedAt || start).getTime() : new Date(data.serverTime || Date.now()).getTime();
        if (!Number.isFinite(end) || end < start) return '—';
        return formatDuration(end - start);
      }
      if (!runs.length) {
        return h('section', { className: 'lf-card lf-state', 'aria-labelledby': 'lf-runs-empty-title' },
          h('div', { className: 'lf-state-icon' }, h(Icon, { name: 'history', size: 27 })),
          h('h2', { id: 'lf-runs-empty-title' }, t.runs.emptyTitle),
          h('p', null, t.runs.emptyDesc),
          h(Button, { variant: 'primary', icon: 'plus', onClick: props.onCreate }, t.runs.create));
      }
      const pendingCount = (run) => pendingByRun.get(run.id) || (run.pendingGates && run.pendingGates.length) || 0;
      const totalCount = history && Number.isFinite(history.total) ? history.total : runs.length;
      return h('section', { className: 'lf-card lf-runs', 'aria-labelledby': 'lf-runs-title' },
        h('div', { className: 'lf-section-head' },
          h('div', null,
            h('h2', { id: 'lf-runs-title' }, t.runs.title),
            h('div', { className: 'lf-section-sub' }, fmt(t.runs.subtitle, { n: totalCount })))),
        h('form', { className: 'lf-history-filters', role: 'search', onSubmit: applyFilters },
          h('input', { className: 'lf-input', type: 'search', value: search, maxLength: 200, 'aria-label': x.historySearch, placeholder: x.historySearch, onChange: (event) => setSearch(event.target.value) }),
          h('select', { className: 'lf-select', value: filters.status, 'aria-label': x.historyStatus, onChange: (event) => { setCursorStack(['']); setFilters(Object.assign({}, filters, { status: event.target.value })); } },
            h('option', { value: '' }, x.historyAllStatuses), ['running', 'paused', 'succeeded', 'failed', 'cancelled'].map((status) => h('option', { key: status, value: status }, status))),
          h('label', { className: 'lf-check' }, h('input', { type: 'checkbox', checked: filters.archived, onChange: (event) => { setCursorStack(['']); setFilters(Object.assign({}, filters, { archived: event.target.checked })); } }), h('span', null, x.historyArchived)),
          h(Button, { size: 'sm', type: 'submit', icon: 'search', onClick: applyFilters }, x.historyApply),
          h(Button, { size: 'sm', variant: 'ghost', icon: 'trash', busy: cleanupBusy === 'preview', disabled: Boolean(cleanupBusy), onClick: previewCleanup }, x.cleanup)),
        historyError ? h('div', { className: 'lf-banner lf-banner-warn', role: 'note' }, historyError) : null,
        cleanup ? h('div', { className: 'lf-banner lf-banner-warn', role: 'region', 'aria-label': x.cleanupTitle },
          h(Icon, { name: 'alert', size: 16 }),
          h('span', { className: 'lf-grow' }, fmt(x.cleanupPreview, { n: listOf(cleanup.candidates).length, bytes: readableValue(cleanup.totalBytes || 0) })),
          h(Button, { size: 'sm', disabled: Boolean(cleanupBusy), onClick: () => setCleanup(null) }, t.common.cancel),
          h(Button, { size: 'sm', variant: 'danger-solid', icon: 'trash', busy: cleanupBusy === 'confirm', disabled: Boolean(cleanupBusy) || !listOf(cleanup.candidates).length || !cleanup.confirmToken, onClick: confirmCleanup }, x.cleanupConfirm)) : null,
        error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert', style: { marginBottom: '10px' } },
          h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, error),
          h('button', { type: 'button', className: 'lf-link-btn', onClick: () => setError('') }, t.common.close)) : null,
        h('div', { className: 'lf-table-wrap' },
          h('table', { className: 'lf-table' },
            h('caption', { className: 'lf-sr-only' }, t.runs.title),
            h('thead', null, h('tr', null,
              h('th', { scope: 'col' }, t.runs.colTitle),
              h('th', { scope: 'col' }, t.runs.colStatus),
              h('th', { scope: 'col' }, t.runs.colProgress),
              h('th', { scope: 'col' }, t.runs.colProvider),
              h('th', { scope: 'col' }, t.runs.colUpdated),
              h('th', { scope: 'col' }, t.runs.colDuration),
              h('th', { scope: 'col' }, t.runs.colArtifacts),
              h('th', { scope: 'col' }, t.runs.colActions))),
            h('tbody', null, runs.map((run) => {
              const progress = summaryProgress(run);
              const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
              const providers = Array.isArray(run.providers) ? run.providers : [];
              const terminal = Boolean(TERMINAL_STATUSES[run.status]);
              const needsReview = pendingCount(run) > 0;
              const confirming = confirmId === run.id;
              const artifactCount = Number.isFinite(Number(run.artifactCount)) ? Number(run.artifactCount) : null;
              const title = run.title || run.goal || run.id;
              const row = h('tr', { key: run.id, className: confirming ? 'lf-row-confirming' : '' },
                h('td', { className: 'lf-col-title' },
                  h('button', { type: 'button', className: 'lf-run-link', onClick: () => props.onOpen(run.id), 'aria-label': fmt(t.runs.openAria, { title: title }) }, title),
                  needsReview ? h('div', { className: 'lf-row-pending' }, h(Icon, { name: 'lock', size: 11 }), h('span', null, t.runs.pending)) : null),
                h('td', null, h(StatusPill, { status: run.status, small: true })),
                h('td', null,
                  h('div', { className: 'lf-table-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': progress.total || 0, 'aria-valuenow': progress.done, 'aria-label': fmt(t.runs.progressAria, { done: progress.done, total: progress.total }) },
                    h('span', { className: 'lf-table-progress-text' }, progress.done + ' / ' + progress.total),
                    h('span', { className: 'lf-progress lf-progress-mini' }, h('span', { className: 'lf-progress-bar', style: { width: Math.max(0, Math.min(100, percent)) + '%' } })))),
                h('td', null, providers.length
                  ? h('div', { className: 'lf-provider-chips' }, providers.map((id) => h('span', { className: 'lf-provider-chip', key: id }, providerLabel(id, t))))
                  : '—'),
                h('td', { className: 'lf-nowrap' }, h('time', { dateTime: run.updatedAt || undefined, title: localDate(run.updatedAt, lang, true) }, shortDate(run.updatedAt, lang))),
                h('td', { className: 'lf-nowrap' }, durationOf(run)),
                h('td', null, artifactCount === null ? '—' : String(artifactCount)),
                h('td', null, h('div', { className: 'lf-row-actions' },
                  h(Button, { size: 'sm', icon: 'arrowRight', onClick: () => props.onOpen(run.id), 'aria-label': fmt(t.runs.openAria, { title: title }) }, t.common.open),
                  typeof props.onDuplicateRun === 'function' ? h(Button, { size: 'sm', icon: 'copy', disabled: Boolean(busyId), title: x.draftCopiedHint, onClick: () => props.onDuplicateRun(run.id) }, x.copyDraft) : null,
                  history && (terminal || run.archivedAt) ? h(Button, { size: 'sm', variant: 'ghost', icon: 'archive', busy: archiveId === run.id, disabled: Boolean(archiveId), onClick: () => archive(run) }, run.archivedAt ? x.restore : x.archive) : null,
                  terminal && !confirming ? h(Button, { size: 'sm', variant: 'ghost', className: 'lf-btn-quiet-danger', icon: 'trash', disabled: Boolean(busyId), onClick: () => { setConfirmId(run.id); setError(''); }, 'aria-label': fmt(t.runs.deleteAria, { title: title }) }, t.common.delete) : null)));
              if (!confirming) return row;
              const confirmRow = h('tr', { key: run.id + '-confirm', className: 'lf-confirm-row' },
                h('td', { colSpan: 8 },
                  h('div', { className: 'lf-confirm', role: 'alertdialog', 'aria-label': t.runs.confirmTitle },
                    h('div', { className: 'lf-confirm-icon' }, h(Icon, { name: 'trash', size: 18 })),
                    h('div', { className: 'lf-confirm-text' },
                      h('strong', null, t.runs.confirmTitle),
                      h('p', null, fmt(t.runs.confirmDesc, { title: title, n: artifactCount === null ? 0 : artifactCount }))),
                    h('div', { className: 'lf-confirm-actions' },
                      h(Button, { size: 'sm', disabled: busyId === run.id, onClick: () => setConfirmId(null) }, t.common.cancel),
                      h(Button, { size: 'sm', variant: 'danger-solid', icon: 'trash', busy: busyId === run.id, disabled: Boolean(busyId), onClick: () => remove(run) }, t.runs.confirmOk)))));
              return [row, confirmRow];
            })))),
          history ? h('nav', { className: 'lf-history-pager', 'aria-label': x.historyPager },
            h(Button, { size: 'sm', icon: 'arrowLeft', disabled: cursorStack.length <= 1 || Boolean(archiveId), onClick: previousPage }, x.historyPrevious),
            h(Button, { size: 'sm', icon: 'arrowRight', disabled: !history.hasMore || Boolean(archiveId), onClick: () => changePage(history.nextCursor) }, x.historyNext)) : null,
          !runs.length ? h('p', { className: 'lf-state' }, x.historyEmpty) : null);
    }

    function CreateRunDialog(props) {
      const t = copy();
      const x = extraCopy();
      const lang = detectLang();
      const seed = props.initialDraft || {};
      const settings = props.settings || {};
      const [text, setText] = useState(seed.conversation || '');
      const [title, setTitle] = useState(seed.title || '');
      const [workspace, setWorkspace] = useState(seed.workspace || props.data.suggestedWorkspace || settings.defaultWorkspace || '');
      const [template, setTemplate] = useState(seed.template || 'standard');
      const [paramValues, setParamValues] = useState(function () {
        const selected = listOf(props.data.templates).find((item) => item.id === (seed.template || 'standard'));
        return initialTemplateValues(selected);
      });
      const [paramErrors, setParamErrors] = useState({});
      const [preflight, setPreflight] = useState(null);
      const [preflightBusy, setPreflightBusy] = useState(false);
      const [preflightError, setPreflightError] = useState('');
      const [provider, setProvider] = useState(settings.defaultProvider || 'auto');
      const [model, setModel] = useState(seed.model || '');
      const [effort, setEffort] = useState(seed.effort || '');
      const [includeApproval, setIncludeApproval] = useState(true);
      const [startNow, setStartNow] = useState(settings.autoStartPlans !== false);
      const [fieldErrors, setFieldErrors] = useState({});
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const [createdPlanId, setCreatedPlanId] = useState(null);
      const textareaRef = useRef(null);
      const workspaceRef = useRef(null);
      const titleRef = useRef(null);
      const healthById = useMemo(() => {
        const map = new Map();
        (props.data.providers || []).forEach((item) => map.set(item.id, item));
        return map;
      }, [props.data.providers]);
      const realAvailable = (props.data.providers || []).some((item) => item.id !== 'mock' && item.available);
      const locked = busy || Boolean(createdPlanId);
      const trimmedText = text.trim();
      const goal = seed.goal && trimmedText === String(seed.conversation || '').trim() ? seed.goal : firstGoalLine(trimmedText, 240);
      const templateList = Array.isArray(props.data.templates) && props.data.templates.length
        ? props.data.templates
        : [{ id: 'standard', builtin: true, name: { zh: t.create.templateStandard, en: t.create.templateStandard }, description: { zh: t.create.templateStandardDesc, en: t.create.templateStandardDesc } }, { id: 'quick', builtin: true, name: { zh: t.create.templateQuick, en: t.create.templateQuick }, description: { zh: t.create.templateQuickDesc, en: t.create.templateQuickDesc } }];
      const selectedTemplate = templateList.find((item) => item.id === template) || null;
      const selectedHealth = healthById.get(provider);
      let providerWarning = '';
      if (provider === 'auto' && !realAvailable) providerWarning = t.create.providerNoReal;
      else if (provider && provider !== 'auto' && provider !== 'mock') {
        if (selectedHealth && selectedHealth.enabled === false) providerWarning = t.create.providerCurrentDisabled;
        else if (selectedHealth && !selectedHealth.available) providerWarning = fmt(t.create.providerCurrentUnavailable, { reason: selectedHealth.reason || t.settings.unavailable });
        else if (!selectedHealth) providerWarning = fmt(t.create.providerCurrentUnavailable, { reason: t.settings.providerUnknown });
      }
      function clearFieldError(key) {
        if (!fieldErrors[key]) return;
        setFieldErrors((previous) => Object.assign({}, previous, { [key]: undefined }));
      }
      function changeProvider(value) {
        setProvider(value);
      }
      function changeTemplate(value) {
        setTemplate(value);
        const selected = listOf(props.data.templates).find((item) => item.id === value);
        // A template owns its variable namespace: switching always resets to
        // the new defaults, so values from another template cannot leak in.
        setParamValues(initialTemplateValues(selected));
        setParamErrors({});
        setPreflight(null); setPreflightError('');
      }
      function currentPayload() {
        const checked = validateTemplateVariables(selectedTemplate, paramValues, x);
        return {
          payload: {
            goal: goal, conversation: trimmedText, title: title.trim() || undefined, workspace: workspace.trim(), template: template,
            provider: provider, includeApproval: includeApproval,
            ...(model.trim() ? { model: model.trim().slice(0, 160) } : {}),
            ...(effort.trim() ? { effort: effort.trim().slice(0, 40) } : {}),
            source: Object.assign({ kind: 'conversation' }, seed.sessionId ? { sessionId: seed.sessionId } : {}),
            ...(Object.keys(checked.variables).length ? { variables: checked.variables } : {}),
          },
          checked: checked,
        };
      }
      function applyRecent() {
        let recent = props.data.recentLaunch && typeof props.data.recentLaunch === 'object' ? props.data.recentLaunch : null;
        try {
          const stored = window.localStorage && window.localStorage.getItem('loopautogo.launchRecent.v1');
          if (!recent && stored) recent = JSON.parse(stored);
        } catch (_) { /* storage is optional */ }
        if (!recent) return;
        const templateIds = listOf(props.data.templates).map((item) => item.id);
        if (recent.template && templateIds.includes(recent.template)) changeTemplate(recent.template);
        if (recent.provider && (recent.provider === 'auto' || recent.provider === 'mock' || PROVIDER_IDS.includes(recent.provider))) setProvider(recent.provider);
        if (typeof recent.model === 'string') setModel(recent.model.slice(0, 160));
        if (typeof recent.effort === 'string') setEffort(recent.effort.slice(0, 40));
        if (typeof recent.title === 'string') setTitle(recent.title.slice(0, 120));
        if (typeof recent.workspace === 'string' && recent.workspace) setWorkspace(recent.workspace);
        if (typeof recent.includeApproval === 'boolean') setIncludeApproval(recent.includeApproval); // may remove, never force-add
        if (recent.variables && typeof recent.variables === 'object') {
          const selected = listOf(props.data.templates).find((item) => item.id === (recent.template || template));
          const defs = templateParamDefs(selected);
          const next = initialTemplateValues(selected);
          defs.forEach((def) => { if (recent.variables[def.key] !== undefined) next[def.key] = String(recent.variables[def.key]); });
          setParamValues(next);
        }
        notifyExtraLocal(x.recentApplied);
      }
      function notifyExtraLocal(text) { setError(text); }
      function fillSample() {
        setText(t.create.demoPrefix + t.create.sample);
        clearFieldError('text');
        if (textareaRef.current) textareaRef.current.focus();
      }
      async function submit(event) {
        event.preventDefault();
        if (busy) return;
        setError('');
        if (createdPlanId) {
          setBusy(true);
          try {
            await props.onStartExisting(createdPlanId);
            props.onClose();
          } catch (err) {
            setError(fmt(t.create.startFailed, { message: err && err.message ? err.message : String(err) }));
          } finally {
            setBusy(false);
          }
          return;
        }
        const errors = {};
        if (!trimmedText) errors.text = t.create.requiredConversation;
        const ws = workspace.trim();
        if (!ws) errors.workspace = t.create.requiredWorkspace;
        else if (!looksAbsolute(ws)) errors.workspace = t.create.workspaceAbsolute;
        const checked = validateTemplateVariables(selectedTemplate, paramValues, x);
        setParamErrors(checked.errors);
        if (!checked.ok) errors.params = true;
        setFieldErrors(errors);
        if (Object.keys(errors).length) {
          if (errors.text && textareaRef.current) textareaRef.current.focus();
          else if (errors.workspace && workspaceRef.current) workspaceRef.current.focus();
          return;
        }
        setBusy(true);
        try {
          const payload = currentPayload().payload;
          await props.onCreate(payload, startNow);
          try {
            if (window.localStorage) window.localStorage.setItem('loopautogo.launchRecent.v1', JSON.stringify({
              template: template, provider: provider, title: title.trim(), workspace: ws, includeApproval: includeApproval,
              model: model.trim(), effort: effort.trim(),
              variables: checked.variables,
            }));
          } catch (_) { /* optional convenience only */ }
          props.onClose();
        } catch (err) {
          const message = err && err.message ? err.message : String(err);
          if (err && err.planId) {
            setCreatedPlanId(err.planId);
            setError(fmt(t.create.planSavedStartFailed, { message: message }));
          } else {
            setError(message);
          }
          const details = err && err.details;
          const serverFields = details && (details.fieldErrors || details.fields);
          if (serverFields && typeof serverFields === 'object') {
            const nextErrors = {};
            templateParamDefs(selectedTemplate).forEach((def) => {
              const value = serverFields[def.key] || serverFields['variables.' + def.key];
              if (typeof value === 'string') nextErrors[def.key] = value;
            });
            if (Object.keys(nextErrors).length) setParamErrors(nextErrors);
          }
          if (err && (err.code === 'UNKNOWN_ACTION' || err.code === 'NOT_FOUND')) setPreflight(null);
        } finally {
          setBusy(false);
        }
      }
      function modifyPlan() {
        if (busy) return;
        setCreatedPlanId(null);
        setError('');
      }
      async function runPreflight() {
        if (preflightBusy || busy) return;
        setPreflightError(''); setPreflightBusy(true);
        try {
          const current = currentPayload();
          setParamErrors(current.checked.errors);
          if (!current.checked.ok || !trimmedText || !looksAbsolute(workspace.trim())) {
            setPreflightError(t.create.requiredConversation); setPreflight(null); return;
          }
          if (!createdPlanId) { setPreflightError(x.preflightNeedsDraft); setPreflight(null); return; }
          const result = await rpc('preflightPlan', { planId: createdPlanId });
          setPreflight(result || { ok: true });
        } catch (err) {
          setPreflight(null);
          setPreflightError(extraRpcUnavailable(err) ? x.preflightUnavailable : errorMessage(err));
        } finally { setPreflightBusy(false); }
      }
      function preflightIssues() {
        const value = preflight && (preflight.issues || preflight.items || preflight.checks || preflight.blockers);
        return listOf(value).filter((item) => item && (item.status === 'fail' || item.status === 'warn')).map((item) => Object.assign({}, item, {
          reason: item.reason || item.message || item.code,
          impact: item.impact || (item.status === 'fail' ? x.preflightBlocked : item.code),
          advice: item.advice || x.preflightAdvice,
          rerunScope: item.rerunScope || x.preflightScope,
        }));
      }
      const textInvalid = Boolean(fieldErrors.text);
      const workspaceInvalid = Boolean(fieldErrors.workspace);
      const providerOptions = [
        h('option', { value: 'auto', key: 'auto' }, t.create.providerAuto),
        h('option', { value: 'mock', key: 'mock' }, t.create.providerMock),
      ].concat(PROVIDER_IDS.map((id) => {
        const health = healthById.get(id);
        let status = t.settings.providerUnknown;
        if (health) status = health.enabled === false ? t.settings.disabled : (health.available ? t.settings.available : (health.installed ? t.settings.unavailable : t.settings.notInstalled));
        const label = (health && health.label) || t.providerNames[id] || id;
        return h('option', { value: id, key: id }, label + ' — ' + status);
      }));
      return h(Modal, {
        open: true, titleId: 'lf-create-title', onClose: props.onClose, busy: busy,
        initialFocusSelector: '#lf-create-conversation',
      },
      h('div', { className: 'lf-modal-head' },
        h('div', { className: 'lf-modal-heading' },
          h('div', { className: 'lf-eyebrow' }, h(Icon, { name: 'message', size: 13 }), t.tabs.desk),
          h('h2', { id: 'lf-create-title' }, t.create.title),
          h('p', { className: 'lf-modal-sub' }, t.create.subtitle)),
        h('button', { type: 'button', className: 'lf-btn lf-btn-ghost lf-btn-sm lf-icon-only lf-modal-close', onClick: props.onClose, disabled: busy, 'aria-label': t.create.closeAria },
          h(Icon, { name: 'x', size: 17 }))),
      h('form', { className: 'lf-create-form', onSubmit: submit, noValidate: true, 'aria-busy': busy || undefined },
        h('div', { className: 'lf-modal-body' },
          h('div', { className: 'lf-field' },
            h('div', { className: 'lf-label-row' },
              h('label', { className: 'lf-label', htmlFor: 'lf-create-conversation' }, t.create.conversation),
              h('button', { type: 'button', className: 'lf-link-btn', onClick: fillSample, disabled: locked }, t.create.fillSample)),
            h('textarea', {
              id: 'lf-create-conversation', ref: textareaRef, className: 'lf-textarea lf-conversation-input', value: text,
              onChange: (event) => { setText(event.target.value); clearFieldError('text'); }, placeholder: t.create.conversationPlaceholder,
              rows: 6, maxLength: 30000, disabled: locked, 'aria-invalid': textInvalid ? 'true' : undefined,
              'aria-describedby': 'lf-create-conversation-hint' + (textInvalid ? ' lf-create-conversation-error' : ''),
            }),
            h('div', { className: 'lf-hint-row' },
              h('span', { className: 'lf-hint', id: 'lf-create-conversation-hint' }, t.create.conversationHint),
              h('span', { className: 'lf-char-count' }, text.length.toLocaleString() + ' / 30,000')),
            textInvalid ? h('p', { className: 'lf-field-error', id: 'lf-create-conversation-error', role: 'alert' }, fieldErrors.text) : null,
            goal ? h('div', { className: 'lf-goal-preview' }, h(Icon, { name: 'play', size: 12 }), h('span', null, fmt(t.create.goalPreview, { goal: goal }))) : null),
          h('div', { className: 'lf-form-grid' },
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-create-title-input' }, t.create.titleLabel),
              h('input', {
                id: 'lf-create-title-input', ref: titleRef, className: 'lf-input', type: 'text', value: title, maxLength: 120,
                placeholder: t.create.titlePlaceholder, onChange: (event) => setTitle(event.target.value), disabled: locked,
                'aria-describedby': 'lf-create-title-hint',
              }),
              h('span', { className: 'lf-hint', id: 'lf-create-title-hint' }, t.create.titleHint)),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-create-workspace' }, t.create.workspaceLabel),
              h('input', {
                id: 'lf-create-workspace', ref: workspaceRef, className: 'lf-input lf-mono', type: 'text', value: workspace,
                placeholder: t.create.workspacePlaceholder, onChange: (event) => { setWorkspace(event.target.value); clearFieldError('workspace'); },
                disabled: locked, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off', 'aria-invalid': workspaceInvalid ? 'true' : undefined,
                'aria-describedby': 'lf-create-workspace-hint' + (workspaceInvalid ? ' lf-create-workspace-error' : ''),
              }),
              h('span', { className: 'lf-hint', id: 'lf-create-workspace-hint' }, t.create.workspaceHint),
              workspaceInvalid ? h('p', { className: 'lf-field-error', id: 'lf-create-workspace-error', role: 'alert' }, fieldErrors.workspace) : null)),
          h('fieldset', { className: 'lf-field lf-fieldset' },
            h('legend', { className: 'lf-label' }, t.create.template),
            h('select', { id: 'lf-create-template', className: 'lf-select', value: template, disabled: locked, onChange: (event) => changeTemplate(event.target.value) },
              templateList.map((item) => {
                const label = (item.name && (item.name[lang] || item.name.zh || item.name.en)) || item.id;
                return h('option', { key: item.id, value: item.id }, label + (item.builtin ? '' : ' · ' + t.templates.custom) + ' (' + item.nodeCount + ')');
              })),
            selectedTemplate ? h('span', { className: 'lf-hint' }, (selectedTemplate.description && (selectedTemplate.description[lang] || selectedTemplate.description.zh || selectedTemplate.description.en)) || '') : null,
            selectedTemplate && selectedTemplate.builtin === false ? h('span', { className: 'lf-hint' }, 'ID: ' + selectedTemplate.id + ' · ' + selectedTemplate.nodeCount + ' nodes · ' + selectedTemplate.gateCount + ' gates') : null,
            props.data.recentLaunch ? h(Button, { size: 'sm', disabled: locked, icon: 'history', onClick: applyRecent }, x.recentTemplate) : null,
          h(ParamFields, { template: selectedTemplate, values: paramValues, errors: paramErrors, disabled: locked, onChange: (key, value) => {
            setParamValues((previous) => Object.assign({}, previous, { [key]: value }));
            setParamErrors((previous) => Object.assign({}, previous, { [key]: undefined }));
            setPreflight(null); setPreflightError('');
          } }),
          h('div', { className: 'lf-field' },
            h('label', { className: 'lf-label', htmlFor: 'lf-create-provider' }, t.create.provider),
            h('select', { id: 'lf-create-provider', className: 'lf-select', value: provider, onChange: (event) => changeProvider(event.target.value), disabled: locked, 'aria-describedby': 'lf-create-provider-hint' }, providerOptions),
            h('span', { className: 'lf-hint', id: 'lf-create-provider-hint' }, t.create.providerHint),
            selectedHealth && providerCapabilityRows(selectedHealth).length ? h('span', { className: 'lf-hint lf-break' }, x.capabilities + ': ' + providerCapabilityRows(selectedHealth).map((row) => row[0] + '=' + readableValue(row[1])).join(' · ')) : null,
            selectedHealth && !providerCapabilityRows(selectedHealth).length ? h('span', { className: 'lf-hint' }, x.capabilityUnknown) : null,
            selectedHealth && selectedHealth.capabilityWarning ? h('div', { className: 'lf-banner lf-banner-warn', role: 'note' }, h('span', { className: 'lf-grow' }, x.capabilityUnavailable + ' ' + readableValue(selectedHealth.capabilityWarning))) : null,
            providerWarning ? h('div', { className: 'lf-banner lf-banner-warn', role: 'note' }, h(Icon, { name: 'alert', size: 15 }), h('span', { className: 'lf-grow' }, providerWarning)) : null,
            !realAvailable && provider !== 'auto' ? h('div', { className: 'lf-banner lf-banner-info', role: 'note' }, h(Icon, { name: 'info', size: 15 }), h('span', { className: 'lf-grow' }, t.create.providerNoReal)) : null),
          h('div', { className: 'lf-form-grid', 'data-lf-execution': 'true' },
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-create-model' }, x.model),
              h('input', {
                id: 'lf-create-model', className: 'lf-input', type: 'text', value: model, maxLength: 160,
                disabled: locked, autoComplete: 'off', spellCheck: false,
                onChange: (event) => { setModel(event.target.value); setPreflight(null); setPreflightError(''); },
              }),
              h('span', { className: 'lf-hint' }, x.executionHint)),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-create-effort' }, x.effort),
              h('input', {
                id: 'lf-create-effort', className: 'lf-input', type: 'text', value: effort, maxLength: 40,
                disabled: locked, autoComplete: 'off', spellCheck: false,
                onChange: (event) => { setEffort(event.target.value); setPreflight(null); setPreflightError(''); },
              }))),
          h('div', { className: 'lf-check-list' },
            h('label', { className: 'lf-check', htmlFor: 'lf-create-approval' },
              h('input', { id: 'lf-create-approval', type: 'checkbox', checked: includeApproval, disabled: locked, onChange: (event) => setIncludeApproval(event.target.checked) }),
              h('span', null, h('strong', null, t.create.approvalCheck), h('span', { className: 'lf-check-desc' }, t.create.approvalDesc))),
            h('label', { className: 'lf-check', htmlFor: 'lf-create-start' },
              h('input', { id: 'lf-create-start', type: 'checkbox', checked: startNow, disabled: locked, onChange: (event) => setStartNow(event.target.checked) }),
              h('span', null, h('strong', null, t.create.startCheck), h('span', { className: 'lf-check-desc' }, t.create.startDesc)))),
          preflightError ? h('div', { className: 'lf-banner lf-banner-info', role: 'status' }, h('span', { className: 'lf-grow' }, preflightError)) : null,
          preflight ? h('div', { className: 'lf-banner ' + (preflight.ok === false ? 'lf-banner-warn' : 'lf-banner-success'), role: 'status', 'data-lf-preflight': 'true' },
            h('div', { className: 'lf-grow' },
              h('strong', null, preflight.ok === false ? x.preflightBlocked : x.preflightOk),
              preflight.summary ? h('div', null, readableValue(preflight.summary)) : null,
              preflightIssues().map((item, index) => h('div', { className: 'lf-finding-item', key: index },
                h('strong', null, x.reason + ': ' + readableValue(item.reason || item.message || item.title || item)),
                h('span', null, ' · ' + x.impact + ': ' + readableValue(item.impact || item.effect || '—')),
                h('span', { className: 'lf-finding-message' }, ' · ' + x.advice + ': ' + readableValue(item.advice || item.suggestion || item.recommendation || '—')),
                h('span', { className: 'lf-hint' }, ' · ' + x.rerunScope + ': ' + readableValue(item.rerunScope || item.scope || '—')))))) : null,
          error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' },
            h(Icon, { name: 'alert', size: 17 }),
            h('div', { className: 'lf-grow' },
              h('div', null, error),
              createdPlanId ? h('div', { className: 'lf-error-sub' }, t.create.planSavedRetryHint) : null)) : null),
        h('div', { className: 'lf-modal-foot lf-create-foot' },
          busy ? h('span', { className: 'lf-foot-note' }, h(Spinner, { size: 13 }), t.create.busyNote) : h('span', { className: 'lf-foot-note' }),
          h('div', { className: 'lf-create-actions' },
            h(Button, { icon: 'shield', busy: preflightBusy, disabled: busy || preflightBusy || !createdPlanId, onClick: runPreflight }, x.runPreflight),
            h(Button, { disabled: busy, onClick: props.onClose }, t.common.cancel),
            createdPlanId ? h(Button, { variant: 'ghost', disabled: busy, onClick: modifyPlan }, t.create.modifyPlan) : null,
            h(Button, { type: 'submit', variant: 'primary', icon: createdPlanId ? 'play' : 'plus', busy: busy, disabled: Boolean(busy) },
              createdPlanId ? t.create.retryStart : (startNow ? t.create.submitStart : t.create.submitOnly)))))));
    }

    function SettingsPanel(props) {
      const t = copy();
      const draft = props.draft;
      const data = props.data;
      const [saving, setSaving] = useState(false);
      const [saveError, setSaveError] = useState('');
      const [detecting, setDetecting] = useState(false);
      const [detectError, setDetectError] = useState('');
      const [showErrors, setShowErrors] = useState(false);
      if (!draft) {
        return h('div', { className: 'lf-card lf-detail-loading', role: 'status' }, h(Spinner, { size: 20 }), h('span', null, t.common.loading));
      }
      const providerCfg = draft.providers || {};
      const healthById = new Map((data.providers || []).map((item) => [item.id, item]));
      const permissionOptions = (data.settings && data.settings.providerPermissionOptions) || draft.providerPermissionOptions || {};
      function update(next) {
        props.onChange(next);
        if (saveError) setSaveError('');
      }
      function setField(key, value) {
        update(Object.assign({}, draft, { [key]: value }));
      }
      function setProvider(id, key, value) {
        const current = providerCfg[id] || {};
        const providers = Object.assign({}, providerCfg, { [id]: Object.assign({}, current, { [key]: value }) });
        update(Object.assign({}, draft, { providers: providers }));
      }
      function numberInput(key) {
        const value = draft[key];
        return Number.isFinite(value) ? value : '';
      }
      function validate() {
        const errors = {};
        function range(key, label, min, max) {
          const value = draft[key];
          if (!Number.isInteger(value) || value < min || value > max) errors[key] = fmt(t.settings.invalidInt, { label: label, min: min, max: max });
        }
        range('maxParallel', t.settings.maxParallel, 1, 8);
        range('nodeTimeoutSec', t.settings.nodeTimeout, 10, 7200);
        range('maxAttempts', t.settings.maxAttempts, 1, 5);
        range('mockDelayMs', t.settings.mockDelay, 0, 10000);
        if (!['auto', 'shared'].includes(draft.workspaceMode || 'auto')) errors.workspaceMode = t.settings.invalidWorkspaceMode;
        range('idleTimeoutSec', t.settings.idleTimeoutSec, 30, 3600);
        range('autoReworkMax', t.settings.autoReworkMax, 0, 3);
        if (!Number.isInteger(draft.maxTokensPerRun) || (draft.maxTokensPerRun !== 0 && (draft.maxTokensPerRun < 1000 || draft.maxTokensPerRun > 100000000))) {
          errors.maxTokensPerRun = t.settings.invalidTokenLimit;
        }
        const dp = draft.defaultProvider;
        if (dp && dp !== 'auto' && dp !== 'mock' && providerCfg[dp] && providerCfg[dp].enabled === false) {
          errors.defaultProvider = t.settings.disabledDefault;
        }
        if (draft.defaultWorkspace && !looksAbsolute(String(draft.defaultWorkspace).trim())) {
          errors.defaultWorkspace = t.settings.invalidWorkspace;
        }
        return errors;
      }
      const errors = validate();
      const visibleErrors = showErrors ? errors : {};
      async function save() {
        if (saving) return;
        setShowErrors(true);
        setSaveError('');
        if (Object.keys(validate()).length) {
          setSaveError(t.settings.fixErrors);
          return;
        }
        setSaving(true);
        try {
          await props.onSave(draft);
          setShowErrors(false);
        } catch (err) {
          setSaveError(fmt(t.settings.saveFailed, { message: err && err.message ? err.message : String(err) }));
        } finally {
          setSaving(false);
        }
      }
      function discard() {
        if (saving) return;
        props.onChange(clone(data.settings));
        setShowErrors(false);
        setSaveError('');
        setDetectError('');
      }
      async function detect() {
        if (detecting) return;
        setDetecting(true);
        setDetectError('');
        try {
          await props.onDetect();
        } catch (err) {
          setDetectError(fmt(t.settings.detectFailed, { message: err && err.message ? err.message : String(err) }));
        } finally {
          setDetecting(false);
        }
      }
      function errorText(key) {
        return visibleErrors[key] ? h('p', { className: 'lf-field-error', id: 'lf-set-' + key + '-error', role: 'alert' }, visibleErrors[key]) : null;
      }
      function describedBy(key, hintId, errorId) {
        return hintId + (visibleErrors[key] ? ' ' + errorId : '');
      }
      const savebar = h('div', { className: 'lf-savebar' },
        h('div', { className: 'lf-save-status' + (props.dirty ? ' is-dirty' : ''), role: 'status' },
          h(Icon, { name: props.dirty ? 'clock' : 'check', size: 15 }),
          h('span', null, props.dirty ? t.settings.dirty : t.settings.saved)),
        h('div', { className: 'lf-save-actions' },
          h(Button, { icon: 'refresh', disabled: !props.dirty || saving, onClick: discard }, t.common.discard),
          h(Button, { variant: 'primary', icon: 'check', busy: saving, disabled: !props.dirty, onClick: save }, saving ? t.common.saving : t.common.save)));

      return h('div', { className: 'lf-settings' },
        h('div', { className: 'lf-settings-intro' },
          h('h2', null, t.settings.title),
          h('p', null, t.settings.subtitle)),
        h('section', { className: 'lf-card lf-settings-section', 'aria-labelledby': 'lf-set-policy-title' },
          h('div', { className: 'lf-section-head' },
            h('div', null,
              h('h3', { id: 'lf-set-policy-title' }, t.settings.policyTitle),
              h('div', { className: 'lf-section-sub' }, t.settings.policyDesc))),
          h('div', { className: 'lf-settings-grid' },
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-default-provider' }, t.settings.defaultProvider),
              h('select', {
                id: 'lf-set-default-provider', className: 'lf-select', value: draft.defaultProvider || 'auto',
                onChange: (event) => setField('defaultProvider', event.target.value), disabled: saving,
                'aria-invalid': visibleErrors.defaultProvider ? 'true' : undefined,
                'aria-describedby': describedBy('defaultProvider', 'lf-set-default-provider-hint', 'lf-set-defaultProvider-error'),
              },
                h('option', { value: 'auto' }, t.providerNames.auto),
                h('option', { value: 'mock' }, t.providerNames.mock),
                PROVIDER_IDS.map((id) => {
                  const config = providerCfg[id] || {};
                  return h('option', { value: id, key: id }, config.label || t.providerNames[id] || id);
                })),
              h('span', { className: 'lf-hint', id: 'lf-set-default-provider-hint' }, t.settings.defaultProviderHint),
              errorText('defaultProvider')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-max-parallel' }, t.settings.maxParallel),
              h('input', {
                id: 'lf-set-max-parallel', className: 'lf-input', type: 'number', min: 1, max: 8, step: 1, inputMode: 'numeric',
                value: numberInput('maxParallel'), onChange: (event) => setField('maxParallel', event.target.value === '' ? NaN : Number(event.target.value)),
                disabled: saving, 'aria-invalid': visibleErrors.maxParallel ? 'true' : undefined,
                'aria-describedby': describedBy('maxParallel', 'lf-set-max-parallel-hint', 'lf-set-maxParallel-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-max-parallel-hint' }, t.settings.maxParallelHint),
              errorText('maxParallel')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-node-timeout' }, t.settings.nodeTimeout),
              h('input', {
                id: 'lf-set-node-timeout', className: 'lf-input', type: 'number', min: 10, max: 7200, step: 1, inputMode: 'numeric',
                value: numberInput('nodeTimeoutSec'), onChange: (event) => setField('nodeTimeoutSec', event.target.value === '' ? NaN : Number(event.target.value)),
                disabled: saving, 'aria-invalid': visibleErrors.nodeTimeoutSec ? 'true' : undefined,
                'aria-describedby': describedBy('nodeTimeoutSec', 'lf-set-node-timeout-hint', 'lf-set-nodeTimeoutSec-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-node-timeout-hint' }, t.settings.nodeTimeoutHint),
              errorText('nodeTimeoutSec')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-max-attempts' }, t.settings.maxAttempts),
              h('input', {
                id: 'lf-set-max-attempts', className: 'lf-input', type: 'number', min: 1, max: 5, step: 1, inputMode: 'numeric',
                value: numberInput('maxAttempts'), onChange: (event) => setField('maxAttempts', event.target.value === '' ? NaN : Number(event.target.value)),
                disabled: saving, 'aria-invalid': visibleErrors.maxAttempts ? 'true' : undefined,
                'aria-describedby': describedBy('maxAttempts', 'lf-set-max-attempts-hint', 'lf-set-maxAttempts-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-max-attempts-hint' }, t.settings.maxAttemptsHint),
              errorText('maxAttempts')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-workspace-mode' }, t.settings.workspaceMode),
              h('select', {
                id: 'lf-set-workspace-mode', className: 'lf-select', value: draft.workspaceMode || 'auto', disabled: saving,
                onChange: (event) => setField('workspaceMode', event.target.value),
                'aria-invalid': visibleErrors.workspaceMode ? 'true' : undefined,
                'aria-describedby': describedBy('workspaceMode', 'lf-set-workspace-mode-hint', 'lf-set-workspaceMode-error'),
              },
                h('option', { value: 'auto' }, t.settings.workspaceModeAuto),
                h('option', { value: 'shared' }, t.settings.workspaceModeShared)),
              h('span', { className: 'lf-hint', id: 'lf-set-workspace-mode-hint' }, t.settings.workspaceModeHint),
              errorText('workspaceMode')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-idle-timeout' }, t.settings.idleTimeoutSec),
              h('input', {
                id: 'lf-set-idle-timeout', className: 'lf-input', type: 'number', min: 30, max: 3600, step: 1, inputMode: 'numeric',
                value: numberInput('idleTimeoutSec'), onChange: (event) => setField('idleTimeoutSec', event.target.value === '' ? NaN : Number(event.target.value)),
                disabled: saving, 'aria-invalid': visibleErrors.idleTimeoutSec ? 'true' : undefined,
                'aria-describedby': describedBy('idleTimeoutSec', 'lf-set-idle-timeout-hint', 'lf-set-idleTimeoutSec-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-idle-timeout-hint' }, t.settings.idleTimeoutSecHint),
              errorText('idleTimeoutSec')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-auto-rework' }, t.settings.autoReworkMax),
              h('input', {
                id: 'lf-set-auto-rework', className: 'lf-input', type: 'number', min: 0, max: 3, step: 1, inputMode: 'numeric',
                value: numberInput('autoReworkMax'), onChange: (event) => setField('autoReworkMax', event.target.value === '' ? NaN : Number(event.target.value)),
                disabled: saving, 'aria-invalid': visibleErrors.autoReworkMax ? 'true' : undefined,
                'aria-describedby': describedBy('autoReworkMax', 'lf-set-auto-rework-hint', 'lf-set-autoReworkMax-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-auto-rework-hint' }, t.settings.autoReworkMaxHint),
              errorText('autoReworkMax')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-token-limit' }, t.settings.maxTokensPerRun),
              h('input', {
                id: 'lf-set-token-limit', className: 'lf-input', type: 'number', min: 0, max: 100000000, step: 1000, inputMode: 'numeric',
                value: numberInput('maxTokensPerRun'), onChange: (event) => setField('maxTokensPerRun', event.target.value === '' ? NaN : Number(event.target.value)),
                disabled: saving, 'aria-invalid': visibleErrors.maxTokensPerRun ? 'true' : undefined,
                'aria-describedby': describedBy('maxTokensPerRun', 'lf-set-token-limit-hint', 'lf-set-maxTokensPerRun-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-token-limit-hint' }, t.settings.maxTokensPerRunHint),
              errorText('maxTokensPerRun'))),
          h('div', { className: 'lf-switch-list' },
            h(Toggle, {
              id: 'lf-set-auto-start', label: t.settings.autoStart, description: t.settings.autoStartDesc,
              checked: Boolean(draft.autoStartPlans), disabled: saving, onChange: (value) => setField('autoStartPlans', value),
            }),
            h('div', { className: 'lf-switch-group' },
              h(Toggle, {
                id: 'lf-set-allow-scripts', label: t.settings.allowScripts, description: t.settings.allowScriptsDesc,
                checked: Boolean(draft.allowScriptNodes), disabled: saving, onChange: (value) => setField('allowScriptNodes', value),
              }),
              h('div', { className: 'lf-risk-note', role: 'note' }, h(Icon, { name: 'alert', size: 14 }), h('span', null, t.settings.allowScriptsRisk))),
            h(Toggle, {
              id: 'lf-set-auto-resume', label: t.settings.autoResume, description: t.settings.autoResumeDesc,
              checked: Boolean(draft.autoResumeInterrupted), disabled: saving, onChange: (value) => setField('autoResumeInterrupted', value),
            }))),
        h('section', { className: 'lf-card lf-settings-section', 'aria-labelledby': 'lf-set-workspace-title' },
          h('div', { className: 'lf-section-head' },
            h('div', null,
              h('h3', { id: 'lf-set-workspace-title' }, t.settings.workspaceTitle))),
          h('div', { className: 'lf-settings-grid' },
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-workspace' }, t.settings.defaultWorkspace),
              h('input', {
                id: 'lf-set-workspace', className: 'lf-input lf-mono', type: 'text', value: draft.defaultWorkspace || '',
                onChange: (event) => setField('defaultWorkspace', event.target.value), disabled: saving,
                placeholder: t.create.workspacePlaceholder, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
                'aria-invalid': visibleErrors.defaultWorkspace ? 'true' : undefined,
                'aria-describedby': describedBy('defaultWorkspace', 'lf-set-workspace-hint', 'lf-set-defaultWorkspace-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-workspace-hint' }, t.settings.defaultWorkspaceHint),
              errorText('defaultWorkspace')),
            h('div', { className: 'lf-field' },
              h('label', { className: 'lf-label', htmlFor: 'lf-set-mock-delay' }, t.settings.mockDelay),
              h('input', {
                id: 'lf-set-mock-delay', className: 'lf-input', type: 'number', min: 0, max: 10000, step: 10, inputMode: 'numeric',
                value: numberInput('mockDelayMs'), onChange: (event) => setField('mockDelayMs', event.target.value === '' ? NaN : Number(event.target.value)),
                disabled: saving, 'aria-invalid': visibleErrors.mockDelayMs ? 'true' : undefined,
                'aria-describedby': describedBy('mockDelayMs', 'lf-set-mock-delay-hint', 'lf-set-mockDelayMs-error'),
              }),
              h('span', { className: 'lf-hint', id: 'lf-set-mock-delay-hint' }, t.settings.mockDelayHint),
              errorText('mockDelayMs'))),
          h('div', { className: 'lf-note-box' },
            h(Icon, { name: 'folder', size: 16 }),
            h('div', null,
              h('div', { className: 'lf-note-label' }, t.settings.dataDirLabel),
              h('code', { className: 'lf-path' }, t.settings.dataDirValue)))),
        h('section', { className: 'lf-card lf-settings-section', 'aria-labelledby': 'lf-set-providers-title' },
          h('div', { className: 'lf-section-head' },
            h('div', null,
              h('h3', { id: 'lf-set-providers-title' }, t.settings.providersTitle),
              h('div', { className: 'lf-section-sub' }, t.settings.providersDesc)),
            h(Button, { icon: 'refresh', busy: detecting, disabled: saving || detecting, onClick: detect }, detecting ? t.settings.detecting : t.settings.detect)),
          h('div', { className: 'lf-mock-card' },
            h('div', { className: 'lf-mock-icon' }, h(Icon, { name: 'terminal', size: 19 })),
            h('div', { className: 'lf-grow' },
              h('div', { className: 'lf-mock-title' }, h('strong', null, t.settings.mockTitle), h('span', { className: 'lf-tag lf-tag-success' }, t.settings.available)),
              h('div', { className: 'lf-mock-desc' }, t.settings.mockDesc))),
          detectError ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert', style: { marginBottom: '10px' } },
            h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, detectError),
            h(Button, { size: 'sm', icon: 'refresh', busy: detecting, disabled: detecting, onClick: detect }, t.common.retry)) : null,
          h('div', { className: 'lf-hint lf-provider-probe-hint' }, t.settings.probeHint),
          h('div', { className: 'lf-provider-grid' }, PROVIDER_IDS.map((id) => {
            const config = providerCfg[id] || {};
            const health = healthById.get(id) || null;
            const label = (health && health.label) || t.providerNames[id] || id;
            let options = permissionOptions[id] || FALLBACK_PERMISSIONS[id] || [];
            if (config.permission && options.indexOf(config.permission) === -1) options = options.concat([config.permission]);
            const permission = config.permission || options[0] || '';
            const risky = Boolean(RISKY_PERMISSIONS[permission]);
            const installed = health && Boolean(health.installed);
            const available = health && Boolean(health.available);
            const savedEnabled = !health || health.enabled !== false;
            return h('article', { className: 'lf-provider-card', key: id, 'aria-labelledby': 'lf-prov-' + id + '-title' },
              h('div', { className: 'lf-provider-head' },
                h('div', null,
                  h('h4', { id: 'lf-prov-' + id + '-title' }, label),
                  h('code', { className: 'lf-provider-id' }, id)),
                h('div', { className: 'lf-provider-badges' },
                  h('span', { className: 'lf-tag ' + (installed ? 'lf-tag-success' : 'lf-tag-idle') }, health ? (installed ? t.settings.installed : t.settings.notInstalled) : t.settings.providerUnknown),
                  h('span', { className: 'lf-tag ' + (available ? 'lf-tag-success' : (savedEnabled ? 'lf-tag-warn' : 'lf-tag-idle')) }, health ? (available ? t.settings.available : t.settings.unavailable) : t.settings.providerUnknown))),
              h('div', { className: 'lf-provider-meta' },
                health ? h('span', null, h('strong', null, t.settings.version + '：'), ' ' + (health.version || '—')) : null,
                health ? h('span', { className: 'lf-break' }, h('strong', null, t.settings.path + '：'), ' ', h('code', { className: 'lf-code-inline' }, health.path || '—')) : null,
                health && health.reason ? h('span', { className: 'lf-provider-reason' }, h('strong', null, t.settings.reason + '：'), ' ' + health.reason) : null),
              h(Toggle, {
                id: 'lf-prov-' + id + '-enabled', label: t.settings.enabledForUse, description: t.settings.enableDesc,
                checked: config.enabled !== false, disabled: saving, onChange: (value) => setProvider(id, 'enabled', value),
              }),
              h('div', { className: 'lf-provider-fields' },
                h('div', { className: 'lf-field' },
                  h('label', { className: 'lf-label', htmlFor: 'lf-prov-' + id + '-exec' }, t.settings.executable),
                  h('input', {
                    id: 'lf-prov-' + id + '-exec', className: 'lf-input lf-mono', type: 'text', value: config.executable || '',
                    onChange: (event) => setProvider(id, 'executable', event.target.value), disabled: saving,
                    placeholder: fmt(t.settings.defaultCmd, { cmd: DEFAULT_COMMANDS[id] || id }), spellCheck: false,
                    autoCapitalize: 'off', autoCorrect: 'off',
                  })),
                h('div', { className: 'lf-field' },
                  h('label', { className: 'lf-label', htmlFor: 'lf-prov-' + id + '-model' }, t.settings.model),
                  h('input', {
                    id: 'lf-prov-' + id + '-model', className: 'lf-input lf-mono', type: 'text', value: config.model || '',
                    onChange: (event) => setProvider(id, 'model', event.target.value), disabled: saving,
                    placeholder: t.settings.modelPlaceholder, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
                  })),
                h('div', { className: 'lf-field' },
                  h('label', { className: 'lf-label', htmlFor: 'lf-prov-' + id + '-permission' }, t.settings.permission),
                  options.length ? h('select', {
                    id: 'lf-prov-' + id + '-permission', className: 'lf-select lf-mono', value: permission,
                    onChange: (event) => setProvider(id, 'permission', event.target.value), disabled: saving,
                  }, options.map((option) => h('option', { key: option, value: option }, option + (RISKY_PERMISSIONS[option] ? ' ' + t.settings.riskSuffix : ''))))
                    : h('div', { className: 'lf-hint' }, t.settings.noPermissionOptions)),
                risky ? h('div', { className: 'lf-risk-note lf-provider-risk', role: 'note' },
                  h(Icon, { name: 'alert', size: 14 }),
                  h('span', null, h('strong', null, t.settings.riskyTitle + '：'), t.settings.riskyNote)) : null));
          }))),
        typeof props.onDiagnostics === 'function' ? h(DiagnosticsControl, {
          placement: 'settings', label: t.diagnostics.toolTitle, desc: t.diagnostics.toolDesc,
          onDiagnostics: props.onDiagnostics, variant: 'secondary',
        }) : null,
        h(CapabilityPanel, { providers: props.data.providers }),
        h(DeliverySettingsPanel, {
          settings: props.data.settings,
          draft: draft,
          onSave: props.onSave,
        }),
        saveError ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' },
          h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, saveError)) : null,
        savebar);
    }

    function TemplateManager(props) {
      const zh = detectLang() === 'zh';
      const l = zh ? {
        title: '研发流程模板库', hint: '内置模板可直接在新建编排中选择；自定义模板可复用，支持 {{goal}}、{{title}}、{{conversation}} 占位符。',
        newBtn: '新建自定义模板', edit: '编辑', del: '删除', confirm: '确认删除？', save: '保存模板', saving: '保存中…',
        id: '模板 ID（小写字母/数字/短横线）', name: '模板名称', desc: '适用场景说明', json: '工作流 JSON（nodes/edges/workflow 骨架）',
        empty: '尚无自定义模板', builtin: '内置', custom: '自定义', cancel: '取消', saved: '模板已保存。', deleted: '模板已删除。',
        invalidJson: '工作流不是合法 JSON：', version: '版本', params: '模板参数（JSON 数组）', invalidParams: '模板参数必须是 JSON 数组：',
      } : {
        title: 'R&D workflow templates', hint: 'Choose built-ins when creating a run. Saved custom templates are reusable and support {{goal}}, {{title}} and {{conversation}} placeholders.',
        newBtn: 'New custom template', edit: 'Edit', del: 'Delete', confirm: 'Confirm delete?', save: 'Save template', saving: 'Saving…',
        id: 'Template ID (lowercase letters, digits, dashes)', name: 'Template name', desc: 'When to use it', json: 'Workflow JSON (nodes/edges/workflow skeleton)',
        empty: 'No custom templates yet', builtin: 'Built-in', custom: 'Custom', cancel: 'Cancel', saved: 'Template saved.', deleted: 'Template deleted.',
        invalidJson: 'Workflow is not valid JSON: ', version: 'Version', params: 'Template parameters (JSON array)', invalidParams: 'Template parameters must be a JSON array: ',
      };
      const templates = props.data.templates || [];
      const builtin = templates.filter((item) => item.builtin);
      const custom = templates.filter((item) => !item.builtin);
      const [editing, setEditing] = useState(null);
      const [busy, setBusy] = useState('');
      const [message, setMessage] = useState('');
      const [error, setError] = useState('');
      const [confirmId, setConfirmId] = useState(null);
      function newTemplate() {
        setError(''); setMessage('');
        setEditing({ id: '', title: '', description: '', params: '[]', version: 1, json: JSON.stringify({
          title: '{{title}}', goal: '{{goal}}', conversationContext: '{{conversation}}',
          nodes: [
            { id: 'builder', title: '实现', type: 'agent', role: 'builder', provider: 'auto', dependsOn: [], instructions: '完成目标：{{goal}}。结合对话上下文：{{conversation}}。', artifacts: [{ id: 'report', name: '实现报告', path: 'implementation.md', mediaType: 'text/markdown', required: false }] },
            { id: 'approval', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['builder'], rejectTo: 'builder', instructions: '检查交付结果。', checklist: ['目标已覆盖', '实际验证与声明一致'], requireComment: false },
          ], edges: [],
        }, null, 2) });
      }
      async function editTemplate(item) {
        setError(''); setMessage(''); setBusy(item.id);
        try {
          const full = await rpc('getTemplate', { templateId: item.id });
          setEditing({ id: full.id, title: full.title || '', description: full.description || '', params: JSON.stringify(Array.isArray(full.params) ? full.params : [], null, 2), version: full.version || item.version || 1, json: JSON.stringify(full.workflow, null, 2) });
        } catch (err) { setError(err && err.message ? err.message : String(err)); }
        finally { setBusy(''); }
      }
      async function save() {
        if (!editing || busy) return;
        setError(''); setMessage('');
        let workflow;
        let params;
        try { workflow = JSON.parse(editing.json); }
        catch (err) { setError(l.invalidJson + (err.message || String(err))); return; }
        try { params = JSON.parse(editing.params || '[]'); }
        catch (err) { setError(l.invalidParams + (err.message || String(err))); return; }
        if (!Array.isArray(params)) { setError(l.invalidParams + '[]'); return; }
        setBusy('save');
        try {
          await rpc('saveTemplate', Object.assign({ title: editing.title, description: editing.description, workflow, params }, editing.id.trim() ? { templateId: editing.id.trim() } : {}));
          setMessage(l.saved); setEditing(null);
          await props.onRefresh();
        } catch (err) { setError(err && err.message ? err.message : String(err)); }
        finally { setBusy(''); }
      }
      async function remove(id) {
        if (busy) return;
        setBusy(id); setError(''); setMessage('');
        try { await rpc('deleteTemplate', { templateId: id }); setConfirmId(null); setMessage(l.deleted); await props.onRefresh(); }
        catch (err) { setError(err && err.message ? err.message : String(err)); }
        finally { setBusy(''); }
      }
      function nameOf(item) { return (item.name && (item.name[detectLang()] || item.name.zh || item.name.en)) || item.id; }
      return h('section', { className: 'lf-card lf-card-pad lf-templates', 'aria-labelledby': 'lf-templates-title' },
        h('div', { className: 'lf-section-head' }, h('h2', { id: 'lf-templates-title' }, l.title), h(Button, { size: 'sm', variant: 'primary', icon: 'plus', onClick: newTemplate, disabled: Boolean(busy) }, l.newBtn)),
        h('p', { className: 'lf-section-sub' }, l.hint),
        h('div', { className: 'lf-template-chips' }, builtin.map((item) => h('span', { className: 'lf-upstream-chip', key: item.id, title: item.id }, nameOf(item) + ' · ' + item.nodeCount + ' · ' + item.gateCount + ' gate'))),
        custom.length ? h('div', { className: 'lf-template-list' }, custom.map((item) => h('div', { className: 'lf-template-row', key: item.id },
          h('div', { className: 'lf-template-main' }, h('strong', null, nameOf(item)), h('span', { className: 'lf-hint' }, 'ID: ' + item.id + ' · v' + (Number(item.version) || 1) + ' · ' + item.nodeCount + ' nodes · ' + item.gateCount + ' gates' + (Array.isArray(item.params) && item.params.length ? ' · ' + item.params.length + ' params' : ''))),
          confirmId === item.id
            ? h('div', { className: 'lf-saved-actions' }, h('span', { className: 'lf-saved-confirm' }, l.confirm),
              h(Button, { size: 'sm', variant: 'danger-solid', busy: busy === item.id, disabled: Boolean(busy), onClick: () => remove(item.id) }, l.del),
              h(Button, { size: 'sm', variant: 'ghost', disabled: Boolean(busy), onClick: () => setConfirmId(null) }, l.cancel))
            : h('div', { className: 'lf-saved-actions' },
              h(Button, { size: 'sm', variant: 'ghost', icon: 'sliders', busy: busy === item.id, disabled: Boolean(busy), onClick: () => editTemplate(item) }, l.edit),
              h(Button, { size: 'sm', variant: 'ghost', icon: 'trash', disabled: Boolean(busy), onClick: () => { setMessage(''); setError(''); setConfirmId(item.id); } }, l.del))))) : h('p', { className: 'lf-hint' }, l.empty),
        message ? h('div', { className: 'lf-banner lf-banner-info', role: 'status' }, h(Icon, { name: 'check', size: 15 }), h('span', { className: 'lf-grow' }, message)) : null,
        error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' }, h(Icon, { name: 'alert', size: 15 }), h('span', { className: 'lf-grow' }, error)) : null,
        editing ? h('div', { className: 'lf-template-editor' },
          h('div', { className: 'lf-form-grid' },
            h('label', { className: 'lf-field' }, h('span', { className: 'lf-label' }, l.id), h('input', { className: 'lf-input lf-mono', type: 'text', value: editing.id, placeholder: 'team-review', disabled: busy === 'save', onChange: (event) => setEditing(Object.assign({}, editing, { id: event.target.value })) })),
            h('label', { className: 'lf-field' }, h('span', { className: 'lf-label' }, l.name), h('input', { className: 'lf-input', type: 'text', value: editing.title, disabled: busy === 'save', onChange: (event) => setEditing(Object.assign({}, editing, { title: event.target.value })) }))),
          h('label', { className: 'lf-field' }, h('span', { className: 'lf-label' }, l.desc), h('input', { className: 'lf-input', type: 'text', value: editing.description, disabled: busy === 'save', onChange: (event) => setEditing(Object.assign({}, editing, { description: event.target.value })) })),
          h('div', { className: 'lf-template-version', role: 'note' }, l.version + ' v' + (Number(editing.version) || 1) + ' · ' + l.params),
          h('label', { className: 'lf-field' }, h('span', { className: 'lf-label' }, l.params), h('textarea', { className: 'lf-textarea lf-mono lf-template-params', rows: 4, spellCheck: false, value: editing.params, placeholder: '[{"key":"audience","label":"目标读者","default":"开发者"}]', disabled: busy === 'save', onChange: (event) => setEditing(Object.assign({}, editing, { params: event.target.value })) })),
          h('label', { className: 'lf-field' }, h('span', { className: 'lf-label' }, l.json), h('textarea', { className: 'lf-textarea lf-template-json', rows: 12, spellCheck: false, value: editing.json, disabled: busy === 'save', onChange: (event) => setEditing(Object.assign({}, editing, { json: event.target.value })) })),
          h('div', { className: 'lf-approval-actions' }, h(Button, { variant: 'ghost', onClick: () => setEditing(null), disabled: busy === 'save' }, l.cancel), h(Button, { variant: 'primary', icon: 'check', busy: busy === 'save', disabled: busy === 'save', onClick: save }, busy === 'save' ? l.saving : l.save))) : null);
    }

    function ChatLaunchButton(props) {
      const t = copy();
      const chat = props.useChat((value) => value);
      const draft = useMemo(() => conversationFromChat(chat, props.sessionId), [chat, props.sessionId]);
      const turns = (draft.conversation.match(/^(?:用户|助手|User|Assistant)：/gm) || []).length;
      function launch() {
        queueLaunchDraft(draft);
        try { if (typeof props.onOpen === 'function') props.onOpen(); } catch (_) {}
      }
      return h('button', {
        type: 'button', className: 'lf-chat-launch', onClick: launch,
        title: t.desk.chatLaunchAria, 'aria-label': t.desk.chatLaunchAria,
      },
        h(Icon, { name: 'loop', size: 15 }),
        h('span', null, t.desk.chatLaunch),
        turns ? h('span', { className: 'lf-chat-count', 'aria-hidden': 'true' }, String(turns)) : null);
    }

    // A compact DSH-native reminder in the conversation header. It only appears
    // while at least one run is waiting for a human decision and opens the same
    // pending run in the loopautogo panel.
    function PendingReviewIndicator(props) {
      const t = copy();
      const [pending, setPending] = useState(0);
      useEffect(function () {
        let alive = true;
        async function load() {
          try {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            const snapshot = await rpc('state', {});
            if (alive) setPending(Array.isArray(snapshot?.pendingGates) ? snapshot.pendingGates.length : 0);
          } catch (_) {}
        }
        void load();
        const timer = setInterval(load, 4000);
        return function () { alive = false; clearInterval(timer); };
      }, []);
      if (!pending) return null;
      return h('button', {
        type: 'button', className: 'lf-chat-launch lf-pending-bell',
        title: t.desk.pendingReviewAria, 'aria-label': t.desk.pendingReviewAria,
        onClick: function () { try { props.onOpen?.(); } catch (_) {} },
      },
        h(Icon, { name: 'lock', size: 14 }),
        h('span', null, t.desk.pending),
        h('span', { className: 'lf-chat-count', 'aria-hidden': 'true' }, String(pending)));
    }

    function ParamFields(props) {
      const x = extraCopy();
      const defs = templateParamDefs(props.template);
      if (!defs.length) return null;
      return h('fieldset', { className: 'lf-field lf-fieldset lf-param-form', 'data-lf-param-form': 'true' },
        h('legend', { className: 'lf-label' }, x.paramsTitle),
        h('span', { className: 'lf-hint' }, x.paramsHint),
        h('div', { className: 'lf-form-grid' }, defs.map((def) => {
          const id = 'lf-param-' + def.key;
          const type = String(def.type || 'string').toLowerCase();
          const value = props.values[def.key] === undefined ? '' : String(props.values[def.key]);
          const error = props.errors[def.key];
          let input;
          if (type === 'boolean' || type === 'enum' || type === 'select') {
            const choices = type === 'boolean' ? [['', ''], ['true', 'true'], ['false', 'false']] : listOf(def.options || def.enum || def.choices).map((item) => {
              const optionValue = String(typeof item === 'object' && item ? (item.value ?? item.id) : item);
              const optionLabel = String(typeof item === 'object' && item ? (item.label || item.value || item.id) : item);
              return [optionValue, optionLabel];
            });
            input = h('select', { id: id, className: 'lf-select', value: value, disabled: props.disabled, 'aria-invalid': error ? 'true' : undefined, onChange: (event) => props.onChange(def.key, event.target.value) },
              choices.map((item) => h('option', { key: item[0], value: item[0] }, item[1])));
          } else {
            input = h('input', {
              id: id, className: 'lf-input', type: type === 'number' || type === 'integer' ? 'number' : 'text', value: value,
              step: type === 'integer' ? '1' : undefined, disabled: props.disabled, 'aria-invalid': error ? 'true' : undefined,
              onChange: (event) => props.onChange(def.key, event.target.value),
            });
          }
          return h('div', { className: 'lf-field', key: def.key },
            h('label', { className: 'lf-label', htmlFor: id }, def.label || def.key, def.required ? h('span', { className: 'lf-param-required' }, ' · ' + x.required) : null),
            input,
            def.description ? h('span', { className: 'lf-hint' }, def.description) : null,
            error ? h('p', { className: 'lf-field-error', role: 'alert' }, error) : null);
        })));
    }

    function providerCapabilityRows(provider) {
      const value = provider && (provider.capabilities || provider.capability);
      if (!value || typeof value !== 'object') return [];
      const rows = [];
      if (value.models !== undefined) rows.push(['models', value.models]);
      if (value.efforts !== undefined || value.reasoningEfforts !== undefined) rows.push(['efforts', value.efforts !== undefined ? value.efforts : value.reasoningEfforts]);
      if (value.models === undefined && value.efforts === undefined && value.reasoningEfforts === undefined) {
        Object.keys(value).forEach((key) => rows.push([key, value[key]]));
      }
      return rows;
    }

    function CapabilityPanel(props) {
      const t = copy();
      const x = extraCopy();
      const providers = listOf(props.providers);
      return h('section', { className: 'lf-card lf-settings-section lf-extra-panel', 'data-lf-capabilities': 'true' },
        h('h3', null, x.capabilities),
        h('p', { className: 'lf-hint' }, x.modelHint),
        providers.map((provider) => {
          const rows = providerCapabilityRows(provider);
          return h('div', { className: 'lf-template-row', key: provider.id },
            h('div', { className: 'lf-template-main' },
              h('strong', null, provider.label || t.providerNames[provider.id] || provider.id),
              h('span', { className: 'lf-hint' }, provider.enabled === false ? t.settings.disabled : provider.available ? t.settings.available : (provider.installed ? t.settings.unavailable : t.settings.notInstalled)),
              rows.length ? rows.map((row) => h('span', { className: 'lf-hint lf-break', key: row[0] }, row[0] + ': ' + readableValue(row[1]))) : h('span', { className: 'lf-hint' }, x.capabilityUnknown)));
        }));
    }

    function PresetPanel(props) {
      const x = extraCopy();
      const t = copy();
      const [title, setTitle] = useState('');
      const [source, setSource] = useState('');
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      const [confirmId, setConfirmId] = useState('');
      const [presets, setPresets] = useState(() => listOf(props.data.launchPresets || props.data.presets));
      async function loadPresets() {
        try {
          const value = await rpc('listPresets', {});
          setPresets(listOf(value && Array.isArray(value.presets) ? value.presets : value));
        } catch (err) {
          // Older hosts may only project presets in state; never clear that
          // snapshot because one optional refresh action is unavailable.
          if (!extraRpcUnavailable(err)) setError(errorMessage(err));
        }
      }
      useEffect(function () { void loadPresets(); }, []);
      const plans = listOf(props.data.plans);
      const runs = listOf(props.data.runs).slice(0, 30);
      const sources = plans.map((plan) => ({ value: 'plan:' + plan.id, label: (plan.title || plan.goal || plan.id) + ' · plan' }))
        .concat(runs.map((run) => ({ value: 'run:' + run.id, label: (run.title || run.goal || run.id) + ' · run' })));
      async function save() {
        if (busy) return;
        const picked = source || (sources[0] && sources[0].value) || '';
        if (!picked) return;
        setBusy('save'); setError(''); setMessage('');
        const kind = picked.slice(0, picked.indexOf(':'));
        const id = picked.slice(picked.indexOf(':') + 1);
        try {
          await rpc('savePreset', { title: title.trim() || undefined, [kind === 'plan' ? 'planId' : 'runId']: id });
          setTitle(''); setMessage(x.presetSaved); props.onNotify?.(x.presetSaved, 'success'); await loadPresets(); await props.onRefresh?.();
        } catch (err) { setError(errorMessage(err)); }
        finally { setBusy(''); }
      }
      async function usePreset(item) {
        if (busy) return;
        setBusy('use:' + item.id); setError(''); setMessage('');
        try {
          // start:false is explicit: using a preset creates a draft plan only.
          await rpc('launchPreset', { presetId: item.id, start: false });
          setMessage(x.presetLaunched); props.onNotify?.(x.presetLaunched, 'success'); await loadPresets(); await props.onRefresh?.();
        } catch (err) { setError(extraRpcUnavailable(err) ? x.unknownAction + ' · ' + errorMessage(err) : errorMessage(err)); }
        finally { setBusy(''); }
      }
      async function remove(item) {
        if (confirmId !== item.id) { setConfirmId(item.id); return; }
          setBusy('delete:' + item.id); setError('');
          try { await rpc('deletePreset', { presetId: item.id }); setConfirmId(''); setMessage(x.presetDeleted); await loadPresets(); await props.onRefresh?.(); }
        catch (err) { setError(errorMessage(err)); }
        finally { setBusy(''); }
      }
      return h('section', { className: 'lf-card lf-extra-panel', 'data-lf-presets': 'true' },
        h('div', { className: 'lf-section-head' }, h('div', null, h('h2', null, x.presetsTitle), h('div', { className: 'lf-section-sub' }, x.presetsDesc))),
        error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' }, h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, error)) : null,
        message ? h('div', { className: 'lf-banner lf-banner-info', role: 'status' }, h('span', null, message)) : null,
        sources.length ? h('div', { className: 'lf-form-grid lf-extra-form' },
          h('div', { className: 'lf-field' }, h('label', { className: 'lf-label', htmlFor: 'lf-preset-title' }, x.presetName),
            h('input', { id: 'lf-preset-title', className: 'lf-input', value: title, maxLength: 120, onChange: (event) => setTitle(event.target.value), disabled: Boolean(busy) })),
          h('div', { className: 'lf-field' }, h('label', { className: 'lf-label', htmlFor: 'lf-preset-source' }, x.presetSource),
            h('select', { id: 'lf-preset-source', className: 'lf-select', value: source || sources[0].value, onChange: (event) => setSource(event.target.value), disabled: Boolean(busy) }, sources.map((item) => h('option', { key: item.value, value: item.value }, item.label)))),
          h(Button, { variant: 'primary', icon: 'save', busy: busy === 'save', disabled: Boolean(busy), onClick: save }, x.savePreset))
          : h('p', { className: 'lf-hint' }, x.noSources),
        h('div', { className: 'lf-template-list lf-extra-list' }, presets.length ? presets.map((item) => h('div', { className: 'lf-template-row', key: item.id },
          h('div', { className: 'lf-template-main' }, h('strong', null, item.title || item.name || item.id), h('span', { className: 'lf-hint lf-break' }, (item.description || '') + ' · ' + item.id)),
          h('div', { className: 'lf-row-actions' },
            h(Button, { size: 'sm', icon: 'play', busy: busy === 'use:' + item.id, disabled: Boolean(busy), onClick: () => usePreset(item) }, x.usePreset),
            h(Button, { size: 'sm', variant: 'ghost', className: 'lf-btn-quiet-danger', icon: 'trash', disabled: Boolean(busy), onClick: () => remove(item) }, confirmId === item.id ? t.common.confirm : x.deletePreset)))) : h('p', { className: 'lf-hint' }, x.noPresets)));
    }

    function InboxPanel(props) {
      const x = extraCopy();
      const t = copy();
      const [inbox, setInbox] = useState(null);
      const [inboxError, setInboxError] = useState('');
      const gates = inbox && Array.isArray(inbox.items) ? inbox.items : listOf(props.data.pendingGates);
      const seenRef = useRef(null);
      const [permission, setPermission] = useState(function () {
        try { return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission; } catch (_) { return 'unsupported'; }
      });
      useEffect(function () {
        let alive = true;
        async function load() {
          try {
            const value = await rpc('approvalInbox', { status: 'pending' });
            if (!alive) return;
            setInbox(value); setInboxError('');
            if (!value || !Array.isArray(value.items)) setInbox(null);
          } catch (err) {
            if (!alive) return;
            // Older hosts do not have the aggregate action: the live state
            // projection remains a complete, honest fallback.
            if (!extraRpcUnavailable(err)) setInboxError(errorMessage(err));
          }
        }
        void load();
        // Browsers may throttle timers on a background page, but while the
        // page is alive this refresh can surface a newly waiting gate.
        const timer = setInterval(function () { void load(); }, 5000);
        return function () { alive = false; clearInterval(timer); };
      }, []);
      useEffect(function () {
        if (!inbox || !Array.isArray(inbox.items)) return;
        const keys = new Set(gates.map(gateNotificationKey).filter(Boolean));
        if (seenRef.current === null) { seenRef.current = keys; return; }
        const fresh = gates.filter((gate) => keys.has(gateNotificationKey(gate)) && !seenRef.current.has(gateNotificationKey(gate)));
        seenRef.current = keys;
        if (!fresh.length || permission !== 'granted' || !document || document.visibilityState !== 'hidden') return;
        try {
          // Page-lifetime only: no service worker, no notification after the
          // panel is gone, and never a fallback path around human approval.
          if (typeof Notification === 'function') new Notification(x.inboxTitle, { body: fresh.map((gate) => (gate.nodeTitle || gate.nodeId || gate.runId)).join(', ').slice(0, 180) });
        } catch (_) { /* permission may have changed outside our control */ }
      }, [inbox, permission]);
      function enable() {
        if (typeof Notification === 'undefined') { setPermission('unsupported'); return; }
        try {
          Promise.resolve(Notification.requestPermission()).then((value) => setPermission(value || Notification.permission)).catch(() => setPermission('denied'));
        } catch (_) { setPermission('denied'); }
      }
      function summarize(gate) {
        const run = listOf(props.data.runs).find((item) => item.id === gate.runId) || (props.data.run && props.data.run.id === gate.runId ? props.data.run : null);
        const node = gate.node || (run && run.nodes && run.nodes[gate.nodeId]) || {};
        const waitingSince = gate.createdAt || gate.since || gate.gate?.createdAt || node.startedAt;
        const since = waitingSince ? new Date(waitingSince).getTime() : NaN;
        const now = props.data.serverTime ? new Date(props.data.serverTime).getTime() : Date.now();
        const waited = Number.isFinite(gate.waitingMs) ? formatDuration(gate.waitingMs) : (Number.isFinite(since) && now >= since ? formatDuration(now - since) : '—');
        const risk = gate.risk || gate.riskLevel || node.gate?.risk || node.gate?.riskLevel;
        return { run: run, waiting: waited, risk: risk && typeof risk === 'object' ? risk.level + (listOf(risk.reasons).length ? ' · ' + listOf(risk.reasons).join(', ') : '') : risk, budget: (run && run.policy && run.policy.maxTokensPerRun) || gate.budget || node.gate?.budget, artifacts: gate.artifactIds ? gate.artifactIds.length : (gate.artifacts || node.gate?.artifacts || (run && run.artifacts ? run.artifacts.length : null)), identity: approvalIdentity(node.gate || gate) };
      }
      return h('div', { className: 'lf-extra-page', 'data-lf-inbox': 'true' },
        h('section', { className: 'lf-card lf-extra-panel' },
          h('div', { className: 'lf-section-head' }, h('div', null, h('h2', null, x.inboxTitle + ' · ' + gates.length), h('div', { className: 'lf-section-sub' }, x.inboxDesc))),
          h('div', { className: 'lf-notify-row' }, h('span', { className: 'lf-hint lf-grow' }, x.notifyDesc),
            h(Button, { size: 'sm', icon: 'message', disabled: permission === 'unsupported' || permission === 'granted', onClick: enable }, permission === 'granted' ? t.common.enabled || '✓' : x.notifyEnable),
            h('span', { className: 'lf-hint', role: 'status' }, permission === 'granted' ? '✓' : (permission === 'denied' ? x.notifyBlocked : (permission === 'unsupported' ? x.notifyUnsupported : '')))),
          inboxError ? h('div', { className: 'lf-banner lf-banner-warn', role: 'note' }, errorMessage(inboxError)) : null,
          !gates.length ? h('p', { className: 'lf-state' }, x.noInbox) : h('div', { className: 'lf-template-list lf-extra-list' }, gates.map((gate) => {
            const summary = summarize(gate);
            return h('div', { className: 'lf-template-row lf-inbox-item', key: gateNotificationKey(gate) || (gate.runId + ':' + gate.nodeId), 'data-lf-inbox-gate': gate.nodeId || '' },
              h('div', { className: 'lf-template-main' },
                h('strong', null, gate.nodeTitle || (summary.run && summary.run.title) || gate.runId || '—'),
                h('span', { className: 'lf-hint lf-break' }, [gate.runId, gate.nodeId].filter(Boolean).join(' / ')),
                h('div', { className: 'lf-context-chip-row' },
                  h('span', { className: 'lf-context-chip' }, h('span', null, x.waiting + ': ' + summary.waiting)),
                  summary.risk !== undefined ? h('span', { className: 'lf-context-chip lf-context-chip-warn' }, h('span', null, x.risk + ': ' + readableValue(summary.risk))) : null,
                  summary.budget !== undefined && summary.budget !== null ? h('span', { className: 'lf-context-chip' }, h('span', null, x.budget + ': ' + readableValue(summary.budget))) : null,
                  summary.artifacts !== undefined && summary.artifacts !== null ? h('span', { className: 'lf-context-chip' }, h('span', null, x.artifacts + ': ' + readableValue(summary.artifacts))) : null),
                h('span', { className: 'lf-hint lf-break' }, x.identity + ': ' + (summary.identity.name ? summary.identity.name + (summary.identity.origin ? ' · ' + summary.identity.origin : '') + (summary.identity.verified ? '' : ' · ' + x.identityUnknown) : x.identityUnknown))),
              h(Button, { size: 'sm', variant: 'primary', icon: 'arrowRight', onClick: () => props.onOpenGate?.(gate.runId, gate.nodeId), disabled: !gate.runId }, x.openGate));
          }))));
    }

    function previewAffectedNodes(preview) {
      const raw = preview && (preview.affectedNodes || preview.downstream || preview.closure || preview.affected || preview.nodes);
      return listOf(raw).map((item) => typeof item === 'string' ? item : (item && (item.id || item.nodeId || item.title)) || readableValue(item));
    }
    function previewSideEffects(preview) {
      if (!preview) return [];
      const out = listOf(preview.writeSideEffects && preview.writeSideEffects.reasons).map(readableValue);
      listOf(preview.invalidatedApprovals).forEach((item) => out.push('invalidated approval: ' + readableValue(item)));
      return out;
    }

    function RerunModal(props) {
      const x = extraCopy();
      const t = copy();
      const run = props.run;
      const eligible = useMemo(() => rerunEligibleNodes(run), [run]);
      const [nodeId, setNodeId] = useState(props.initialNodeId || (eligible[0] && eligible[0].id) || '');
      const [fields, setFields] = useState({ instructions: '', provider: '', model: '', effort: '' });
      const [preview, setPreview] = useState(null);
      const [previewFor, setPreviewFor] = useState('');
      const [confirmed, setConfirmed] = useState(false);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const selectedNode = nodeId && run.nodes ? run.nodes[nodeId] : null;
      const attempts = listOf(selectedNode && (selectedNode.attempts || selectedNode.attemptHistory));
      const key = nodeId + '|' + rerunFieldKey(fields);
      function edit(name, value) {
        setFields((previous) => Object.assign({}, previous, { [name]: value }));
        // Any edited rerun field invalidates both preview and confirmation.
        setPreview(null); setPreviewFor(''); setConfirmed(false); setError(''); setNotice('');
      }
      function changeNode(value) {
        setNodeId(value); setPreview(null); setPreviewFor(''); setConfirmed(false); setError(''); setNotice('');
      }
      function flatOverrides() {
        const out = {};
        ['instructions', 'provider', 'model', 'effort'].forEach((name) => { if (String(fields[name] || '').trim()) out[name] = String(fields[name]).trim(); });
        return out;
      }
      async function doPreview() {
        if (!nodeId || busy) return;
        setBusy('preview'); setError(''); setNotice('');
        try {
          const result = await rpc('previewNodeRerun', { runId: run.id, nodeId: nodeId, changes: flatOverrides() });
          setPreview(result || {}); setPreviewFor(key); setConfirmed(false);
        } catch (err) { setPreview(null); setPreviewFor(''); setError(extraRpcUnavailable(err) ? x.rerunUnavailable + ' · ' + errorMessage(err) : errorMessage(err)); }
        finally { setBusy(''); }
      }
      async function confirm() {
        if (!nodeId || busy) return;
        const token = rerunPreviewToken(preview);
        if (!preview || previewFor !== key || !token || !confirmed) { setError(x.rerunNoPreview); return; }
        if (preview.expiresAt && new Date(preview.expiresAt).getTime() < Date.now()) { setError(x.previewExpired); setPreview(null); setPreviewFor(''); setConfirmed(false); return; }
        setBusy('confirm'); setError('');
        try {
          await rpc('rerunNode', { runId: run.id, nodeId: nodeId, changes: flatOverrides(), previewId: token, confirmed: true });
          setNotice(x.rerunDone); props.onNotify?.(x.rerunDone, 'success');
          setPreview(null); setPreviewFor(''); setConfirmed(false);
          await props.onDone?.();
        } catch (err) { setError(errorMessage(err)); }
        finally { setBusy(''); }
      }
      return h(Modal, { open: true, wide: true, titleId: 'lf-rerun-title', onClose: props.onClose, busy: Boolean(busy) },
        h('div', { className: 'lf-modal-head' }, h('div', { className: 'lf-modal-heading' }, h('div', { className: 'lf-eyebrow' }, h(Icon, { name: 'refresh', size: 13 }), t.desk.runEyebrow), h('h2', { id: 'lf-rerun-title' }, x.rerunTitle), h('p', { className: 'lf-modal-sub' }, x.rerunDesc)),
          h('button', { type: 'button', className: 'lf-btn lf-btn-ghost lf-btn-sm lf-icon-only lf-modal-close', onClick: props.onClose, disabled: Boolean(busy), 'aria-label': x.close }, h(Icon, { name: 'x', size: 17 }))),
        h('div', { className: 'lf-modal-body lf-extra-modal' },
          error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' }, h(Icon, { name: 'alert', size: 16 }), h('span', { className: 'lf-grow' }, error)) : null,
          notice ? h('div', { className: 'lf-banner lf-banner-success', role: 'status' }, h('span', null, notice)) : null,
          eligible.length ? h('div', { className: 'lf-field' },
            h('label', { className: 'lf-label', htmlFor: 'lf-rerun-node' }, x.selectNode),
            h('select', { id: 'lf-rerun-node', className: 'lf-select', value: nodeId, disabled: Boolean(busy), onChange: (event) => changeNode(event.target.value) }, eligible.map((def) => h('option', { key: def.id, value: def.id }, (def.title || def.name || def.id) + ' · ' + run.nodes[def.id].status)))) : h('p', { className: 'lf-hint' }, x.noEligibleNodes),
          h('div', { className: 'lf-form-grid' },
            h('div', { className: 'lf-field', style: { gridColumn: '1 / -1' } }, h('label', { className: 'lf-label', htmlFor: 'lf-rerun-instruction' }, x.instruction),
              h('textarea', { id: 'lf-rerun-instruction', className: 'lf-textarea', rows: 3, value: fields.instructions, disabled: Boolean(busy), onChange: (event) => edit('instructions', event.target.value) })),
            ['provider', 'model', 'effort'].map((name) => h('div', { className: 'lf-field', key: name }, h('label', { className: 'lf-label', htmlFor: 'lf-rerun-' + name }, x[name]),
              h('input', { id: 'lf-rerun-' + name, className: 'lf-input', value: fields[name], disabled: Boolean(busy), onChange: (event) => edit(name, event.target.value) }))),
            h('p', { className: 'lf-hint', style: { gridColumn: '1 / -1' } }, x.modelHint)),
          h('div', { className: 'lf-extra-actions' }, h(Button, { icon: 'search', busy: busy === 'preview', disabled: Boolean(busy) || !nodeId, onClick: doPreview }, x.previewRerun)),
          preview && previewFor === key ? h('div', { className: 'lf-extra-preview', 'data-lf-rerun-preview': 'true' },
            h('strong', null, x.affected),
            previewAffectedNodes(preview).length ? h('ul', null, previewAffectedNodes(preview).map((item, index) => h('li', { key: index }, String(item)))) : h('p', { className: 'lf-hint' }, '—'),
            h('strong', null, x.sideEffects),
            previewSideEffects(preview).length ? h('ul', null, previewSideEffects(preview).map((item, index) => h('li', { key: index }, String(item)))) : h('p', { className: 'lf-hint' }, '—'),
            preview.reason ? h('p', null, x.reason + ': ' + readableValue(preview.reason)) : null,
            preview.expiresAt ? h('p', { className: 'lf-hint' }, localDate(preview.expiresAt, detectLang(), true)) : null,
            h('label', { className: 'lf-check lf-rerun-confirm', htmlFor: 'lf-rerun-confirm-check' },
              h('input', { id: 'lf-rerun-confirm-check', type: 'checkbox', checked: confirmed, disabled: Boolean(busy), onChange: (event) => setConfirmed(event.target.checked) }),
              h('span', null, x.rerunConfirm)),
            h(Button, { variant: 'danger-solid', icon: 'refresh', busy: busy === 'confirm', disabled: Boolean(busy) || !confirmed || !rerunPreviewToken(preview), onClick: confirm }, x.confirmRerun)) : null,
          Object.keys(flatOverrides()).length ? h('p', { className: 'lf-hint', role: 'status' }, x.previewStale) : null,
          attempts.length ? h('div', { className: 'lf-extra-attempts' }, h('strong', null, x.attempts), attempts.map((attempt, index) => h('div', { className: 'lf-template-row', key: index },
            h('span', { className: 'lf-mono' }, '#' + (attempt.attempt || attempt.number || (index + 1)) + ' · ' + readableValue(attempt.status || attempt.outcome || ''))))) : null),
        h('div', { className: 'lf-modal-foot' }, h(Button, { disabled: Boolean(busy), onClick: props.onClose }, x.close)));
    }

    function FailureSummary(props) {
      const x = extraCopy();
      const summary = props.run && (props.run.failureSummary || props.run.failure || props.run.structuredFailure);
      const issues = summary && (summary.issues || summary.reasons || summary.items || (Array.isArray(summary) ? summary : null));
      if (!summary) return null;
      return h('section', { className: 'lf-card lf-extra-panel lf-failure-summary', role: 'region', 'aria-label': x.failureTitle, 'data-lf-failure-summary': 'true' },
        h('h3', null, x.failureTitle),
        summary.summary ? h('p', null, readableValue(summary.summary)) : null,
        issues ? issues.map((item, index) => h('div', { className: 'lf-finding-item', key: index },
          h('div', { className: 'lf-finding-body' },
            h('strong', null, x.reason + ': ' + readableValue(item.reason || item.message || item.title || item)),
            h('span', null, x.impact + ': ' + readableValue(item.impact || item.effect || '—')),
            h('span', { className: 'lf-finding-message' }, x.advice + ': ' + readableValue(item.advice || item.suggestion || item.recommendation || '—')),
            h('span', { className: 'lf-hint' }, x.rerunScope + ': ' + readableValue(item.rerunScope || item.scope || '—'))))) : h('p', { className: 'lf-hint' }, readableValue(summary)),
        props.onRetryFailed ? h(Button, { size: 'sm', variant: 'warn', icon: 'refresh', onClick: props.onRetryFailed }, x.retryFailed) : null);
    }

    function NodeLogCard(props) {
      const x = extraCopy();
      const [state, setState] = useState({ status: 'idle', text: '', error: '' });
      const nodeId = props.nodeId;
      useEffect(() => { setState({ status: 'idle', text: '', error: '' }); }, [nodeId]);
      if (!props.node) return null;
      async function load() {
        if (state.status === 'loading') return;
        setState({ status: 'loading', text: '', error: '' });
        try {
          const result = await rpc('getNodeLog', { runId: props.runId, nodeId: nodeId });
          const value = typeof result === 'string' ? result : (result && (result.log || result.text || result.content || result.output));
          setState({ status: 'done', text: typeof value === 'string' ? value : readableValue(value === undefined ? result : value), error: '' });
        } catch (err) {
          setState({ status: 'error', text: '', error: extraRpcUnavailable(err) ? x.nodeLogUnavailable + ' ' + errorMessage(err) : errorMessage(err) });
        }
      }
      return h('section', { className: 'lf-card lf-extra-panel', 'data-lf-node-log': nodeId || '' },
        h('div', { className: 'lf-section-head' }, h('h3', null, x.nodeLog), h(Button, { size: 'sm', icon: 'list', busy: state.status === 'loading', onClick: load }, x.nodeLog)),
        state.status === 'error' ? h('p', { className: 'lf-hint', role: 'status' }, state.error) : null,
        state.status === 'done' ? h('pre', { className: 'lf-template-json lf-node-log-text' }, state.text || '—') : null);
    }

    function DeliverySettingsPanel(props) {
      const x = extraCopy();
      const initial = safeDeliverySettings(props.settings && props.settings.delivery);
      const [value, setValue] = useState(initial);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      useEffect(() => { setValue(safeDeliverySettings(props.settings && props.settings.delivery)); }, [props.settings]);
      function update(key, next) { setValue((previous) => safeDeliverySettings(Object.assign({}, previous, { [key]: next }))); }
      async function save() {
        setBusy(true); setError(''); setMessage('');
        try {
          const safe = safeDeliverySettings(value);
          const next = Object.assign({}, props.draft || props.settings || {}, { delivery: safe });
          await props.onSave?.(next);
          setMessage(x.deliverySaved);
        } catch (err) { setError(errorMessage(err)); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'lf-card lf-settings-section lf-extra-panel', 'data-lf-delivery-settings': 'true' },
        h('h3', null, x.deliveryTitle), h('p', { className: 'lf-hint' }, x.deliveryDesc),
        error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' }, h('span', null, error)) : null,
        message ? h('div', { className: 'lf-banner lf-banner-info', role: 'status' }, h('span', null, message)) : null,
        h('div', { className: 'lf-form-grid lf-extra-form' },
          h('div', { className: 'lf-field' }, h('label', { className: 'lf-label', htmlFor: 'lf-delivery-mode' }, x.deliveryMode),
            h('select', { id: 'lf-delivery-mode', className: 'lf-select', value: value.mode, disabled: busy, onChange: (event) => update('mode', event.target.value) },
              h('option', { value: 'local' }, x.deliveryLocal), h('option', { value: 'github' }, x.deliveryGithub))),
          h('div', { className: 'lf-field' }, h('label', { className: 'lf-label', htmlFor: 'lf-delivery-remote' }, x.remote),
            h('input', { id: 'lf-delivery-remote', className: 'lf-input', value: value.remote || '', disabled: busy || value.mode !== 'github', maxLength: 80, placeholder: 'origin', onChange: (event) => update('remote', event.target.value) }))),
        h('div', { className: 'lf-check-list' },
          h('label', { className: 'lf-check' }, h('input', { type: 'checkbox', checked: value.mode === 'github' && Boolean(value.createDraftPr), disabled: busy || value.mode !== 'github', onChange: (event) => update('createDraftPr', event.target.checked) }), h('span', null, x.draftPr)),
          h('label', { className: 'lf-check' }, h('input', { type: 'checkbox', checked: Boolean(value.watchChecks), disabled: busy || value.mode !== 'github', onChange: (event) => update('watchChecks', event.target.checked) }), h('span', null, x.watchChecks)),
          h('label', { className: 'lf-check' }, h('input', { type: 'checkbox', checked: Boolean(value.createIssue), disabled: busy || value.mode !== 'github', onChange: (event) => update('createIssue', event.target.checked) }), h('span', null, x.createIssue))),
        h('p', { className: 'lf-hint' }, x.noMerge),
        h(Button, { icon: 'save', busy: busy, disabled: busy, onClick: save }, x.deliverySaved));
    }

    function DeliveryRunCard(props) {
      const x = extraCopy();
      const run = props.run;
      const delivery = run && (run.delivery || run.deliveryStatus) || null;
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const status = delivery && typeof delivery === 'object' ? delivery : {};
      const active = Boolean(status.status && status.status !== 'not_delivered' && status.status !== 'idle');
      async function call(kind) {
        if (busy) return;
        setBusy(kind); setError('');
        try {
          if (kind === 'deliver') await props.onDeliver?.(run.id);
          else if (kind === 'refresh') await props.onRefreshDelivery?.(run.id);
          else await props.onCreateIssue?.(run.id);
        } catch (err) { setError(extraRpcUnavailable(err) ? x.deliveryUnavailable + ' ' + errorMessage(err) : errorMessage(err)); }
        finally { setBusy(''); }
      }
      return h('section', { className: 'lf-card lf-extra-panel', 'data-lf-delivery-run': 'true' },
        h('h3', null, x.deliveryStatus + ' · ' + (active ? readableValue(status.status) : x.deliveryNotRun)),
        error ? h('div', { className: 'lf-banner lf-banner-error', role: 'alert' }, h('span', null, error)) : null,
        active ? h('div', { className: 'lf-kv-grid' },
          h('div', null, h('span', { className: 'lf-kv-label' }, x.deliveryMode), h('div', null, readableValue(status.mode || status.modeName || '—'))),
          h('div', null, h('span', { className: 'lf-kv-label' }, x.deliveryBranch), h('div', { className: 'lf-mono' }, readableValue(status.branch || '—'))),
          h('div', null, h('span', { className: 'lf-kv-label' }, x.deliveryPr), h('div', null, readableValue(status.prUrl || status.pullRequestUrl || status.pr || '—'))),
          h('div', null, h('span', { className: 'lf-kv-label' }, x.deliveryChecks), h('div', null, readableValue(status.checks || status.ci || '—')))) : null,
        h('div', { className: 'lf-row-actions' },
          h(Button, { size: 'sm', icon: 'upload', busy: busy === 'deliver', disabled: Boolean(busy), onClick: () => call('deliver') }, x.deliverNow),
          active ? h(Button, { size: 'sm', icon: 'refresh', busy: busy === 'refresh', disabled: Boolean(busy), onClick: () => call('refresh') }, x.refreshDelivery) : null,
          active ? h(Button, { size: 'sm', icon: 'message', busy: busy === 'issue', disabled: Boolean(busy), onClick: () => call('issue') }, x.deliveryIssue) : null),
        props.permissions !== undefined ? h('p', { className: 'lf-hint lf-break' }, x.deliveryPermissions + ': ' + readableValue(props.permissions)) : null,
        h('p', { className: 'lf-hint' }, x.noMerge));
    }

    function Page() {
      const t = copy();
      const [, setLocaleRevision] = useState(0);
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [loadError, setLoadError] = useState('');
      const [detailLoading, setDetailLoading] = useState(false);
      const [selectedRunId, setSelectedRunId] = useState(null);
      const [tab, setTab] = useState('desk');
      const [createOpen, setCreateOpen] = useState(false);
      const [launchDraft, setLaunchDraft] = useState(null);
      const [toast, setToast] = useState(null);
      const [settingsDraft, setSettingsDraft] = useState(null);
      const [settingsDirty, setSettingsDirty] = useState(false);
      const [manualRefresh, setManualRefresh] = useState(false);
      const tabRef = useRef('desk');
      tabRef.current = tab;
      const dataRef = useRef(null);
      const selectedRef = useRef(null);
      const inFlightRef = useRef(false);
      const seqRef = useRef(0);
      const abortRef = useRef(null);
      const settingsDirtyRef = useRef(false);
      const mountedRef = useRef(true);

      useEffect(function () {
        const listener = function () { if (mountedRef.current) setLocaleRevision((value) => value + 1); };
        localeListeners.add(listener);
        return function () { localeListeners.delete(listener); };
      }, []);
      useEffect(function () {
        function consumeLaunch() {
          if (!pendingLaunchDraft) return;
          const draft = pendingLaunchDraft;
          pendingLaunchDraft = null;
          setLaunchDraft(draft);
          setCreateOpen(true);
          setTab('desk');
        }
        launchListeners.add(consumeLaunch);
        consumeLaunch();
        return function () { launchListeners.delete(consumeLaunch); };
      }, []);

      function notify(text, kind) {
        setToast({ id: Date.now() + Math.random(), text: text, kind: kind || 'success' });
      }
      function openCreate(seed) {
        setLaunchDraft(seed || null);
        setCreateOpen(true);
        setTab('desk');
      }
      function defaultRunId(value) {
        const runs = (value && value.runs) || [];
        const gate = ((value && value.pendingGates) || []).find((item) => item && runs.some((run) => run.id === item.runId));
        if (gate) return gate.runId;
        return runs.length ? runs[0].id : null;
      }
      async function requestState(runId, options) {
        const opts = options || {};
        const silent = Boolean(opts.silent);
        const force = Boolean(opts.force);
        if (inFlightRef.current && silent && !force) return;
        const id = ++seqRef.current;
        if (abortRef.current) {
          try { abortRef.current.abort(); } catch (_) {}
        }
        const controller = new AbortController();
        abortRef.current = controller;
        inFlightRef.current = true;
        if (runId && (!dataRef.current || !dataRef.current.run || dataRef.current.run.id !== runId)) setDetailLoading(true);
        try {
          const value = await rpc('state', runId ? { runId: runId } : {}, controller.signal);
          if (id !== seqRef.current || !mountedRef.current) return;
          dataRef.current = value;
          setData(value);
          setLoadError('');
          setLoading(false);
          if (value.settings && !settingsDirtyRef.current) setSettingsDraft(value.settings);
          if (runId) {
            if (selectedRef.current !== runId) {
              selectedRef.current = runId;
              setSelectedRunId(runId);
            }
            setDetailLoading(false);
          } else {
            const chosen = defaultRunId(value);
            if (chosen) {
              selectedRef.current = chosen;
              setSelectedRunId(chosen);
              void requestState(chosen, { silent: true, force: true });
            } else {
              selectedRef.current = null;
              setSelectedRunId(null);
              setDetailLoading(false);
            }
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (id !== seqRef.current || !mountedRef.current) return;
          if (err && err.status === 404 && runId) {
            if (selectedRef.current === runId) {
              selectedRef.current = null;
              setSelectedRunId(null);
            }
            setDetailLoading(false);
            void requestState(null, { silent: true, force: true });
            return;
          }
          setLoadError(err && err.message ? err.message : String(err));
          setLoading(false);
          setDetailLoading(false);
        } finally {
          if (id === seqRef.current) inFlightRef.current = false;
        }
      }
      async function manualRefreshState() {
        if (manualRefresh) return;
        setManualRefresh(true);
        try {
          await requestState(selectedRef.current, { silent: true, force: true });
        } finally {
          if (mountedRef.current) setManualRefresh(false);
        }
      }
      async function showRun(runId) {
        if (!runId) return;
        selectedRef.current = runId;
        setSelectedRunId(runId);
        setTab('desk');
        await requestState(runId, { silent: true, force: true });
      }
      async function selectRun(runId) {
        if (!runId || manualRefresh) return;
        selectedRef.current = runId;
        setSelectedRunId(runId);
        setTab('desk');
        await requestState(runId, { silent: true, force: true });
      }
      async function handleControl(runId, op) {
        await rpc('control', { runId: runId, op: op });
        const messages = {
          pause: t.toasts.paused, resume: t.toasts.resumed, cancel: t.toasts.cancelled, retry: t.toasts.retried,
        };
        notify(messages[op] || t.toasts.runStarted, 'success');
        await requestState(runId, { silent: true, force: true });
      }
      async function handleDeleteRun(runId) {
        await rpc('deleteRun', { runId: runId });
        notify(t.toasts.deleted, 'success');
        if (selectedRef.current === runId) {
          selectedRef.current = null;
          setSelectedRunId(null);
          await requestState(null, { silent: true, force: true });
        } else {
          await requestState(selectedRef.current, { silent: true, force: true });
        }
      }
      async function handleDeletePlan(planId) {
        await rpc('deletePlan', { planId: planId });
        notify(t.toasts.planDeleted, 'success');
        await requestState(selectedRef.current, { silent: true, force: true });
      }
      async function handleApproveGate(runId, nodeId, comment, options) {
        const checkedItems = options && Array.isArray(options.checkedItems) ? options.checkedItems : undefined;
        await rpc('approveGate', { runId: runId, nodeId: nodeId, comment: comment, ...(checkedItems ? { checkedItems } : {}) });
        notify(t.toasts.approved, 'success');
        await requestState(runId, { silent: true, force: true });
      }
      async function handleRejectGate(runId, nodeId, targetNodeId, comment) {
        await rpc('rejectGate', { runId: runId, nodeId: nodeId, targetNodeId: targetNodeId, comment: comment });
        notify(t.toasts.rejected, 'success');
        await requestState(runId, { silent: true, force: true });
      }
      async function handleReadArtifact(runId, artifactId, signal) {
        return rpc('readArtifact', { runId: runId, artifactId: artifactId }, signal);
      }
      async function handleDiagnostics(runId) {
        const snapshot = await rpc('diagnostics', runId ? { runId } : {});
        const text = JSON.stringify(snapshot, null, 2);
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text);
            notify(t.diagnostics.copied, 'success');
            return { copied: true };
          }
        } catch (_) { /* fall back to a selectable modal */ }
        return { copied: false, text };
      }
      async function handleCreate(payload, start) {
        const plan = await rpc('generatePlan', payload);
        const planId = plan && plan.id;
        if (!planId) throw new Error(t.errors.invalidJson);
        if (!start) {
          notify(t.toasts.planSaved, 'success');
          setTab('desk');
          await requestState(selectedRef.current, { silent: true, force: true });
          return { planId: planId, started: false };
        }
        try {
          const started = await rpc('startRun', { planId: planId });
          const runId = started && (started.id || started.runId || (started.run && started.run.id));
          if (runId) await showRun(runId);
          else {
            setTab('desk');
            await requestState(null, { silent: true, force: true });
          }
          notify(t.toasts.runStarted, 'success');
          return { planId: planId, runId: runId || null, started: true };
        } catch (err) {
          await requestState(selectedRef.current, { silent: true, force: true });
          if (err && typeof err === 'object') err.planId = planId;
          throw err;
        }
      }
      async function handleStartExisting(planId) {
        const started = await rpc('startRun', { planId: planId });
        const runId = started && (started.id || started.runId || (started.run && started.run.id));
        if (runId) await showRun(runId);
        else {
          setTab('desk');
          await requestState(null, { silent: true, force: true });
        }
        notify(t.toasts.runStarted, 'success');
        return { runId: runId || null, started: true };
      }
      function changeSettingsDraft(next) {
        setSettingsDraft(next);
        const server = dataRef.current && dataRef.current.settings;
        const dirty = !server || !sameJson(next, server);
        settingsDirtyRef.current = dirty;
        setSettingsDirty(dirty);
      }
      async function handleSaveSettings(next) {
        const saved = await rpc('saveSettings', { settings: next });
        if (dataRef.current) {
          const updated = Object.assign({}, dataRef.current, { settings: saved });
          dataRef.current = updated;
          setData(updated);
        }
        setSettingsDraft(saved);
        settingsDirtyRef.current = false;
        setSettingsDirty(false);
        notify(t.settings.settingsSaved, 'success');
        void requestState(selectedRef.current, { silent: true, force: true });
        return saved;
      }
      async function handleDetectProviders() {
        const list = await rpc('detectProviders', {});
        if (dataRef.current) {
          const updated = Object.assign({}, dataRef.current, { providers: list });
          dataRef.current = updated;
          setData(updated);
        }
        notify(t.settings.detected, 'success');
        return list;
      }
      async function handleDuplicatePlan(planId) {
        const copy = await rpc('duplicatePlan', { planId: planId });
        notify(extraCopy().draftCopied, 'success');
        await requestState(selectedRef.current, { silent: true, force: true });
        return copy;
      }
      async function handleDuplicateRun(runId) {
        const copy = await rpc('duplicateRun', { runId: runId });
        notify(extraCopy().draftCopied, 'success');
        await requestState(selectedRef.current, { silent: true, force: true });
        return copy;
      }
      async function handleDeliveryOp(runId, op) {
        await rpc(op, { runId: runId });
        notify(extraCopy().deliveryDone, 'success');
        await requestState(runId, { silent: true, force: true });
      }

      useEffect(function () {
        mountedRef.current = true;
        void requestState(null);
        const timer = setInterval(function () {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          if (tabRef.current === 'settings') return;
          const known = dataRef.current;
          if (!known) return;
          const active = (known.runs || []).some((run) => !TERMINAL_STATUSES[run.status]);
          if (!active && tabRef.current !== 'desk') return;
          if (!active && known.run && TERMINAL_STATUSES[known.run.status]) return;
          void requestState(selectedRef.current, { silent: true });
        }, 1500);
        return function () {
          mountedRef.current = false;
          clearInterval(timer);
          seqRef.current += 1;
          if (abortRef.current) {
            try { abortRef.current.abort(); } catch (_) {}
          }
        };
      }, []);
      useEffect(function () {
        if (!toast) return undefined;
        const timer = setTimeout(function () { setToast(null); }, toast.kind === 'error' ? 6500 : 4200);
        return function () { clearTimeout(timer); };
      }, [toast]);

      const header = h('header', { className: 'lf-header' },
        h('div', { className: 'lf-brand' },
          h('div', { className: 'lf-logo', 'aria-hidden': 'true' }, h(Icon, { name: 'loop', size: 27 })),
          h('div', { className: 'lf-brand-text' },
            h('h1', { className: 'lf-title' }, t.brand.title),
            h('p', { className: 'lf-subtitle' }, t.brand.subtitle))),
        h('div', { className: 'lf-header-actions' },
          h('span', { className: 'lf-local-badge' }, h('span', { className: 'lf-run-dot lf-dot-success', 'aria-hidden': 'true' }), t.brand.local),
          h(Button, {
            icon: 'refresh', busy: manualRefresh, disabled: !data || manualRefresh, onClick: manualRefreshState,
            'aria-label': t.brand.refreshAria, title: t.brand.refreshAria,
          }, t.brand.refresh),
          h(Button, { variant: 'primary', icon: 'plus', disabled: !data, onClick: function () { openCreate(null); } }, t.brand.newPlan)));

      const rootStyle = h('style', null, CSS);
      if (!data) {
        return h('div', { className: 'lf-root' }, rootStyle, header,
          h('main', { className: 'lf-content' },
            loading
              ? h('div', { className: 'lf-loading', role: 'status', 'aria-live': 'polite' },
                h('div', { className: 'lf-loading-title' }, h(Spinner, { size: 18 }), h('span', null, t.common.loading)),
                h('div', { className: 'lf-loading-grid' },
                  h('div', { className: 'lf-card lf-skeleton lf-skeleton-side' }),
                  h('div', { className: 'lf-card lf-skeleton lf-skeleton-main' })))
              : h('section', { className: 'lf-card lf-state', role: 'alert' },
                h('div', { className: 'lf-state-icon lf-state-icon-error' }, h(Icon, { name: 'alert', size: 27 })),
                h('h2', null, t.errors.initTitle),
                h('p', null, t.errors.initDesc),
                loadError ? h('div', { className: 'lf-error-detail' }, loadError) : null,
                h(Button, { variant: 'primary', icon: 'refresh', busy: manualRefresh, disabled: manualRefresh, onClick: manualRefreshState }, t.common.retry))));
      }

      const selectedRun = data.run && data.run.id === selectedRunId ? data.run : null;
      const pendingTotal = (data.pendingGates || []).length;
      const tabDefs = [
        { id: 'desk', label: t.tabs.desk, badge: pendingTotal },
        { id: 'inbox', label: t.tabs.inbox || extraCopy().inboxTitle, badge: pendingTotal },
        { id: 'runs', label: t.tabs.runs, badge: 0 },
        { id: 'settings', label: t.tabs.settings, badge: 0 },
      ];
      function onTabKey(event, index) {
        let nextIndex = -1;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabDefs.length;
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabDefs.length) % tabDefs.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = tabDefs.length - 1;
        else return;
        event.preventDefault();
        const next = tabDefs[nextIndex];
        setTab(next.id);
        const el = document.getElementById('lf-tab-' + next.id);
        if (el) el.focus();
      }
      const tabs = h('nav', { className: 'lf-tabs', role: 'tablist', 'aria-label': t.tabs.aria },
        tabDefs.map(function (item, index) {
          const active = tab === item.id;
          return h('button', {
            key: item.id, type: 'button', role: 'tab', id: 'lf-tab-' + item.id, className: 'lf-tab' + (active ? ' is-active' : ''),
            'aria-selected': active, tabIndex: active ? 0 : -1,
            onClick: function () { setTab(item.id); }, onKeyDown: function (event) { onTabKey(event, index); },
          },
            h('span', null, item.label),
            item.badge > 0 ? h('span', {
              className: 'lf-tab-badge', 'aria-label': fmt(t.desk.gateSummary, { n: item.badge }),
            }, String(item.badge)) : null);
        }));

      let panel;
      if (tab === 'runs') {
        panel = h(RunsTable, {
          data: data, onOpen: selectRun, onDeleteRun: handleDeleteRun,
          onDuplicateRun: handleDuplicateRun,
          onCreate: function () { openCreate(null); },
        });
      } else if (tab === 'inbox') {
        panel = h(InboxPanel, {
          data: data,
          onOpenGate: function (runId) { return selectRun(runId); },
          onRefresh: manualRefreshState,
        });
      } else if (tab === 'settings') {
        panel = h(React.Fragment, null,
          h(SettingsPanel, {
            data: data, draft: settingsDraft, dirty: settingsDirty, onChange: changeSettingsDraft,
            onSave: handleSaveSettings, onDetect: handleDetectProviders, onDiagnostics: handleDiagnostics,
          }),
          h(TemplateManager, { data: data, onRefresh: manualRefreshState }));
      } else {
        panel = h(OrchestrationPage, {
          data: data, selectedRunId: selectedRunId, selectedRun: selectedRun, detailLoading: detailLoading,
          onSelectRun: selectRun, onOpenCreate: function () { openCreate(null); },
            onStartExisting: handleStartExisting, onDeletePlan: handleDeletePlan,
          onDuplicatePlan: handleDuplicatePlan, onDuplicateRun: handleDuplicateRun,
          onControl: handleControl, onDeleteRun: handleDeleteRun,
          onApprove: handleApproveGate, onReject: handleRejectGate,
          onReadArtifact: handleReadArtifact, onRefresh: manualRefreshState, onDiagnostics: handleDiagnostics,
          onNotify: function (text, kind) { setToast({ id: Date.now() + Math.random(), text: text, kind: kind || 'success' }); },
          onDeliver: function (runId) { return handleDeliveryOp(runId, 'deliverRun'); },
          onRefreshDelivery: function (runId) { return handleDeliveryOp(runId, 'refreshDelivery'); },
          onCreateIssue: function (runId) { return handleDeliveryOp(runId, 'createDeliveryIssue'); },
        });
      }

      return h('div', { className: 'lf-root' }, rootStyle, header, tabs,
        h('main', {
          className: 'lf-content', id: 'lf-tabpanel-' + tab, role: 'tabpanel', 'aria-labelledby': 'lf-tab-' + tab, tabIndex: -1,
        },
          loadError ? h('div', { className: 'lf-banner lf-banner-error lf-global-alert', role: 'alert' },
            h(Icon, { name: 'alert', size: 17 }),
            h('span', { className: 'lf-grow' }, fmt(t.errors.connectionBanner, { message: loadError })),
            h(Button, { size: 'sm', icon: 'refresh', busy: manualRefresh, disabled: manualRefresh, onClick: manualRefreshState }, t.common.retry)) : null,
          panel),
        createOpen ? h(CreateRunDialog, {
          data: data, settings: data.settings || {}, initialDraft: launchDraft, onCreate: handleCreate, onStartExisting: handleStartExisting,
          onClose: function () { setCreateOpen(false); setLaunchDraft(null); },
        }) : null,
        h(Toast, { toast: toast, onClose: function () { setToast(null); } }));
    }

    const CSS_BASE = `
      .lf-root {
        --lf-bg:var(--dsw-alias-bg-base); --lf-l1:var(--dsw-alias-bg-layer-1); --lf-l2:var(--dsw-alias-bg-layer-2);
        --lf-overlay:var(--dsw-alias-bg-overlay); --lf-b1:var(--dsw-alias-border-l1); --lf-b2:var(--dsw-alias-border-l2);
        --lf-brand:var(--dsw-alias-brand-primary); --lf-text:var(--dsw-alias-label-primary); --lf-muted:var(--dsw-alias-label-secondary);
        --lf-success:var(--dsw-alias-state-success-primary); --lf-warn:var(--dsw-alias-state-warn-primary);
        --lf-error:var(--dsw-alias-state-error-primary); --lf-idle:var(--dsw-alias-state-idle-primary);
        height:100%; width:100%; max-width:1560px; margin:0 auto; padding:0 20px 18px; box-sizing:border-box;
        display:flex; flex-direction:column; overflow:hidden; background:var(--lf-bg); color:var(--lf-text);
        font-family:inherit; font-size:14px; line-height:1.5; text-align:left; -webkit-font-smoothing:antialiased;
      }
      .lf-root *, .lf-root *::before, .lf-root *::after { box-sizing:border-box; }
      .lf-root h1, .lf-root h2, .lf-root h3, .lf-root h4, .lf-root p { margin:0; }
      .lf-root h1, .lf-root h2, .lf-root h3, .lf-root h4 { color:var(--lf-text); font-weight:650; }
      .lf-root button, .lf-root input, .lf-root select, .lf-root textarea { font:inherit; }
      .lf-root button:focus-visible, .lf-root a:focus-visible, .lf-root input:focus-visible,
      .lf-root select:focus-visible, .lf-root textarea:focus-visible, .lf-root summary:focus-visible,
      .lf-root [tabindex]:focus-visible { outline:2px solid var(--lf-brand); outline-offset:2px; }
      .lf-root ::selection { background:color-mix(in srgb, var(--lf-brand) 28%, transparent); }
      .lf-icon { display:block; flex:none; }
      .lf-sr-only { position:absolute !important; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
      .lf-grow { flex:1 1 auto; min-width:0; }
      .lf-muted { color:var(--lf-muted); font-size:12.5px; }
      .lf-break { overflow-wrap:anywhere; word-break:break-word; }
      .lf-nowrap { white-space:nowrap; }
      .lf-mono { font-family:ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace; font-variant-numeric:tabular-nums; }
      .lf-fg-brand { color:var(--lf-brand); } .lf-fg-success { color:var(--lf-success); }
      .lf-fg-warn { color:var(--lf-warn); } .lf-fg-error { color:var(--lf-error); } .lf-fg-idle { color:var(--lf-muted); }
      .lf-spinner { display:block; flex:none; animation:lfSpin .85s linear infinite; }
      @keyframes lfSpin { to { transform:rotate(360deg); } }
      @keyframes lfPulse { 0%,100% { opacity:1; transform:scale(1); } 50% { opacity:.35; transform:scale(.72); } }
      @keyframes lfShimmer { 0% { background-position:100% 0; } 100% { background-position:0 0; } }
      @keyframes lfToastIn { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:none; } }

      .lf-header { flex:none; display:flex; align-items:flex-start; justify-content:space-between; gap:16px; flex-wrap:wrap; padding:18px 2px 14px; }
      .lf-brand { display:flex; align-items:center; gap:12px; min-width:0; }
      .lf-logo { width:44px; height:44px; flex:none; display:grid; place-items:center; border-radius:13px; color:var(--lf-brand);
        background:color-mix(in srgb, var(--lf-brand) 13%, transparent); border:1px solid color-mix(in srgb, var(--lf-brand) 32%, transparent);
        box-shadow:inset 0 1px 0 color-mix(in srgb, var(--lf-text) 12%, transparent); }
      .lf-brand-text { min-width:0; }
      .lf-title { font-size:21px; line-height:1.3; letter-spacing:-.01em; }
      .lf-subtitle { margin-top:3px; font-size:12.5px; color:var(--lf-muted); }
      .lf-header-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .lf-local-badge { display:inline-flex; align-items:center; gap:6px; padding:4px 9px; border-radius:999px; font-size:11.5px; color:var(--lf-muted);
        background:color-mix(in srgb, var(--lf-l2) 70%, transparent); border:1px solid var(--lf-b1); white-space:nowrap; }
      .lf-local-badge .lf-run-dot { margin-top:0; }

      .lf-btn { appearance:none; -webkit-appearance:none; display:inline-flex; align-items:center; justify-content:center; gap:6px; padding:7px 12px;
        border-radius:8px; border:1px solid var(--lf-b1); background:var(--lf-l1); color:var(--lf-text); font-size:13px; font-weight:600; line-height:1.35;
        cursor:pointer; white-space:nowrap; text-decoration:none; transition:background .15s ease, border-color .15s ease, opacity .15s ease; }
      .lf-btn:hover { background:var(--lf-l2); border-color:var(--lf-b2); }
      .lf-btn:active { transform:translateY(1px); }
      .lf-btn:disabled { opacity:.5; cursor:not-allowed; transform:none; }
      .lf-btn-primary { background:var(--lf-brand); border-color:var(--lf-brand); color:var(--lf-bg); }
      .lf-btn-primary:hover { background:color-mix(in srgb, var(--lf-brand) 88%, var(--lf-bg)); border-color:var(--lf-brand); }
      .lf-btn-ghost { background:transparent; border-color:transparent; color:var(--lf-muted); }
      .lf-btn-ghost:hover { background:var(--lf-l2); border-color:transparent; color:var(--lf-text); }
      .lf-btn-ghost:disabled { background:transparent; }
      .lf-btn-warn { color:var(--lf-warn); border-color:color-mix(in srgb, var(--lf-warn) 42%, var(--lf-b1));
        background:color-mix(in srgb, var(--lf-warn) 9%, var(--lf-l1)); }
      .lf-btn-warn:hover { background:color-mix(in srgb, var(--lf-warn) 16%, var(--lf-l1)); border-color:color-mix(in srgb, var(--lf-warn) 55%, var(--lf-b1)); }
      .lf-btn-danger { color:var(--lf-error); border-color:color-mix(in srgb, var(--lf-error) 42%, var(--lf-b1));
        background:color-mix(in srgb, var(--lf-error) 8%, var(--lf-l1)); }
      .lf-btn-danger:hover { background:color-mix(in srgb, var(--lf-error) 15%, var(--lf-l1)); border-color:color-mix(in srgb, var(--lf-error) 55%, var(--lf-b1)); }
      .lf-btn-danger-solid { background:var(--lf-error); border-color:var(--lf-error); color:var(--lf-bg); }
      .lf-btn-danger-solid:hover { background:color-mix(in srgb, var(--lf-error) 88%, var(--lf-bg)); border-color:var(--lf-error); }
      .lf-btn-quiet-danger { color:var(--lf-error); }
      .lf-btn-quiet-danger:hover { color:var(--lf-error); background:color-mix(in srgb, var(--lf-error) 9%, transparent); }
      .lf-btn-sm { padding:4px 8px; border-radius:6px; font-size:12px; gap:4px; }
      .lf-btn-sm.lf-icon-only { width:29px; height:29px; padding:4px; }
      .lf-btn:not(.lf-btn-sm).lf-icon-only { width:34px; height:34px; padding:7px; }
      .lf-btn-label { display:inline-block; }
      .lf-link-btn { appearance:none; background:none; border:0; padding:0; color:var(--lf-brand); font-size:12.5px; line-height:1.4; cursor:pointer;
        text-decoration:underline; text-underline-offset:2px; }
      .lf-link-btn:hover { color:color-mix(in srgb, var(--lf-brand) 78%, var(--lf-text)); }
      .lf-link-btn:disabled { opacity:.5; cursor:not-allowed; }
      .lf-inline-icon-btn { display:inline-flex; align-items:center; gap:3px; text-decoration:none; }

      .lf-tabs { flex:none; display:flex; align-items:center; gap:4px; overflow-x:auto; padding:0 2px; border-bottom:1px solid var(--lf-b1); }
      .lf-tab { appearance:none; background:transparent; border:0; border-bottom:2px solid transparent; margin-bottom:-1px; color:var(--lf-muted);
        padding:9px 12px 10px; display:inline-flex; align-items:center; gap:6px; font-size:13.5px; font-weight:600; white-space:nowrap; cursor:pointer; }
      .lf-tab:hover { color:var(--lf-text); background:color-mix(in srgb, var(--lf-l2) 55%, transparent); }
      .lf-tab.is-active { color:var(--lf-text); border-bottom-color:var(--lf-brand); }
      .lf-tab-badge { min-width:19px; height:19px; padding:0 5px; display:inline-grid; place-items:center; border-radius:999px; font-size:11px; font-weight:700;
        color:var(--lf-warn); background:color-mix(in srgb, var(--lf-warn) 16%, transparent); border:1px solid color-mix(in srgb, var(--lf-warn) 35%, transparent); }
      .lf-content { flex:1 1 auto; min-height:0; overflow-y:auto; overflow-x:hidden; padding:16px 2px 28px; scrollbar-gutter:stable; }
      .lf-global-alert { margin-bottom:12px; }

      .lf-card { background:var(--lf-l1); border:1px solid var(--lf-b1); border-radius:14px; min-width:0;
        box-shadow:0 1px 2px color-mix(in srgb, var(--lf-text) 4%, transparent); }
      .lf-card-pad { padding:14px 16px; }
      .lf-section-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:11px; }
      .lf-section-head h2 { font-size:16px; }
      .lf-section-head h3 { font-size:14px; line-height:1.4; }
      .lf-section-sub { margin-top:2px; color:var(--lf-muted); font-size:12px; }
      .lf-eyebrow { display:flex; align-items:center; gap:5px; color:var(--lf-muted); font-size:11.5px; font-weight:650; margin-bottom:3px; }
      .lf-eyebrow-warn { color:var(--lf-warn); }
      .lf-count-text { color:var(--lf-muted); font-size:11.5px; font-variant-numeric:tabular-nums; }
      .lf-subhead { display:flex; align-items:center; gap:6px; margin-bottom:6px; font-size:12.5px; }

      .lf-pill { display:inline-flex; align-items:center; gap:6px; padding:2px 8px; border-radius:999px; font-size:11.5px; font-weight:650; white-space:nowrap;
        border:1px solid transparent; line-height:1.5; }
      .lf-pill-sm { padding:1px 6px; font-size:10.5px; gap:4px; }
      .lf-dot { width:7px; height:7px; border-radius:50%; background:currentColor; flex:none; }
      .lf-pill-sm .lf-dot { width:5px; height:5px; }
      .lf-dot-running { animation:lfPulse 1.5s ease-in-out infinite; }
      .lf-pill-brand { color:var(--lf-brand); background:color-mix(in srgb, var(--lf-brand) 11%, transparent); border-color:color-mix(in srgb, var(--lf-brand) 28%, transparent); }
      .lf-pill-success { color:var(--lf-success); background:color-mix(in srgb, var(--lf-success) 11%, transparent); border-color:color-mix(in srgb, var(--lf-success) 30%, transparent); }
      .lf-pill-warn { color:var(--lf-warn); background:color-mix(in srgb, var(--lf-warn) 12%, transparent); border-color:color-mix(in srgb, var(--lf-warn) 34%, transparent); }
      .lf-pill-error { color:var(--lf-error); background:color-mix(in srgb, var(--lf-error) 10%, transparent); border-color:color-mix(in srgb, var(--lf-error) 32%, transparent); }
      .lf-pill-idle { color:var(--lf-muted); background:var(--lf-l2); border-color:var(--lf-b1); }
      .lf-run-dot { width:9px; height:9px; border-radius:50%; flex:none; background:var(--lf-idle); margin-top:5px; }
      .lf-dot-brand { background:var(--lf-brand); } .lf-dot-success { background:var(--lf-success); }
      .lf-dot-warn { background:var(--lf-warn); } .lf-dot-error { background:var(--lf-error); } .lf-dot-idle { background:var(--lf-idle); }
      .lf-tag { display:inline-flex; align-items:center; padding:1px 6px; border-radius:5px; border:1px solid var(--lf-b1); font-size:10.5px; font-weight:650; white-space:nowrap; }
      .lf-tag-success { color:var(--lf-success); border-color:color-mix(in srgb, var(--lf-success) 30%, var(--lf-b1)); background:color-mix(in srgb, var(--lf-success) 7%, transparent); }
      .lf-tag-warn { color:var(--lf-warn); border-color:color-mix(in srgb, var(--lf-warn) 35%, var(--lf-b1)); background:color-mix(in srgb, var(--lf-warn) 7%, transparent); }
      .lf-tag-idle { color:var(--lf-muted); background:var(--lf-l2); }
      .lf-mini-tag { display:inline-flex; align-items:center; padding:1px 5px; border-radius:4px; background:var(--lf-l2); color:var(--lf-muted);
        font-size:10.5px; white-space:nowrap; max-width:100%; overflow:hidden; text-overflow:ellipsis; }
      .lf-mini-tag-warn { color:var(--lf-warn); background:color-mix(in srgb, var(--lf-warn) 11%, transparent); }
      .lf-kind-badge { display:inline-flex; align-items:center; padding:1px 5px; border-radius:4px; background:var(--lf-l2); color:var(--lf-muted);
        border:1px solid var(--lf-b1); font-size:10.5px; font-weight:650; white-space:nowrap; }
      .lf-kind-final { color:var(--lf-brand); background:color-mix(in srgb, var(--lf-brand) 11%, transparent); border-color:color-mix(in srgb, var(--lf-brand) 28%, transparent); }

      .lf-banner { display:flex; align-items:flex-start; gap:8px; padding:9px 11px; border-radius:9px; border:1px solid var(--lf-b1);
        font-size:12.5px; line-height:1.5; overflow-wrap:anywhere; }
      .lf-banner > .lf-icon { margin-top:2px; }
      .lf-banner-error { color:var(--lf-error); background:color-mix(in srgb, var(--lf-error) 8%, var(--lf-l1)); border-color:color-mix(in srgb, var(--lf-error) 36%, var(--lf-b1)); }
      .lf-banner-warn { color:var(--lf-warn); background:color-mix(in srgb, var(--lf-warn) 8%, var(--lf-l1)); border-color:color-mix(in srgb, var(--lf-warn) 36%, var(--lf-b1)); }
      .lf-banner-info { color:var(--lf-text); background:color-mix(in srgb, var(--lf-brand) 7%, var(--lf-l1)); border-color:color-mix(in srgb, var(--lf-brand) 28%, var(--lf-b1)); }
      .lf-banner-info > .lf-icon { color:var(--lf-brand); }
      .lf-field { display:flex; flex-direction:column; gap:5px; min-width:0; }
      .lf-fieldset { border:0; padding:0; margin:0; min-width:0; }
      .lf-fieldset legend { padding:0; margin-bottom:5px; }
      .lf-label-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .lf-label { display:inline-block; font-size:12.5px; font-weight:650; color:var(--lf-text); }
      .lf-input, .lf-textarea, .lf-select { width:100%; background:var(--lf-bg); color:var(--lf-text); border:1px solid var(--lf-b1); border-radius:8px;
        padding:8px 10px; font-size:13px; line-height:1.5; transition:border-color .15s ease; }
      .lf-input:hover:not(:disabled), .lf-textarea:hover:not(:disabled), .lf-select:hover:not(:disabled) { border-color:var(--lf-b2); }
      .lf-input:focus-visible, .lf-textarea:focus-visible, .lf-select:focus-visible { border-color:var(--lf-brand); outline:2px solid color-mix(in srgb, var(--lf-brand) 45%, transparent); outline-offset:1px; }
      .lf-input:disabled, .lf-textarea:disabled, .lf-select:disabled { opacity:.55; cursor:not-allowed; }
      .lf-input::placeholder, .lf-textarea::placeholder { color:var(--lf-muted); opacity:.78; }
      .lf-input[aria-invalid="true"], .lf-textarea[aria-invalid="true"], .lf-select[aria-invalid="true"] { border-color:var(--lf-error); }
      .lf-textarea { resize:vertical; min-height:96px; line-height:1.55; }
      .lf-select { appearance:auto; }
      .lf-hint { color:var(--lf-muted); font-size:11.5px; line-height:1.45; }
      .lf-field-error { color:var(--lf-error); font-size:12px; line-height:1.45; margin:0; }
      .lf-hint-row { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .lf-char-count { color:var(--lf-muted); font-size:11px; font-variant-numeric:tabular-nums; white-space:nowrap; }
      .lf-path { display:inline-block; max-width:100%; padding:2px 5px; border-radius:5px; background:var(--lf-bg); border:1px solid var(--lf-b1);
        font-family:ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace; font-size:11.5px; line-height:1.45; overflow-wrap:anywhere; word-break:break-word; }
      .lf-code-inline { font-family:ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace; font-size:11.5px; overflow-wrap:anywhere; }

      .lf-state { padding:40px 24px; display:flex; flex-direction:column; align-items:center; gap:11px; text-align:center; }
      .lf-state h2, .lf-state h3 { font-size:19px; }
      .lf-state p { color:var(--lf-muted); max-width:560px; font-size:13px; overflow-wrap:anywhere; }
      .lf-state-compact { padding:30px 20px; }
      .lf-state-compact h3 { font-size:16px; }
      .lf-state-icon { width:54px; height:54px; display:grid; place-items:center; border-radius:16px; color:var(--lf-brand);
        background:color-mix(in srgb, var(--lf-brand) 12%, transparent); border:1px solid color-mix(in srgb, var(--lf-brand) 25%, transparent); }
      .lf-state-icon-error { color:var(--lf-error); background:color-mix(in srgb, var(--lf-error) 10%, transparent); border-color:color-mix(in srgb, var(--lf-error) 30%, transparent); }
      .lf-error-detail { color:var(--lf-error); font-size:12.5px; max-width:640px; overflow-wrap:anywhere; padding:8px 10px; border-radius:8px;
        background:color-mix(in srgb, var(--lf-error) 7%, transparent); border:1px solid color-mix(in srgb, var(--lf-error) 28%, transparent); }
      .lf-empty { padding:44px 28px; display:flex; flex-direction:column; align-items:center; gap:12px; text-align:center; }
      .lf-empty-icon { width:64px; height:64px; display:grid; place-items:center; border-radius:20px; color:var(--lf-brand);
        background:color-mix(in srgb, var(--lf-brand) 12%, transparent); border:1px solid color-mix(in srgb, var(--lf-brand) 28%, transparent); }
      .lf-empty h2 { font-size:24px; letter-spacing:-.015em; }
      .lf-empty-desc { max-width:620px; color:var(--lf-muted); font-size:13.5px; }
      .lf-flow { display:flex; align-items:center; justify-content:center; gap:7px; flex-wrap:wrap; margin:8px 0 2px; }
      .lf-flow-step { display:inline-flex; align-items:center; gap:6px; padding:8px 11px; border-radius:9px; background:var(--lf-l2); border:1px solid var(--lf-b1);
        color:var(--lf-text); font-size:12.5px; font-weight:600; }
      .lf-flow-step .lf-icon { color:var(--lf-brand); }
      .lf-flow-arrow { color:var(--lf-muted); display:inline-flex; }
      .lf-empty-hint { display:inline-flex; align-items:center; gap:6px; color:var(--lf-muted); font-size:12px; }
      .lf-empty-inline { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; padding:20px 12px; text-align:center; color:var(--lf-muted); font-size:12.5px; }
      .lf-empty-inline-small { padding:14px 8px; }
      .lf-empty-inline .lf-icon { color:var(--lf-muted); opacity:.8; }

      .lf-loading { display:flex; flex-direction:column; gap:12px; }
      .lf-loading-title { display:flex; align-items:center; gap:8px; color:var(--lf-muted); font-size:13px; }
      .lf-loading-grid { display:grid; grid-template-columns:minmax(230px, 290px) minmax(0, 1fr); gap:16px; }
      .lf-skeleton { border-radius:12px; background:linear-gradient(100deg, var(--lf-l2) 25%, var(--lf-l1) 42%, var(--lf-l2) 60%);
        background-size:300% 100%; animation:lfShimmer 1.5s linear infinite; border:0; }
      .lf-skeleton-side { height:260px; } .lf-skeleton-main { height:420px; }
      .lf-skeleton-line { height:18px; width:100%; border-radius:6px; margin-top:4px; }
      .lf-skeleton-short { width:56%; }
      .lf-detail-loading { padding:18px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; color:var(--lf-muted); font-size:13px; min-height:140px; text-align:center; }
    `;

    const CSS_LAYOUT = `
      .lf-desk-empty { display:flex; flex-direction:column; gap:14px; }
      .lf-saved { margin-bottom:14px; padding:13px 15px; display:flex; flex-direction:column; gap:10px; }
      .lf-saved-head { display:flex; align-items:center; justify-content:space-between; gap:10px; }
      .lf-saved-heading { display:flex; align-items:baseline; gap:9px; flex-wrap:wrap; }
      .lf-saved-heading h2 { font-size:14px; }
      .lf-saved-list { display:flex; flex-direction:column; gap:7px; }
      .lf-saved-item { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;
        padding:9px 11px; border:1px solid var(--lf-b1); border-radius:10px; background:var(--lf-l2); }
      .lf-saved-main { min-width:0; flex:1 1 240px; display:flex; flex-direction:column; gap:2px; }
      .lf-saved-name { font-size:13px; font-weight:650; color:var(--lf-text); overflow-wrap:anywhere; }
      .lf-saved-meta { font-size:11.5px; color:var(--lf-muted); overflow-wrap:anywhere; }
      .lf-saved-path { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; }
      .lf-saved-actions { display:flex; align-items:center; justify-content:flex-end; gap:6px; flex-wrap:wrap; }
      .lf-saved-confirm { font-size:12px; color:var(--lf-warn); margin-right:2px; }
      .lf-desk { display:grid; grid-template-columns:minmax(250px, 300px) minmax(0, 1fr); gap:16px; align-items:start; }
      .lf-queue { padding:12px 10px 10px; position:sticky; top:0; }
      .lf-queue-head { display:flex; align-items:baseline; justify-content:space-between; gap:8px; padding:2px 5px 9px; }
      .lf-queue-head h2 { font-size:14px; }
      .lf-queue-list { display:flex; flex-direction:column; gap:3px; }
      .lf-queue-item { width:100%; display:flex; align-items:flex-start; gap:9px; padding:9px 9px; margin:0; text-align:left; color:inherit;
        background:transparent; border:1px solid transparent; border-radius:10px; cursor:pointer; transition:background .15s ease, border-color .15s ease; }
      .lf-queue-item:hover { background:var(--lf-l2); }
      .lf-queue-item.is-selected { background:color-mix(in srgb, var(--lf-brand) 9%, transparent); border-color:color-mix(in srgb, var(--lf-brand) 34%, transparent); }
      .lf-queue-item .lf-run-dot { margin-top:6px; }
      .lf-queue-main { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:4px; }
      .lf-queue-title { font-size:13px; font-weight:650; line-height:1.4; color:var(--lf-text); overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow-wrap:anywhere; }
      .lf-queue-meta { display:flex; align-items:center; gap:5px; flex-wrap:wrap; color:var(--lf-muted); font-size:11.5px; line-height:1.4; }
      .lf-queue-meta time { font-variant-numeric:tabular-nums; }
      .lf-sep { opacity:.6; }
      .lf-queue-progress { height:3px; border-radius:999px; background:var(--lf-l2); overflow:hidden; display:block; }
      .lf-queue-progress-bar { display:block; height:100%; border-radius:inherit; background:color-mix(in srgb, var(--lf-brand) 72%, transparent); transition:width .3s ease; }
      .lf-queue-pending { display:inline-flex; align-items:center; gap:4px; color:var(--lf-warn); font-size:11.5px; font-weight:650; }
      .lf-queue-foot { display:flex; align-items:center; gap:6px; margin-top:9px; padding:9px 5px 2px; border-top:1px solid var(--lf-b1); color:var(--lf-muted); font-size:11px; line-height:1.45; }
      .lf-detail { min-width:0; display:flex; flex-direction:column; gap:14px; }
      .lf-run-head { padding:16px 18px; display:flex; flex-direction:column; gap:12px; }
      .lf-run-head-top { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; }
      .lf-run-heading { min-width:0; flex:1 1 260px; }
      .lf-run-title-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .lf-run-title-row h2 { font-size:19px; line-height:1.35; letter-spacing:-.01em; overflow-wrap:anywhere; }
      .lf-run-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .lf-gate-alert { display:flex; align-items:center; gap:7px; padding:8px 11px; border-radius:9px; color:var(--lf-warn); font-size:12.5px;
        background:color-mix(in srgb, var(--lf-warn) 10%, transparent); border:1px solid color-mix(in srgb, var(--lf-warn) 34%, var(--lf-b1)); }
      .lf-goal { padding:10px 12px; border-radius:10px; background:var(--lf-l2); border:1px solid var(--lf-b1); min-width:0; }
      .lf-goal-text { margin-top:3px; font-size:13.5px; white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.6; }
      .lf-kv-label { display:block; color:var(--lf-muted); font-size:11px; font-weight:600; line-height:1.45; }
      .lf-kv-value { display:block; margin-top:2px; font-size:12.5px; line-height:1.5; overflow-wrap:anywhere; }
      .lf-meta-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(175px, 1fr)); gap:9px 14px; }
      .lf-meta { min-width:0; }
      .lf-meta-value { margin-top:2px; font-size:12.5px; line-height:1.5; overflow-wrap:anywhere; }
      .lf-progress-row { display:flex; align-items:center; gap:10px; }
      .lf-progress { flex:1 1 auto; height:8px; min-width:40px; border-radius:999px; overflow:hidden; background:var(--lf-l2); border:1px solid var(--lf-b1); }
      .lf-progress-bar { display:block; height:100%; border-radius:inherit; background:var(--lf-brand); transition:width .3s ease; }
      .lf-progress-text { display:inline-flex; align-items:center; gap:5px; white-space:nowrap; color:var(--lf-muted); font-size:12px; font-variant-numeric:tabular-nums; }
      .lf-progress-dot { opacity:.5; }
      .lf-progress-mini { height:5px; flex:none; width:100%; display:block; }
      .lf-confirm { display:flex; align-items:flex-start; gap:9px; flex-wrap:wrap; padding:10px 11px; border-radius:10px;
        color:var(--lf-error); background:color-mix(in srgb, var(--lf-error) 7%, var(--lf-l1)); border:1px solid color-mix(in srgb, var(--lf-error) 32%, var(--lf-b1)); }
      .lf-confirm-icon { margin-top:1px; }
      .lf-confirm-text { flex:1 1 240px; min-width:0; font-size:12.5px; line-height:1.5; }
      .lf-confirm-text p { margin-top:2px; color:var(--lf-text); overflow-wrap:anywhere; }
      .lf-confirm-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .lf-detail-grid { display:grid; grid-template-columns:minmax(0, 1.55fr) minmax(280px, .85fr); gap:14px; align-items:start; }
      .lf-col { min-width:0; display:flex; flex-direction:column; gap:14px; }

      .lf-approval { padding:16px 18px; display:flex; flex-direction:column; gap:11px; border-radius:14px;
        background:color-mix(in srgb, var(--lf-warn) 8%, var(--lf-l1)); border:1px solid color-mix(in srgb, var(--lf-warn) 46%, var(--lf-b1));
        box-shadow:0 6px 24px color-mix(in srgb, var(--lf-warn) 10%, transparent); }
      .lf-approval-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .lf-approval-heading { display:flex; align-items:flex-start; gap:10px; min-width:0; }
      .lf-approval-heading h3 { font-size:16px; line-height:1.4; overflow-wrap:anywhere; }
      .lf-approval-icon { width:35px; height:35px; flex:none; display:grid; place-items:center; border-radius:10px; color:var(--lf-warn);
        background:color-mix(in srgb, var(--lf-warn) 15%, transparent); border:1px solid color-mix(in srgb, var(--lf-warn) 35%, transparent); }
      .lf-approval-note { display:flex; align-items:center; gap:7px; padding:7px 10px; border-radius:8px; font-size:12.5px; font-weight:650; color:var(--lf-text);
        background:color-mix(in srgb, var(--lf-warn) 14%, transparent); border:1px dashed color-mix(in srgb, var(--lf-warn) 45%, transparent); }
      .lf-approval-note .lf-icon { color:var(--lf-warn); }
      .lf-approval-instructions { font-size:13px; line-height:1.6; white-space:pre-wrap; overflow-wrap:anywhere; }
      .lf-upstream { display:flex; flex-direction:column; gap:5px; }
      .lf-upstream-label { font-size:11.5px; font-weight:650; color:var(--lf-muted); }
      .lf-upstream-list { display:flex; flex-wrap:wrap; gap:5px; }
      .lf-upstream-chip { display:inline-flex; align-items:center; gap:4px; padding:3px 7px; border-radius:6px; font-size:11.5px;
        background:color-mix(in srgb, var(--lf-bg) 72%, transparent); border:1px solid var(--lf-b1); color:var(--lf-muted); }
      .lf-gate-checklist { padding:9px 10px; border-radius:9px; background:color-mix(in srgb, var(--lf-warn) 8%, var(--lf-l1)); border:1px solid color-mix(in srgb, var(--lf-warn) 28%, var(--lf-b1)); }
      .lf-gate-checklist-list { margin:0; padding-left:18px; display:flex; flex-direction:column; gap:3px; font-size:12.5px; color:var(--lf-text); }
      .lf-reject-panel { display:flex; flex-direction:column; gap:10px; padding:11px 12px; border-radius:10px; background:var(--lf-bg); border:1px solid var(--lf-b1); }
      .lf-reject-panel .lf-approval-actions { justify-content:flex-start; }
      .lf-approval-actions { display:flex; align-items:center; justify-content:flex-end; gap:8px; flex-wrap:wrap; }
      .lf-gate-comment { min-height:82px; }

      .lf-dag-scroll { overflow-x:auto; padding:3px 2px 8px; margin:0 -2px; }
      .lf-dag { display:flex; align-items:stretch; gap:6px; min-width:max-content; }
      .lf-dag-col { display:flex; flex-direction:column; gap:7px; padding:8px; min-width:170px; border-radius:11px;
        border:1px solid var(--lf-b1); background:color-mix(in srgb, var(--lf-l2) 65%, transparent); }
      .lf-dag-col.is-parallel { border-color:color-mix(in srgb, var(--lf-brand) 30%, var(--lf-b1));
        background:color-mix(in srgb, var(--lf-brand) 5%, var(--lf-l2)); }
      .lf-dag-col-head { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:0 2px; white-space:nowrap;
        font-size:11px; font-weight:650; color:var(--lf-muted); }
      .lf-parallel-tag { padding:1px 6px; border-radius:999px; color:var(--lf-brand); background:color-mix(in srgb, var(--lf-brand) 13%, transparent); font-size:10.5px; }
      .lf-dag-col-nodes { display:flex; align-items:stretch; gap:8px; }
      .lf-node-card { flex:1 1 0; min-width:176px; max-width:238px; display:flex; flex-direction:column; gap:7px; padding:9px 10px; text-align:left;
        color:var(--lf-text); background:var(--lf-l1); border:1px solid var(--lf-b2); border-radius:10px; cursor:pointer; position:relative;
        transition:border-color .15s ease, background .15s ease, box-shadow .15s ease; }
      .lf-dag-col-nodes.is-parallel .lf-node-card { min-width:196px; }
      .lf-node-card:hover { background:var(--lf-l2); border-color:var(--lf-b1); }
      .lf-node-card.is-selected { border-color:var(--lf-brand); background:color-mix(in srgb, var(--lf-brand) 5%, var(--lf-l1));
        box-shadow:0 0 0 2px color-mix(in srgb, var(--lf-brand) 28%, transparent); }
      .lf-node-card.is-gate { border-style:dashed; }
      .lf-node-card.is-gate.is-selected { border-style:solid; }
      .lf-node-top { display:flex; align-items:flex-start; gap:7px; }
      .lf-node-index { width:22px; height:22px; flex:none; display:grid; place-items:center; border-radius:7px; background:var(--lf-l2);
        border:1px solid var(--lf-b1); color:var(--lf-muted); font-size:10.5px; font-weight:700; font-variant-numeric:tabular-nums; }
      .lf-node-title { flex:1 1 auto; min-width:0; font-size:12.5px; font-weight:650; line-height:1.4; overflow-wrap:anywhere; }
      .lf-node-type-icon { color:var(--lf-muted); margin-top:2px; }
      .lf-node-card.is-gate .lf-node-type-icon { color:var(--lf-warn); }
      .lf-node-role { display:flex; align-items:center; gap:5px; flex-wrap:wrap; color:var(--lf-muted); font-size:11px; line-height:1.4; }
      .lf-node-type-tag { padding:0 4px; border-radius:4px; background:var(--lf-l2); font-size:10px; }
      .lf-node-foot { display:flex; align-items:center; gap:4px; flex-wrap:wrap; margin-top:auto; padding-top:6px; border-top:1px dashed var(--lf-b1); }
      .lf-dag-connector { display:flex; align-items:center; justify-content:center; flex:none; width:18px; color:var(--lf-muted); opacity:.8; }

      .lf-node-detail { padding:14px 16px; display:flex; flex-direction:column; gap:11px; }
      .lf-node-detail .lf-section-head { margin-bottom:0; }
      .lf-node-detail h3 { font-size:16px; overflow-wrap:anywhere; }
      .lf-node-empty { display:flex; flex-direction:column; align-items:center; text-align:center; gap:8px; padding:22px 12px; }
      .lf-node-empty-icon { width:48px; height:48px; display:grid; place-items:center; border-radius:14px; color:var(--lf-muted); background:var(--lf-l2); border:1px solid var(--lf-b1); }
      .lf-node-empty h3 { font-size:15px; }
      .lf-node-empty p { color:var(--lf-muted); font-size:12.5px; max-width:440px; }
      .lf-kv-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:8px 12px; }
      .lf-kv { min-width:0; padding:7px 9px; border-radius:8px; background:color-mix(in srgb, var(--lf-l2) 62%, transparent); border:1px solid var(--lf-b1); }
      .lf-kv-wide { grid-column:1 / -1; }
      .lf-kv-value { white-space:pre-wrap; overflow-wrap:anywhere; }
      .lf-gate-result { display:flex; flex-direction:column; gap:8px; padding:10px 11px; border-radius:10px;
        background:color-mix(in srgb, var(--lf-warn) 6%, var(--lf-bg)); border:1px solid color-mix(in srgb, var(--lf-warn) 30%, var(--lf-b1)); }
      .lf-gate-result-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; font-size:12.5px; }
      .lf-gate-result .lf-kv { background:color-mix(in srgb, var(--lf-l1) 76%, transparent); }
      .lf-error-card { display:flex; flex-direction:column; gap:6px; padding:10px 11px; border-radius:10px; color:var(--lf-error); font-size:12.5px;
        background:color-mix(in srgb, var(--lf-error) 7%, var(--lf-bg)); border:1px solid color-mix(in srgb, var(--lf-error) 36%, var(--lf-b1)); }
      .lf-error-card-head { display:flex; align-items:center; gap:6px; }
      .lf-error-card pre { margin:0; padding:0; border:0; background:transparent; color:inherit; font:inherit; white-space:pre-wrap; overflow-wrap:anywhere; max-height:230px; overflow:auto; }
      .lf-error-note { display:flex; align-items:center; gap:5px; color:var(--lf-muted); font-size:11.5px; }
      .lf-feedback-card { display:flex; flex-direction:column; gap:7px; padding:10px 11px; border-radius:10px;
        background:color-mix(in srgb, var(--lf-warn) 7%, var(--lf-bg)); border:1px solid color-mix(in srgb, var(--lf-warn) 34%, var(--lf-b1)); }
      .lf-feedback-head { display:flex; align-items:center; gap:6px; color:var(--lf-warn); font-size:12.5px; }
      .lf-feedback-item { padding-left:2px; font-size:12.5px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; }
      .lf-feedback-meta { color:var(--lf-muted); font-size:11.5px; margin-bottom:2px; }
      .lf-details { border:1px solid var(--lf-b1); border-radius:9px; background:var(--lf-bg); overflow:hidden; }
      .lf-details summary { list-style-position:inside; cursor:pointer; padding:8px 10px; font-size:12.5px; font-weight:650; color:var(--lf-text); user-select:none; }
      .lf-details summary:hover { background:var(--lf-l2); }
      .lf-details-extra { color:var(--lf-muted); font-weight:500; }
      .lf-details-body { padding:0 10px 10px; }
      .lf-details-error { border-color:color-mix(in srgb, var(--lf-error) 32%, var(--lf-b1)); }
      .lf-details-error summary { color:var(--lf-error); }
      .lf-pre { margin:0; padding:10px 11px; border-radius:8px; border:1px solid var(--lf-b1); background:var(--lf-bg); color:var(--lf-text);
        font-family:ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace; font-size:12px; line-height:1.6;
        white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word; max-height:340px; overflow:auto; tab-size:2; }
      .lf-pre-error { color:var(--lf-error); border-color:color-mix(in srgb, var(--lf-error) 26%, var(--lf-b1)); }
      .lf-output-block { display:flex; flex-direction:column; }
      .lf-output-empty { padding:9px 10px; border-radius:8px; border:1px dashed var(--lf-b1); color:var(--lf-muted); font-size:12px; background:color-mix(in srgb, var(--lf-l2) 45%, transparent); }
      .lf-node-artifacts { display:flex; flex-direction:column; gap:6px; }
      .lf-node-artifact { display:flex; align-items:center; gap:8px; padding:7px 8px; border-radius:8px; border:1px solid var(--lf-b1); background:var(--lf-bg); }
      .lf-node-artifact > .lf-icon { color:var(--lf-muted); }
      .lf-node-artifact-main { flex:1 1 auto; min-width:0; }
      .lf-node-artifact-name { font-size:12px; font-weight:650; overflow-wrap:anywhere; }

      .lf-artifacts { display:flex; flex-direction:column; gap:11px; }
      .lf-artifact-group { display:flex; flex-direction:column; gap:5px; }
      .lf-artifact-group-title { display:flex; align-items:center; gap:5px; color:var(--lf-muted); font-size:10.5px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; }
      .lf-artifact-item { display:flex; flex-direction:column; gap:6px; padding:8px 9px; border-radius:9px; border:1px solid var(--lf-b1); background:var(--lf-bg); min-width:0; }
      .lf-artifact-final { border-color:color-mix(in srgb, var(--lf-brand) 42%, var(--lf-b1)); background:color-mix(in srgb, var(--lf-brand) 6%, var(--lf-bg)); }
      .lf-artifact-top { display:flex; align-items:flex-start; gap:6px; min-width:0; }
      .lf-artifact-top > .lf-icon { margin-top:2px; color:var(--lf-muted); }
      .lf-artifact-name { flex:1 1 auto; min-width:0; font-size:12.5px; font-weight:650; line-height:1.45; overflow-wrap:anywhere; }
      .lf-artifact-meta { display:flex; align-items:center; gap:5px; flex-wrap:wrap; color:var(--lf-muted); font-size:11px; line-height:1.45; }
      .lf-artifact-node { display:inline-flex; align-items:center; gap:3px; min-width:0; max-width:100%; }
      .lf-artifact-node span { overflow-wrap:anywhere; }
      .lf-artifact-mime { overflow-wrap:anywhere; }
      .lf-artifact-actions { display:flex; align-items:center; justify-content:flex-end; gap:5px; flex-wrap:wrap; }

      .lf-timeline-head { margin-bottom:6px; }
      .lf-timeline-limit { margin:0 0 3px; }
      .lf-timeline-list { list-style:none; margin:0; padding:0; }
      .lf-event { display:flex; align-items:flex-start; gap:7px; padding:7px 0; border-bottom:1px dashed var(--lf-b1); font-size:12px; }
      .lf-event:last-child { border-bottom:0; padding-bottom:2px; }
      .lf-event-time { flex:none; width:58px; padding-top:1px; color:var(--lf-muted); font-size:11px; font-variant-numeric:tabular-nums; white-space:nowrap; }
      .lf-event-icon { flex:none; margin-top:2px; }
      .lf-event-body { flex:1 1 auto; min-width:0; }
      .lf-event-kind { color:var(--lf-muted); font-size:10.5px; font-weight:650; line-height:1.45; }
      .lf-event-node { font-weight:500; }
      .lf-event-message { margin-top:1px; line-height:1.5; overflow-wrap:anywhere; word-break:break-word; }

      .lf-runs { padding:16px 18px; }
      .lf-table-wrap { width:100%; overflow-x:auto; }
      .lf-table { width:100%; min-width:890px; border-collapse:collapse; font-size:12.5px; }
      .lf-table th { padding:8px 8px; text-align:left; color:var(--lf-muted); font-size:11px; font-weight:650; white-space:nowrap; border-bottom:1px solid var(--lf-b1); }
      .lf-table td { padding:10px 8px; vertical-align:middle; border-bottom:1px solid var(--lf-b1); }
      .lf-table tbody tr:last-child td { border-bottom:0; }
      .lf-table tbody tr:hover td { background:color-mix(in srgb, var(--lf-l2) 40%, transparent); }
      .lf-table .lf-col-title { min-width:190px; max-width:330px; }
      .lf-run-link { appearance:none; background:none; border:0; padding:0; margin:0; color:var(--lf-brand); font:inherit; font-weight:650; text-align:left; cursor:pointer; line-height:1.5; overflow-wrap:anywhere; }
      .lf-run-link:hover { text-decoration:underline; text-underline-offset:2px; }
      .lf-row-pending { display:inline-flex; align-items:center; gap:4px; margin-top:3px; color:var(--lf-warn); font-size:11px; font-weight:650; }
      .lf-table-progress { display:flex; flex-direction:column; gap:4px; min-width:78px; }
      .lf-table-progress-text { font-size:11.5px; color:var(--lf-muted); white-space:nowrap; font-variant-numeric:tabular-nums; }
      .lf-provider-chips { display:flex; flex-wrap:wrap; gap:4px; }
      .lf-provider-chip { display:inline-flex; padding:1px 5px; border-radius:4px; background:var(--lf-l2); border:1px solid var(--lf-b1); color:var(--lf-muted); font-size:10.5px; white-space:nowrap; }
      .lf-row-actions { display:flex; align-items:center; gap:4px; white-space:nowrap; }
      .lf-confirm-row td { padding:2px 8px 10px; background:transparent; }
      .lf-confirm-row:hover td { background:transparent; }

      .lf-settings { display:flex; flex-direction:column; gap:14px; }
      .lf-settings-intro { padding:2px 4px 0; }
      .lf-settings-intro h2 { font-size:20px; letter-spacing:-.01em; }
      .lf-settings-intro p { margin-top:3px; color:var(--lf-muted); font-size:12.5px; }
      .lf-settings-section { padding:16px 18px; }
      .lf-settings-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px 14px; }
      .lf-switch-list { display:flex; flex-direction:column; margin-top:14px; border-top:1px solid var(--lf-b1); }
      .lf-switch-row { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; padding:11px 0; cursor:pointer; border-top:1px solid var(--lf-b1); }
      .lf-switch-list > .lf-switch-row:first-child { border-top:0; }
      .lf-switch-group > .lf-switch-row { border-top:1px solid var(--lf-b1); }
      .lf-switch-row.is-disabled { opacity:.6; cursor:not-allowed; }
      .lf-switch-text { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1 1 auto; }
      .lf-switch-label { font-size:13px; font-weight:650; line-height:1.45; color:var(--lf-text); }
      .lf-switch-desc { font-size:12px; line-height:1.5; color:var(--lf-muted); }
      .lf-switch-control { flex:none; display:inline-flex; margin-top:1px; }
      .lf-switch-input { position:absolute; width:1px; height:1px; opacity:0; pointer-events:none; }
      .lf-switch-track { position:relative; display:block; width:38px; height:22px; border-radius:999px; background:var(--lf-idle); border:1px solid var(--lf-b1);
        box-shadow:inset 0 1px 2px color-mix(in srgb, var(--lf-bg) 25%, transparent); transition:background .15s ease, border-color .15s ease; }
      .lf-switch-thumb { position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:var(--lf-l1);
        box-shadow:0 1px 2px color-mix(in srgb, var(--lf-bg) 34%, transparent); transition:transform .15s ease; }
      .lf-switch-input:checked + .lf-switch-track { background:var(--lf-brand); border-color:var(--lf-brand); }
      .lf-switch-input:checked + .lf-switch-track .lf-switch-thumb { transform:translateX(16px); }
      .lf-switch-input:focus-visible + .lf-switch-track { outline:2px solid var(--lf-brand); outline-offset:2px; }
      .lf-risk-note { display:flex; align-items:flex-start; gap:6px; padding:7px 9px; border-radius:7px; color:var(--lf-warn); font-size:11.5px; line-height:1.5;
        background:color-mix(in srgb, var(--lf-warn) 8%, transparent); border:1px solid color-mix(in srgb, var(--lf-warn) 30%, var(--lf-b1)); }
      .lf-risk-note .lf-icon { margin-top:2px; }
      .lf-switch-group { padding-bottom:4px; }
      .lf-switch-group > .lf-risk-note { margin:0 0 10px 0; }
      .lf-note-box { display:flex; align-items:flex-start; gap:8px; margin-top:12px; padding:9px 11px; border-radius:9px; background:color-mix(in srgb, var(--lf-l2) 58%, transparent); border:1px solid var(--lf-b1); color:var(--lf-muted); }
      .lf-note-box .lf-icon { margin-top:2px; }
      .lf-note-label { font-size:11px; font-weight:650; margin-bottom:2px; }
      .lf-mock-card { display:flex; align-items:flex-start; gap:9px; padding:10px 11px; margin-bottom:12px; border-radius:10px;
        background:color-mix(in srgb, var(--lf-success) 6%, var(--lf-bg)); border:1px solid color-mix(in srgb, var(--lf-success) 28%, var(--lf-b1)); }
      .lf-mock-icon { width:33px; height:33px; flex:none; display:grid; place-items:center; border-radius:9px; color:var(--lf-success); background:color-mix(in srgb, var(--lf-success) 12%, transparent); }
      .lf-mock-title { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12.5px; }
      .lf-mock-desc { margin-top:2px; color:var(--lf-muted); font-size:12px; }
      .lf-provider-probe-hint { margin-bottom:9px; }
      .lf-provider-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:12px; align-items:start; }
      .lf-provider-card { display:flex; flex-direction:column; gap:9px; padding:12px 13px; border-radius:11px; background:var(--lf-bg); border:1px solid var(--lf-b1); min-width:0; }
      .lf-provider-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .lf-provider-head h4 { font-size:13.5px; line-height:1.4; overflow-wrap:anywhere; }
      .lf-provider-id { display:inline-block; margin-top:1px; color:var(--lf-muted); font-size:10.5px; font-family:ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace; }
      .lf-provider-badges { display:flex; align-items:center; gap:4px; flex-wrap:wrap; }
      .lf-provider-meta { display:flex; flex-direction:column; gap:3px; color:var(--lf-muted); font-size:11.5px; line-height:1.5; min-width:0; }
      .lf-provider-meta strong { color:var(--lf-text); font-weight:600; }
      .lf-provider-reason { color:var(--lf-warn); overflow-wrap:anywhere; }
      .lf-provider-reason strong { color:inherit; }
      .lf-provider-card .lf-switch-row { border-top:1px solid var(--lf-b1); border-bottom:1px solid var(--lf-b1); padding:8px 0; margin:0; align-items:center; }
      .lf-provider-card .lf-switch-desc { display:none; }
      .lf-provider-fields { display:grid; grid-template-columns:1fr 1fr; gap:9px; }
      .lf-provider-fields > .lf-field:nth-child(3), .lf-provider-risk { grid-column:1 / -1; }
      .lf-provider-risk { margin-top:1px; }
      .lf-savebar { position:sticky; bottom:-1px; z-index:5; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:10px 13px;
        border-radius:12px; border:1px solid var(--lf-b1); background:var(--lf-l1);
        box-shadow:0 -8px 24px color-mix(in srgb, var(--lf-text) 7%, transparent); }
      .lf-save-status { display:inline-flex; align-items:center; gap:6px; color:var(--lf-muted); font-size:12.5px; }
      .lf-save-status.is-dirty { color:var(--lf-warn); }
      .lf-save-actions { display:flex; align-items:center; gap:7px; flex-wrap:wrap; margin-left:auto; }

      .lf-modal-backdrop { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; padding:20px; overflow-y:auto;
        background:color-mix(in srgb, var(--lf-bg) 78%, transparent); backdrop-filter:blur(2px); }
      .lf-modal { width:min(760px, calc(100vw - 28px)); max-height:calc(100vh - 28px); display:flex; flex-direction:column; min-height:0; overflow:hidden;
        background:var(--lf-overlay); color:var(--lf-text); border:1px solid var(--lf-b2); border-radius:16px;
        box-shadow:0 20px 64px color-mix(in srgb, var(--lf-text) 20%, transparent); }
      .lf-modal-wide { width:min(980px, calc(100vw - 28px)); }
      .lf-modal-head { flex:none; display:flex; align-items:flex-start; justify-content:space-between; gap:12px; padding:16px 18px 13px; border-bottom:1px solid var(--lf-b1); }
      .lf-modal-heading { min-width:0; }
      .lf-modal-heading h2 { font-size:19px; line-height:1.35; overflow-wrap:anywhere; }
      .lf-modal-sub { margin-top:3px; color:var(--lf-muted); font-size:12.5px; line-height:1.5; }
      .lf-modal-body { flex:1 1 auto; min-height:0; overflow-y:auto; padding:14px 18px; display:flex; flex-direction:column; gap:12px; }
      .lf-modal-foot { flex:none; display:flex; align-items:center; justify-content:flex-end; gap:8px; flex-wrap:wrap; padding:12px 18px 14px; border-top:1px solid var(--lf-b1); }
      .lf-create-form { display:flex; flex-direction:column; min-height:0; flex:1 1 auto; overflow:hidden; }
      .lf-conversation-input { min-height:126px; }
      .lf-goal-preview { display:flex; align-items:flex-start; gap:5px; color:var(--lf-muted); font-size:11.5px; line-height:1.5; overflow-wrap:anywhere; }
      .lf-goal-preview .lf-icon { margin-top:2px; color:var(--lf-brand); }
      .lf-form-grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; align-items:start; }
      .lf-radio-group { display:grid; grid-template-columns:1fr 1fr; gap:9px; }
      .lf-radio-card { display:flex; align-items:flex-start; gap:8px; padding:9px 10px; border:1px solid var(--lf-b1); border-radius:10px; background:var(--lf-bg); cursor:pointer; min-width:0; }
      .lf-radio-card:has(input:checked) { border-color:var(--lf-brand); background:color-mix(in srgb, var(--lf-brand) 7%, var(--lf-bg)); }
      .lf-radio-card:has(input:disabled) { opacity:.6; cursor:not-allowed; }
      .lf-radio-card input { margin:2px 0 0; accent-color:var(--lf-brand); flex:none; }
      .lf-radio-title { display:block; font-size:12.5px; font-weight:650; line-height:1.45; }
      .lf-radio-desc { display:block; margin-top:1px; color:var(--lf-muted); font-size:11.5px; line-height:1.45; }
      .lf-check-list { display:flex; flex-direction:column; gap:9px; }
      .lf-check { display:flex; align-items:flex-start; gap:8px; font-size:12.5px; line-height:1.5; cursor:pointer; }
      .lf-check input { flex:none; margin:3px 0 0; accent-color:var(--lf-brand); }
      .lf-check strong { display:block; font-weight:650; }
      .lf-check-desc { display:block; color:var(--lf-muted); font-size:11.5px; }
      .lf-check:has(input:disabled) { opacity:.6; cursor:not-allowed; }
      .lf-create-foot { justify-content:space-between; }
      .lf-foot-note { display:inline-flex; align-items:center; gap:6px; color:var(--lf-muted); font-size:11.5px; min-height:18px; }
      .lf-create-actions { display:flex; align-items:center; gap:7px; flex-wrap:wrap; margin-left:auto; }
      .lf-error-sub { margin-top:3px; font-size:11.5px; opacity:.9; }
      .lf-preview-body { gap:10px; }
      .lf-preview-meta { display:flex; align-items:center; gap:5px; flex-wrap:wrap; min-width:0; }
      .lf-preview-path { color:var(--lf-muted); font-size:11px; min-width:0; overflow-wrap:anywhere; }
      .lf-preview-content { min-height:120px; }
      .lf-preview-pre { max-height:56vh; min-height:160px; }
      .lf-preview-state { min-height:180px; display:flex; align-items:center; justify-content:center; gap:9px; color:var(--lf-muted); font-size:13px; }
      .lf-preview-image-wrap { display:flex; align-items:center; justify-content:center; padding:8px; border-radius:10px; border:1px solid var(--lf-b1); background:var(--lf-bg); }
      .lf-preview-image { display:block; max-width:100%; max-height:56vh; object-fit:contain; border-radius:6px; }
      .lf-binary-note { display:flex; align-items:flex-start; gap:10px; padding:16px; border-radius:10px; border:1px dashed var(--lf-b1); background:var(--lf-bg); color:var(--lf-muted); font-size:12.5px; line-height:1.6; }
      .lf-binary-note .lf-icon { margin-top:2px; }
      .lf-binary-type { margin-top:3px; font-family:ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace; font-size:11.5px; }
      .lf-binary-error { color:var(--lf-warn); border-color:color-mix(in srgb, var(--lf-warn) 34%, var(--lf-b1)); }
      .lf-binary-note .lf-local-path { margin-top:8px; }
      .lf-binary-note .lf-path { margin-top:2px; }
      .lf-toast { position:fixed; right:22px; bottom:22px; z-index:1200; max-width:min(430px, calc(100vw - 28px)); display:flex; align-items:flex-start; gap:8px; padding:10px 11px;
        border-radius:11px; background:var(--lf-overlay); color:var(--lf-text); border:1px solid var(--lf-b2); font-size:13px; line-height:1.5;
        box-shadow:0 10px 36px color-mix(in srgb, var(--lf-text) 20%, transparent); animation:lfToastIn .18s ease-out; }
      .lf-toast > .lf-icon { margin-top:2px; }
      .lf-toast-success { border-color:color-mix(in srgb, var(--lf-success) 42%, var(--lf-b1)); }
      .lf-toast-error { border-color:color-mix(in srgb, var(--lf-error) 46%, var(--lf-b1)); }
      .lf-toast-text { flex:1 1 auto; min-width:0; overflow-wrap:anywhere; }
      .lf-toast .lf-icon-only { flex:none; margin:-2px -3px -2px 0; }

      @media (max-width:1179px) {
        .lf-detail-grid { grid-template-columns:minmax(0, 1fr); }
      }
      @media (max-width:979px) {
        .lf-root { padding:0 14px 16px; }
        .lf-desk { grid-template-columns:minmax(0, 1fr); }
        .lf-queue { position:static; }
        .lf-queue-list { display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:5px; }
        .lf-queue-foot { margin-top:5px; }
        .lf-loading-grid { grid-template-columns:1fr; }
        .lf-skeleton-side { height:120px; }
      }
      @media (max-width:639px) {
        .lf-root { padding:0 10px 12px; }
        .lf-header { padding:12px 0 10px; gap:10px; }
        .lf-title { font-size:18px; }
        .lf-subtitle { font-size:11.5px; }
        .lf-logo { width:38px; height:38px; border-radius:11px; }
        .lf-header-actions { width:100%; gap:6px; }
        .lf-header-actions .lf-btn-primary { flex:1 1 auto; }
        .lf-local-badge { display:none; }
        .lf-content { padding:11px 0 20px; }
        .lf-card-pad, .lf-node-detail, .lf-settings-section, .lf-runs { padding:12px; }
        .lf-run-head, .lf-approval { padding:12px; }
        .lf-run-title-row h2 { font-size:17px; }
        .lf-form-grid, .lf-radio-group { grid-template-columns:1fr; }
        .lf-provider-fields { grid-template-columns:1fr; }
        .lf-provider-fields > .lf-field:nth-child(3), .lf-provider-risk { grid-column:auto; }
        .lf-provider-grid { grid-template-columns:1fr; }
        .lf-approval-actions { align-items:stretch; flex-direction:column-reverse; }
        .lf-approval-actions .lf-btn { width:100%; }
        .lf-reject-panel .lf-approval-actions { flex-direction:column-reverse; }
        .lf-modal-backdrop { padding:8px; align-items:flex-end; }
        .lf-modal, .lf-modal-wide { width:calc(100vw - 16px); max-height:calc(100vh - 16px); border-radius:14px; }
        .lf-modal-head, .lf-modal-body, .lf-modal-foot { padding-left:13px; padding-right:13px; }
        .lf-modal-head { padding-top:13px; }
        .lf-create-foot { align-items:stretch; }
        .lf-create-actions { width:100%; justify-content:flex-end; }
        .lf-savebar { align-items:stretch; }
        .lf-save-actions { width:100%; }
        .lf-save-actions .lf-btn { flex:1 1 auto; }
        .lf-flow { gap:4px; }
        .lf-flow-step { padding:6px 8px; font-size:11.5px; }
        .lf-flow-arrow { display:none; }
        .lf-empty { padding:30px 16px; }
        .lf-empty h2 { font-size:20px; }
        .lf-confirm-actions { width:100%; justify-content:flex-end; }
        .lf-toast { right:10px; bottom:10px; max-width:calc(100vw - 20px); }
        .lf-queue-list { grid-template-columns:1fr; }
      }
      @media (prefers-reduced-motion: reduce) {
        .lf-spinner, .lf-skeleton, .lf-toast, .lf-dot-running, .lf-pill-brand .lf-dot { animation:none !important; }
        .lf-btn, .lf-node-card, .lf-queue-item, .lf-progress-bar, .lf-queue-progress-bar, .lf-switch-track, .lf-switch-thumb, .lf-tab { transition:none !important; }
        .lf-root { scroll-behavior:auto !important; }
      }
    `;

    const CSS_CHAT = `
      .lf-chat-launch { display:inline-flex; align-items:center; gap:5px; height:28px; padding:0 9px; border-radius:999px;
        border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary);
        font:inherit; font-size:12px; font-weight:650; line-height:1; white-space:nowrap; cursor:pointer; }
      .lf-chat-launch:hover { background:var(--dsw-alias-bg-layer-2); border-color:var(--dsw-alias-brand-primary); }
      .lf-chat-launch:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
      .lf-chat-count { display:inline-flex; align-items:center; justify-content:center; min-width:16px; height:16px; padding:0 4px; border-radius:999px;
        background:var(--dsw-alias-brand-primary); color:var(--dsw-alias-bg-base); font-size:10px; font-weight:700; }
      .lf-templates { margin-top:14px; display:flex; flex-direction:column; gap:10px; }
      .lf-template-chips { display:flex; flex-wrap:wrap; gap:6px; }
      .lf-template-list { display:flex; flex-direction:column; gap:6px; }
      .lf-template-row { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:8px 10px; border:1px solid var(--lf-b1); border-radius:9px; background:var(--lf-l2); }
      .lf-template-main { min-width:0; display:flex; flex-direction:column; gap:2px; }
      .lf-template-editor { display:flex; flex-direction:column; gap:10px; padding:12px; border:1px solid var(--lf-b2); border-radius:10px; background:var(--lf-l2); }
      .lf-template-json { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; font-size:12px; min-height:220px; white-space:pre; }
      .lf-template-params { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; font-size:12px; min-height:84px; white-space:pre; }
      .lf-template-version { font-size:12px; color:var(--lf-muted); }

      /* v0.3: run context, metrics, diagnostics */
      .lf-metrics { padding:12px 14px; margin-bottom:12px; }
      .lf-metrics-head { display:flex; align-items:baseline; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:9px; }
      .lf-metrics-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(128px, 1fr)); gap:8px; }
      .lf-metric-card { display:flex; flex-direction:column; gap:2px; min-width:0; padding:8px 10px; border:1px solid var(--lf-b1); border-radius:9px; background:var(--lf-l2); }
      .lf-metric-label { font-size:11.5px; color:var(--lf-muted); }
      .lf-metric-value { font-size:19px; line-height:1.25; font-weight:700; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
      .lf-metric-hint { font-size:11px; line-height:1.35; color:var(--lf-muted); overflow-wrap:anywhere; }
      .lf-run-context { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:10px; }
      .lf-context-chip { display:inline-flex; align-items:center; gap:5px; max-width:100%; padding:3px 8px; border:1px solid var(--lf-b1); border-radius:999px;
        background:var(--lf-l2); color:var(--lf-text); font-size:11.5px; line-height:1.45; }
      .lf-context-chip > span { min-width:0; overflow-wrap:anywhere; }
      .lf-context-chip-brand { border-color:color-mix(in srgb, var(--lf-brand) 38%, var(--lf-b1)); background:color-mix(in srgb, var(--lf-brand) 10%, var(--lf-l1)); }
      .lf-context-chip-muted { color:var(--lf-muted); }
      .lf-context-chip-warn { border-color:color-mix(in srgb, var(--lf-warn) 42%, var(--lf-b1)); background:color-mix(in srgb, var(--lf-warn) 10%, var(--lf-l1)); }
      .lf-context-chip-error { border-color:color-mix(in srgb, var(--lf-error) 45%, var(--lf-b1)); background:color-mix(in srgb, var(--lf-error) 10%, var(--lf-l1)); color:var(--lf-error); }
      .lf-context-path { max-width:min(100%, 380px); }
      .lf-budget-banner { margin-top:9px; }
      .lf-diagnostics-control { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:9px; padding:10px 12px; border:1px solid var(--lf-b1); border-radius:10px; background:var(--lf-l1); }
      .lf-diagnostics-control.lf-settings-section { margin:0; }
      .lf-diagnostics-copy { min-width:0; flex:1 1 210px; }
      .lf-diagnostics-copy h3 { font-size:13.5px; margin-bottom:2px; }
      .lf-diagnostics-error { flex-basis:100%; margin-top:2px; }
      .lf-diagnostics-text { width:100%; min-height:240px; resize:vertical; white-space:pre; overflow:auto; }
      .lf-run-actions .lf-diagnostics-control { padding:0; border:0; background:transparent; gap:0; }
      .lf-run-actions .lf-diagnostics-btn.lf-btn { height:30px; padding:5px 9px; font-size:12px; }

      /* v0.3: node checkpoint, result, live activity */
      .lf-workspace-path, .lf-session-id, .lf-commit-code, .lf-result-route { overflow-wrap:anywhere; word-break:break-word; }
      .lf-token-usage { font-variant-numeric:tabular-nums; }
      .lf-checkpoint-card, .lf-result-card, .lf-live-activity { margin-top:12px; padding:10px 12px; border:1px solid var(--lf-b1); border-radius:10px; background:var(--lf-l2); }
      .lf-checkpoint-card .lf-kv-grid, .lf-result-card .lf-kv-grid { margin-top:7px; }
      .lf-checkpoint-diff { display:inline-flex; align-items:center; flex-wrap:wrap; gap:7px; }
      .lf-diff-add { color:var(--lf-success); font-weight:650; }
      .lf-diff-del { color:var(--lf-error); font-weight:650; }
      .lf-result-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
      .lf-verdict-badge { text-transform:uppercase; letter-spacing:.03em; }
      .lf-tag-error { color:var(--lf-error); background:color-mix(in srgb, var(--lf-error) 10%, var(--lf-l1)); border-color:color-mix(in srgb, var(--lf-error) 34%, var(--lf-b1)); }
      .lf-result-summary-row { display:flex; align-items:flex-start; gap:8px; margin-top:6px; }
      .lf-result-label { flex:none; min-width:52px; font-size:11.5px; font-weight:650; color:var(--lf-muted); padding-top:2px; }
      .lf-result-summary { margin:0; font-size:13px; line-height:1.55; overflow-wrap:anywhere; }
      .lf-result-group { margin-top:10px; }
      .lf-result-group > .lf-result-label { display:block; margin-bottom:5px; padding-top:0; }
      .lf-result-list { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:5px; }
      .lf-result-empty { margin:0; font-size:12px; color:var(--lf-muted); }
      .lf-result-route { font-size:12px; overflow-wrap:anywhere; }
      .lf-finding-item, .lf-check-entry { display:flex; align-items:flex-start; flex-wrap:wrap; gap:7px; padding:6px 8px; border:1px solid var(--lf-b1); border-radius:8px; background:var(--lf-l1); font-size:12.5px; }
      .lf-finding-body, .lf-check-body { flex:1 1 180px; min-width:0; display:flex; flex-direction:column; gap:2px; overflow-wrap:anywhere; }
      .lf-finding-message, .lf-check-detail { color:var(--lf-muted); font-size:12px; line-height:1.5; }
      .lf-finding-text { flex:1 1 180px; overflow-wrap:anywhere; }
      .lf-live-activity .lf-subhead { margin-bottom:6px; }
      .lf-live-meta { display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px; margin-bottom:7px; font-size:11.5px; color:var(--lf-muted); }
      .lf-live-time-item { display:inline-flex; align-items:center; gap:4px; min-width:0; overflow-wrap:anywhere; }
      .lf-live-log { margin:0; max-height:230px; overflow:auto; font-size:11.5px; white-space:pre-wrap; overflow-wrap:anywhere; }
      .lf-live-empty { padding:9px 10px; border:1px dashed var(--lf-b2); border-radius:8px; font-size:12px; color:var(--lf-muted); }
      .lf-live-heartbeat { color:var(--lf-muted); }
      .lf-gate-checklist-controls { padding-left:0; list-style:none; display:flex; flex-direction:column; gap:5px; }
      .lf-gate-check-item { display:flex; align-items:flex-start; gap:7px; cursor:pointer; line-height:1.5; }
      .lf-gate-check-item input { margin:3px 0 0; accent-color:var(--lf-brand); }
      .lf-gate-check-text { flex:1 1 auto; min-width:0; overflow-wrap:anywhere; }
      .lf-gate-rework-history { margin-top:9px; padding:8px 10px; border:1px solid var(--lf-b1); border-radius:9px; background:var(--lf-l2); font-size:12px; }
      .lf-gate-rework-item + .lf-gate-rework-item { margin-top:6px; padding-top:6px; border-top:1px solid var(--lf-b1); }
      .lf-gate-rework-item p { margin:2px 0 0; color:var(--lf-muted); overflow-wrap:anywhere; }
      .lf-mini-tag-skip { opacity:.9; }
      .lf-mini-tag-condition { max-width:100%; overflow-wrap:anywhere; }
      .lf-mini-tag-rework { border-radius:999px; }
      @media (max-width:560px) {
        .lf-metrics-grid { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .lf-run-actions .lf-diagnostics-control { width:100%; }
        .lf-result-summary-row { flex-direction:column; gap:2px; }
      }
    `;
    const CSS = CSS_BASE + CSS_LAYOUT + CSS_CHAT;

    function PanelIcon(props) {
      const size = typeof props === 'number' ? props : ((props && (props.size || props.width)) || 18);
      return h(Icon, { name: 'loop', size: size });
    }

    return {
      inject: ['slots', 'layout'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'loopautogo' }, Page));
        // Direct entry inside the DeepSeek conversation composer: snapshots the
        // current loaded user/assistant text, opens loopautogo, and prefills the
        // create dialog. Only text blocks are imported (never reasoning/tool output).
        try {
          ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
            name: 'conversation.input.left', id: 'loopautogo-chat-launch', order: 30,
            label: () => copy().desk.chatLaunch,
          }, (props) => h(ChatLaunchButton, Object.assign({}, props, {
            onOpen: () => { try { ctx.layout?.selectPanel?.('loopautogo'); } catch (_) {} },
          }))));
          ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
            name: 'conversation.session.header.utilities', id: 'loopautogo-pending-review', order: 25,
            label: () => copy().desk.pending,
          }, (props) => h(PendingReviewIndicator, Object.assign({}, props, {
            onOpen: () => { try { ctx.layout?.selectPanel?.('loopautogo'); } catch (_) {} },
          }))));
        } catch (_) {}
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'loopautogo', order: 35,
          label: () => (detectLang() === 'zh' ? PANEL_NAME : PANEL_NAME_EN),
        }, PanelIcon));
        // Follow the DSH host's language selection when the optional locale
        // service is present; navigator.language remains the fallback.
        try {
          if (typeof ctx.inject === 'function') {
            ctx.inject(['locale'], (sctx) => {
              sctx.effect(() => {
                let locale;
                try { locale = sctx.get('locale'); } catch (_) { return undefined; }
                if (!locale) return undefined;
                const sync = () => {
                  try {
                    const snapshot = typeof locale.getSnapshot === 'function'
                      ? locale.getSnapshot()
                      : (typeof locale.getLocale === 'function' ? locale.getLocale() : null);
                    const active = typeof snapshot === 'string' ? snapshot : (snapshot && typeof snapshot.active === 'string' ? snapshot.active : '');
                    setHostLocale(active);
                  } catch (_) {}
                };
                let unsubscribe = null;
                try {
                  if (typeof locale.subscribe === 'function') unsubscribe = locale.subscribe(sync);
                } catch (_) {}
                sync();
                return () => {
                  try { if (typeof unsubscribe === 'function') unsubscribe(); } catch (_) {}
                  hostLocale = '';
                };
              }, 'loopautogo: follow host locale');
            });
          }
        } catch (_) {}
      },
    };
  },
});
