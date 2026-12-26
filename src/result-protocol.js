/**
 * LoopAutoGo 0.3 structured result protocol.
 *
 * Agent nodes end their final reply with one fenced block:
 *
 *   ```loopautogo-result
 *   {"verdict":"pass","summary":"...","route":[],"findings":[],"checks":[]}
 *   ```
 *
 * This module is intentionally dependency-free so both the planner (prompt
 * wording) and the engine (result parsing / routing / rework) can share the
 * same constants. Consumer-facing values are normalized so callers never have
 * to defend against arbitrary agent JSON shapes.
 */

export const RESULT_FENCE = 'loopautogo-result';
export const RESULT_VERDICTS = Object.freeze(['pass', 'revise', 'fail', 'human']);

const VERDICT_SET = new Set(RESULT_VERDICTS);
const RESULT_BLOCK_RE = /```[ \t]*loopautogo-result(?:[ \t]+json)?[ \t]*\r?\n([\s\S]*?)```/g;

const LIMITS = Object.freeze({
  summary: 4000,
  routeItems: 20,
  routeItem: 80,
  findings: 100,
  findingSeverity: 40,
  findingTitle: 500,
  findingEvidence: 4000,
  findingSuggestion: 2000,
  checks: 100,
  checkName: 300,
  checkStatus: 40,
  checkEvidence: 4000,
});

function text(value, max) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalize the optional routing label(s) of a structured result.
 * Accepts a string (comma separated labels tolerated) or an array of strings.
 */
export function normalizeResultRoute(value) {
  let candidates;
  if (typeof value === 'string') {
    candidates = value.split(/[,，]/);
  } else if (Array.isArray(value)) {
    candidates = value;
  } else {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const item of candidates) {
    if (typeof item !== 'string') continue;
    const label = text(item, LIMITS.routeItem);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
    if (out.length >= LIMITS.routeItems) break;
  }
  return out;
}

/**
 * Extract the last fenced ```loopautogo-result block from agent output.
 *
 * Returns null when there is no result block, the JSON is malformed, the
 * value is not an object, or `verdict` is not one of the four allowed values.
 * Otherwise returns:
 *   {
 *     verdict: 'pass' | 'revise' | 'fail' | 'human',
 *     summary: string,
 *     route: string[],
 *     findings: [{ severity, title, evidence, suggestion }],
 *     checks: [{ name, status, evidence }],
 *   }
 * All strings are trimmed; missing/invalid optional fields become '' / [].
 */
export function parseStructuredResult(input) {
  if (typeof input !== 'string' || !input.includes(RESULT_FENCE)) return null;
  let body = null;
  RESULT_BLOCK_RE.lastIndex = 0;
  let match;
  while ((match = RESULT_BLOCK_RE.exec(input)) !== null) {
    body = match[1];
  }
  if (body === null) return null;

  let parsed;
  try {
    parsed = JSON.parse(body.trim());
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const verdict = typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
  if (!VERDICT_SET.has(verdict)) return null;

  const findings = [];
  if (Array.isArray(parsed.findings)) {
    for (const raw of parsed.findings) {
      if (!isPlainObject(raw)) continue;
      findings.push({
        severity: text(raw.severity, LIMITS.findingSeverity).toLowerCase(),
        title: text(raw.title, LIMITS.findingTitle),
        evidence: text(raw.evidence, LIMITS.findingEvidence),
        suggestion: text(raw.suggestion, LIMITS.findingSuggestion),
      });
      if (findings.length >= LIMITS.findings) break;
    }
  }

  const checks = [];
  if (Array.isArray(parsed.checks)) {
    for (const raw of parsed.checks) {
      if (!isPlainObject(raw)) continue;
      checks.push({
        name: text(raw.name, LIMITS.checkName),
        status: text(raw.status, LIMITS.checkStatus),
        evidence: text(raw.evidence, LIMITS.checkEvidence),
      });
      if (checks.length >= LIMITS.checks) break;
    }
  }

  return {
    verdict,
    summary: text(parsed.summary, LIMITS.summary),
    route: normalizeResultRoute(parsed.route),
    findings,
    checks,
  };
}

/**
 * Prompt wording shared by every agent node. `feedbackTo` names the upstream
 * node that receives rework feedback; `routes` lists this node's outgoing
 * conditional route labels (from workflow.edges where from === node.id).
 */
export function buildResultProtocolInstructions({ feedbackTo = null, routes = [] } = {}) {
  const labels = normalizeResultRoute(routes);
  const lines = [
    '## 结构化交付结果协议',
    '除正常正文外，你的最终回复末尾必须包含且仅包含一个如下形式的 fenced 代码块（信息串固定为 loopautogo-result，内部是严格 JSON）：',
    '',
    '```loopautogo-result',
    '{"verdict":"pass","summary":"一句话结论","route":[],"findings":[],"checks":[]}',
    '```',
    '',
    '- `verdict`（必填）：`pass` = 本节点工作完成且没有阻塞问题；`revise` = 发现问题需要返工修复；`fail` = 无法继续/执行失败；`human` = 需要人工裁决。',
    '- `summary`：简要说明结论与关键证据。',
    '- `route`（可选）：路由标签，字符串或字符串数组；只能从当前节点可用的路由标签中选择；没有合适标签时省略或填 `[]`。',
    '- `findings`：发现的问题数组，每项为 `{"severity":"high|medium|low","title":"问题","evidence":"证据","suggestion":"建议"}`；没有问题时填 `[]`。',
    '- `checks`：已执行的检查数组，每项为 `{"name":"检查项","status":"pass|fail|skipped","evidence":"依据"}`；没有时填 `[]`。',
    '- 该结构化结果仅用于自动评审、回退与路由等辅助判断，不替代 human_gate 人工审批；所有真实问题（含测试失败、未验证项、假设）都必须如实写入。',
    '- 没有发现问题时使用 `verdict: "pass"`；不要为了迎合下游、评审或路由而隐瞒失败、跳过检查或编造通过。',
  ];
  if (typeof feedbackTo === 'string' && feedbackTo.trim()) {
    lines.push(`- 本节点发现问题且需要返工时，请将 \`verdict\` 设为 \`revise\`，并在 \`summary\` / \`findings\` 中写明可执行的返工要求；流程会将反馈回传给上游节点 \`${feedbackTo.trim()}\`。`);
  }
  if (labels.length > 0) {
    lines.push(`- 当前节点可用的路由标签：${labels.map((label) => `\`${label}\``).join('、')}。请根据实际结论在 \`route\` 中选择；不确定时省略。`);
  } else {
    lines.push('- 当前节点没有配置条件路由标签，`route` 省略或填 `[]` 即可。');
  }
  return lines.join('\n');
}
