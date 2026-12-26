/** Token/cost accounting shared by engine and UI. No provider is invoked here. */
export function estimateTokens(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  // Conservative language-independent approximation. Real provider usage, when
  // reported, is always preferred over this estimate.
  return Math.ceil(Buffer.byteLength(value, 'utf8') / 4);
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

/** Normalizes Anthropic/OpenAI/Codex/OpenCode/DSH usage shapes. */
export function normalizeUsage(raw, prompt = '', output = '') {
  const source = raw && typeof raw === 'object' ? raw : {};
  const input = number(source.input_tokens ?? source.inputTokens ?? source.prompt_tokens ?? source.promptTokens ?? source.input ?? 0);
  const outputTokens = number(source.output_tokens ?? source.outputTokens ?? source.completion_tokens ?? source.completionTokens ?? source.output ?? 0);
  const total = number(source.total_tokens ?? source.totalTokens ?? source.total ?? input + outputTokens);
  const estimated = !raw || (input === 0 && outputTokens === 0 && total === 0);
  return {
    input: estimated ? estimateTokens(prompt) : input,
    output: estimated ? estimateTokens(output) : outputTokens,
    total: estimated ? estimateTokens(prompt) + estimateTokens(output) : (total || input + outputTokens),
    estimated,
  };
}

export function emptyMetrics() {
  return {
    tokens: { input: 0, output: 0, total: 0, estimated: 0, reported: 0 },
    estimatedCostUsd: 0,
    nodeRuns: 0,
    reworks: 0,
    retries: 0,
    byNode: {},
  };
}

export function addUsage(metrics, nodeId, usage) {
  metrics.tokens.input += usage.input;
  metrics.tokens.output += usage.output;
  metrics.tokens.total += usage.total;
  metrics.tokens[usage.estimated ? 'estimated' : 'reported'] += 1;
  metrics.nodeRuns += 1;
  const item = metrics.byNode[nodeId] ??= { input: 0, output: 0, total: 0, runs: 0 };
  item.input += usage.input;
  item.output += usage.output;
  item.total += usage.total;
  item.runs += 1;
  return metrics;
}

/** Infers a stable diagnostic from a failed attempt, without hiding the raw error. */
export function classifyFailure(error) {
  const code = error?.code ?? '';
  const message = String(error?.message ?? error ?? '');
  if (code === 'ETIMEDOUT' || /超时|timed? out/i.test(message)) return 'timeout';
  if (code === 'ABORTED' || /取消|aborted|cancelled/i.test(message)) return 'aborted';
  if (code === 'IDLE_TIMEOUT') return 'idle_timeout';
  if (code === 'BUDGET_EXCEEDED') return 'budget_exceeded';
  if (code === 'MISSING_ARTIFACT') return 'missing_artifact';
  if (code === 'NO_PROVIDER' || code === 'PROVIDER_DISABLED' || code === 'CLI_FAILED') return 'provider';
  return 'execution';
}
