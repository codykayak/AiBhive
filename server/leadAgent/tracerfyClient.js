/**
 * Tracerfy synchronous skip-trace client.
 * Auth (docs): Authorization: Bearer <token>
 * Instant:  POST https://tracerfy.com/v1/api/trace/lookup/          (5 credits/hit, misses free, max 15)
 * Enhanced: POST https://tracerfy.com/v1/api/trace/enhanced/lookup/  (15 credits/hit, misses free, relatives)
 * Callers must pass fetchImpl in tests. This module never logs the API key.
 */

export const TRACERFY_ORIGIN = 'https://tracerfy.com';
export const INSTANT_PATH = '/v1/api/trace/lookup/';
export const ENHANCED_PATH = '/v1/api/trace/enhanced/lookup/';
export const MAX_LOOKUP_BATCH = 15;

const BLOCKED_MESSAGE = 'skip tracing not configured';

export function tracerfyUrl(mode) {
  return `${TRACERFY_ORIGIN}${mode === 'enhanced' ? ENHANCED_PATH : INSTANT_PATH}`;
}

export function redactSecrets(value, secret) {
  const key = String(secret || '');
  if (!key) return value;
  if (typeof value === 'string') return value.split(key).join('[redacted]');
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, key));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactSecrets(v, key);
    return out;
  }
  return value;
}

function safeMessage(err, apiKey) {
  const raw = String(err?.message || 'Could not reach skip tracing');
  return redactSecrets(raw, apiKey).slice(0, 300);
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: 'Skip tracing returned a non-JSON response' };
  }
}

/** One HTTP call. `records` is 1–15 address objects. Returns { results, creditsDeducted }. */
export async function traceLookup(records, { mode = 'instant', apiKey, fetchImpl } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    const err = new Error(BLOCKED_MESSAGE);
    err.status = 503;
    err.code = 'NOT_CONFIGURED';
    throw err;
  }
  if (!Array.isArray(records) || records.length === 0) {
    const err = new Error('No addresses to trace');
    err.status = 400;
    throw err;
  }
  if (records.length > MAX_LOOKUP_BATCH) {
    const err = new Error(`Tracerfy accepts at most ${MAX_LOOKUP_BATCH} addresses per call`);
    err.status = 400;
    throw err;
  }
  const fetchFn = fetchImpl;
  if (typeof fetchFn !== 'function') {
    const err = new Error('skip tracing not configured');
    err.status = 503;
    throw err;
  }
  const url = tracerfyUrl(mode);
  let res;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(records.length === 1 ? records[0] : records),
    });
  } catch (e) {
    const err = new Error(safeMessage(e, key));
    err.status = 502;
    err.code = 'NETWORK';
    throw err;
  }
  const json = redactSecrets(await readJson(res), key);
  if (!res.ok) {
    const detail = json?.error || json?.detail || `Skip tracing failed (HTTP ${res.status})`;
    const err = new Error(typeof detail === 'string' ? redactSecrets(detail, key) : 'Skip tracing failed');
    err.status = res.status;
    err.code = res.status === 402 ? 'NO_CREDITS' : res.status === 429 ? 'RATE_LIMIT' : 'TRACERFY';
    throw err;
  }
  return normalizeTraceResponse(json);
}

export function normalizeTraceResponse(json) {
  if (Array.isArray(json)) {
    const credits = json.reduce((sum, row) => sum + Number(row?.credits_deducted || 0), 0);
    return { results: json, creditsDeducted: credits };
  }
  if (json && Array.isArray(json.results)) {
    const itemSum = json.results.reduce((sum, row) => sum + Number(row?.credits_deducted || 0), 0);
    const aggregate = Number(json.credits_deducted);
    return {
      results: json.results,
      creditsDeducted: Number.isFinite(aggregate) ? aggregate : itemSum,
    };
  }
  return { results: [json || {}], creditsDeducted: Number(json?.credits_deducted || 0) };
}
