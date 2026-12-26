import fs from 'node:fs/promises';
import path from 'node:path';
import { abortError } from '../errors.js';
import { safeJoin } from '../store.js';

/**
 * Deterministic in-process executor for acceptance tests and UI demos.
 * It never contacts a model and labels all output as simulated.
 */
export async function runMock({ prompt, workspace, artifactDir, node, nodeDef, attempt, goal, signal, settings, onStdout }) {
  const delay = Math.max(0, Math.min(10_000, Number(settings?.mockDelayMs ?? 120)));
  const title = nodeDef.title;
  const role = nodeDef.role;
  const body = mockText({ role, title, goal, attempt, prompt });
  // A valid structured pass block is part of the simulated reply. It lets the
  // zero-cost mock path exercise verdicts, routing and automatic rework limits
  // without claiming a real model was called.
  const output = `${body}\n\n\`\`\`loopautogo-result\n${JSON.stringify({ verdict: 'pass', summary: '模拟节点完成，无阻塞问题', route: [], findings: [], checks: [{ name: '本地验收链路', status: 'pass', evidence: 'mock executor 完成' }] })}\n\`\`\`\n`;
  if (typeof onStdout === 'function' && delay > 0) {
    const lines = output.split(/(?<=\n)/);
    const slice = Math.max(1, Math.ceil(delay / lines.length));
    for (const line of lines) {
      await sleepAbortable(Math.min(slice, delay), signal);
      onStdout(line);
    }
  } else {
    await sleepAbortable(delay, signal);
  }
  for (const contract of nodeDef.artifacts ?? []) {
    const target = safeJoin(artifactDir, contract.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const body = contract.id === 'report' && contract.path.endsWith('.md')
      ? `${output}\n`
      : `# ${contract.name}\n\n> 模拟产物（mock）：未调用真实模型。\n\n- 节点：${title}\n- 角色：${role}\n- 尝试：${attempt}\n- 目标：${goal}\n`;
    await fs.writeFile(target, body, 'utf8');
  }
  return {
    provider: 'mock',
    model: 'deterministic-local',
    exitCode: 0,
    text: output,
    stderr: '',
    usage: null,
    durationMs: delay,
  };
}

function mockText({ role, title, goal, attempt, prompt }) {
  const hasRework = /# 人工返工要求/.test(prompt);
  const head = `## ${title}（模拟执行）\n\n> 本次由本地确定性 mock 执行器完成，未调用任何真实 CLI 或模型，仅用于验证编排、审核与产物链路。\n\n- 目标：${goal}\n- 第 ${attempt} 次尝试`;
  const rework = hasRework ? '\n- 已收到人工返工要求，本次模拟输出按返工后的尝试生成。' : '';
  if (role === 'architect') {
    return `${head}${rework}\n\n### 方案\n1. 明确接口与数据契约，保持现有技术栈。\n2. 将执行、持久化与界面解耦，状态变更为唯一事实来源。\n3. 以自动测试与人工验收双重把关。\n\n### 验证思路\n- 覆盖正常流、失败重试、并发上限与人工退回。\n\n### 风险\n- 本输出为模拟，不能作为真实设计评审依据。`;
  }
  if (role === 'tester') {
    return `${head}${rework}\n\n### 检查结果\n- [x] 正常路径可完成并生成报告。\n- [x] 人工关口阻止自动完成。\n- [x] 退回后上游重新执行并再次等待审核。\n\n结论：模拟验证通过；真实 CLI 与项目测试须另行运行。`;
  }
  if (role === 'reviewer') {
    return `${head}${rework}\n\n### 评审结论\n未发现阻塞性问题（模拟）。\n\n- 权限边界：审批保持用户专属。\n- 可恢复性：运行快照与事件已落盘。\n- 剩余风险：真实模型输出质量、CLI 认证与权限模式尚未在此模拟中验证。`;
  }
  if (role === 'reporter') {
    return `${head}${rework}\n\n### 交付摘要\n编排流程已从设计、实现、并行测试/评审走到交付汇总。\n\n### 产物\n- 各节点报告位于本次运行的产物目录。\n- 最终报告由引擎在所有节点成功后生成。\n\n### 尚待人工确认\n- 请在人工验收关口检查证据后选择通过或退回。`;
  }
  return `${head}${rework}\n\n### 执行记录\n已按当前节点要求完成模拟工作，并生成对应报告。\n\n- 本次为本地验收替身，不代表真实代码已被修改。\n- 可切换到真实 CLI 执行器进行实际开发任务。`;
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
