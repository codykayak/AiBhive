/**
 * Shared Grok / xAI token-budget guard.
 * System prompts stay under 500 tokens, user prompts under 300, and only the
 * current turn is sent (no multi-turn history).
 */

export const SYSTEM_TOKEN_CAP = 500;
export const USER_TOKEN_CAP = 300;
export const DEFAULT_DAILY_QUOTA = Number(process.env.GROK_DAILY_TOKEN_QUOTA || 2_000_000);

/** Rough GPT-style estimate: ~4 characters per token, plus a small message overhead. */
export function estimateTokens(text) {
  const raw = String(text || '');
  if (!raw) return 0;
  return Math.max(1, Math.ceil(raw.length / 4));
}

export function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (!part) return '';
        if (typeof part === 'string') return part;
        if (part.type === 'text') return String(part.text || '');
        if (part.type === 'image_url' || part.type === 'image') return '[image]';
        return String(part.text || '');
      })
      .join(' ');
  }
  return String(content ?? '');
}

export function truncateToTokens(text, cap) {
  const raw = String(text || '');
  const maxChars = Math.max(0, (cap - 1) * 4);
  if (estimateTokens(raw) < cap) return raw;
  return raw.slice(0, maxChars);
}

export function countPromptTokens(messages) {
  let system = 0;
  let user = 0;
  let assistant = 0;
  for (const m of messages || []) {
    const n = estimateTokens(messageText(m?.content));
    if (m?.role === 'system') system += n;
    else if (m?.role === 'assistant') assistant += n;
    else user += n;
  }
  return { system, user, assistant, prompt: system + user + assistant };
}

/**
 * Keep at most one system message and the current user turn.
 * Truncate each to the hard caps. Drop assistant / prior-turn history.
 */
export function applyTokenBudget(messages, opts = {}) {
  const systemCap = opts.systemCap ?? SYSTEM_TOKEN_CAP;
  const userCap = opts.userCap ?? USER_TOKEN_CAP;
  const keepHistory = Boolean(opts.keepHistory);
  const src = Array.isArray(messages) ? messages.filter(Boolean) : [];

  const systemParts = src.filter((m) => m.role === 'system');
  const rest = src.filter((m) => m.role !== 'system');
  const lastUser = [...rest].reverse().find((m) => m.role === 'user') || rest[rest.length - 1];

  const out = [];
  if (systemParts.length) {
    const combined = systemParts.map((m) => messageText(m.content)).filter(Boolean).join('\n');
    out.push({ role: 'system', content: truncateToTokens(combined, systemCap) });
  }

  if (keepHistory) {
    for (const m of rest) {
      if (m === lastUser) continue;
      if (m.role === 'assistant' || m.role === 'user') {
        out.push({
          role: m.role,
          content: truncateToTokens(messageText(m.content), userCap),
        });
      }
    }
  }

  if (lastUser) {
    const content = Array.isArray(lastUser.content)
      ? lastUser.content
      : truncateToTokens(messageText(lastUser.content), userCap);
    out.push({ role: lastUser.role === 'assistant' ? 'user' : lastUser.role || 'user', content });
  }

  const counts = countPromptTokens(out);
  const violations = [];
  if (counts.system >= systemCap) violations.push('system_cap');
  if (counts.user >= userCap) violations.push('user_cap');
  if (!keepHistory && src.some((m) => m.role === 'assistant')) violations.push('history_stripped');

  return {
    messages: out,
    counts,
    violations,
    historyDropped: !keepHistory && rest.length > 1,
  };
}

export function assertWithinBudget(messages, opts = {}) {
  const systemCap = opts.systemCap ?? SYSTEM_TOKEN_CAP;
  const userCap = opts.userCap ?? USER_TOKEN_CAP;
  const counts = countPromptTokens(messages);
  if (counts.system >= systemCap) {
    const err = new Error(`System prompt is ${counts.system} tokens; cap is under ${systemCap}`);
    err.code = 'system_cap';
    throw err;
  }
  const userTokens = (messages || [])
    .filter((m) => m.role === 'user')
    .reduce((sum, m) => sum + estimateTokens(messageText(m.content)), 0);
  if (userTokens >= userCap) {
    const err = new Error(`User prompt is ${userTokens} tokens; cap is under ${userCap}`);
    err.code = 'user_cap';
    throw err;
  }
  if ((messages || []).some((m) => m.role === 'assistant') && !opts.keepHistory) {
    const err = new Error('Multi-turn history is not allowed');
    err.code = 'history';
    throw err;
  }
  return counts;
}

/** Split non-urgent scoring rows into batches that fit the user-prompt cap. */
export function batchRowsForPrompt(rows, renderRow, opts = {}) {
  const userCap = opts.userCap ?? USER_TOKEN_CAP;
  const header = String(opts.header || '');
  const batches = [];
  let current = [];
  let used = estimateTokens(header);
  for (const row of rows || []) {
    const line = String(renderRow(row) || '');
    const cost = estimateTokens(line) + 1;
    if (current.length && used + cost >= userCap) {
      batches.push(current);
      current = [];
      used = estimateTokens(header);
    }
    current.push(row);
    used += cost;
  }
  if (current.length) batches.push(current);
  return batches;
}
