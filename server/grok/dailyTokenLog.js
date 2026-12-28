/**
 * Daily Grok token counter. Persists by Pacific date in Firestore `grok_token_daily`.
 * Falls back to an in-memory map when Firestore is unavailable (tests / local).
 */
import { FieldValue } from 'firebase-admin/firestore';
import { DEFAULT_DAILY_QUOTA, estimateTokens, messageText } from './tokenBudget.js';

const COL = 'grok_token_daily';
const memory = new Map();

export function pacificDayKey(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    /* fall through */
  }
  return now.toISOString().slice(0, 10);
}

function emptyDay(date) {
  return {
    date,
    requestCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedDailyUsage: 0,
    quota: DEFAULT_DAILY_QUOTA,
    quotaPct: 0,
    bySite: {},
  };
}

function withQuota(row) {
  const quota = Number(row.quota || DEFAULT_DAILY_QUOTA);
  const total = Number(row.totalTokens || 0);
  return {
    ...row,
    quota,
    estimatedDailyUsage: total,
    quotaPct: quota ? Math.round((total / quota) * 1000) / 10 : 0,
  };
}

export function usageFromResponse(data, messages, completionText) {
  const usage = data?.usage || {};
  const promptTokens =
    Number(usage.prompt_tokens) ||
    (messages || []).reduce((sum, m) => sum + estimateTokens(messageText(m?.content)), 0);
  const completionTokens = Number(usage.completion_tokens) || estimateTokens(completionText);
  const totalTokens = Number(usage.total_tokens) || promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

export async function recordGrokUsage(db, entry = {}) {
  const date = entry.date || pacificDayKey();
  const promptTokens = Number(entry.promptTokens || 0);
  const completionTokens = Number(entry.completionTokens || 0);
  const totalTokens = Number(entry.totalTokens || promptTokens + completionTokens);
  const site = String(entry.site || 'unknown').slice(0, 80);

  const mem = memory.get(date) || emptyDay(date);
  mem.requestCount += 1;
  mem.promptTokens += promptTokens;
  mem.completionTokens += completionTokens;
  mem.totalTokens += totalTokens;
  mem.bySite[site] = mem.bySite[site] || { requestCount: 0, totalTokens: 0 };
  mem.bySite[site].requestCount += 1;
  mem.bySite[site].totalTokens += totalTokens;
  memory.set(date, mem);

  if (!db) return withQuota(mem);

  try {
    const ref = db.collection(COL).doc(date);
    await ref.set(
      {
        date,
        requestCount: FieldValue.increment(1),
        promptTokens: FieldValue.increment(promptTokens),
        completionTokens: FieldValue.increment(completionTokens),
        totalTokens: FieldValue.increment(totalTokens),
        quota: DEFAULT_DAILY_QUOTA,
        updatedAt: FieldValue.serverTimestamp(),
        [`bySite.${site}.requestCount`]: FieldValue.increment(1),
        [`bySite.${site}.totalTokens`]: FieldValue.increment(totalTokens),
      },
      { merge: true },
    );
  } catch (err) {
    console.warn('[grok-budget] daily log write failed', err?.message || err);
  }
  return withQuota(mem);
}

export async function readDailyTokenLog(db, date = pacificDayKey()) {
  if (db) {
    try {
      const snap = await db.collection(COL).doc(date).get();
      if (snap.exists) return withQuota({ date, ...emptyDay(date), ...snap.data() });
    } catch (err) {
      console.warn('[grok-budget] daily log read failed', err?.message || err);
    }
  }
  return withQuota(memory.get(date) || emptyDay(date));
}

export function resetMemoryTokenLog() {
  memory.clear();
}

export { COL as GROK_TOKEN_DAILY_COL };
