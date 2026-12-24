/**
 * Tracerfy batch skip-trace client.
 * Auth: Authorization: Bearer <token>
 * Normal and advanced: POST https://tracerfy.com/v1/api/trace/ (multipart), then poll
 * GET /v1/api/queues/ and GET /v1/api/queue/{id}.
 * Instant lookup is disabled. Callers must pass fetchImpl in tests. Never log the API key.
 */

export const TRACERFY_ORIGIN = 'https://tracerfy.com';
export const INSTANT_PATH = '/v1/api/trace/lookup/';
export const ENHANCED_PATH = '/v1/api/trace/enhanced/lookup/';
export const BATCH_TRACE_PATH = '/v1/api/trace/';
export const MAX_LOOKUP_BATCH = 15;
export const NORMAL_CREDITS = 1;
export const ADVANCED_CREDITS = 2;

const BLOCKED_MESSAGE = 'skip tracing not configured';

export function tracerfyUrl() {
  return `${TRACERFY_ORIGIN}${BATCH_TRACE_PATH}`;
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

/** Instant lookup is intentionally unavailable. Callers use runBatchTrace. */
export async function traceLookup() {
  const err = new Error('Instant lookup is disabled. Skip tracing uses the normal or advanced batch trace.');
  err.status = 410;
  err.code = 'INSTANT_DISABLED';
  throw err;
}

/**
 * Enhanced Trace Lookup — 15 credits ($0.30) per hit, $0 on miss.
 * Used only for Find Family / Relatives. Never used for the default 2¢ skip trace.
 */
export async function enhancedLookup(record, { apiKey, fetchImpl } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    const err = new Error(BLOCKED_MESSAGE);
    err.status = 503;
    err.code = 'NOT_CONFIGURED';
    throw err;
  }
  if (typeof fetchImpl !== 'function') {
    const err = new Error(BLOCKED_MESSAGE);
    err.status = 503;
    throw err;
  }
  const url = `${TRACERFY_ORIGIN}${ENHANCED_PATH}`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { ...authHeaders(key), 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    });
  } catch (e) {
    const err = new Error(safeMessage(e, key));
    err.status = 502;
    err.code = 'NETWORK';
    throw err;
  }
  const json = redactSecrets(await readJson(res), key);
  if (!res.ok) {
    const detail = json?.error || json?.detail || `Family skip trace failed (HTTP ${res.status})`;
    const err = new Error(typeof detail === 'string' ? redactSecrets(detail, key) : 'Family skip trace failed');
    err.status = res.status;
    err.code = res.status === 402 ? 'NO_CREDITS' : 'TRACERFY';
    throw err;
  }
  return json && typeof json === 'object' ? json : { hit: false, credits_deducted: 0, persons: [] };
}

function authHeaders(apiKey) {
  return { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' };
}

/** Normal (1 credit) and advanced (2 credits) batch trace. Multipart, trailing slash. */
export async function submitTraceBatch(rows, traceType, { apiKey, fetchImpl } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    const err = new Error(BLOCKED_MESSAGE);
    err.status = 503;
    err.code = 'NOT_CONFIGURED';
    throw err;
  }
  if (typeof fetchImpl !== 'function') {
    const err = new Error(BLOCKED_MESSAGE);
    err.status = 503;
    throw err;
  }
  const type = traceType === 'advanced' ? 'advanced' : 'normal';
  const form = new FormData();
  form.append('json_data', JSON.stringify(rows));
  form.append('address_column', 'address');
  form.append('city_column', 'city');
  form.append('state_column', 'state');
  form.append('zip_column', 'zip');
  form.append('mail_address_column', 'mail_address');
  form.append('mail_city_column', 'mail_city');
  form.append('mail_state_column', 'mail_state');
  form.append('mailing_zip_column', 'mailing_zip');
  if (type === 'normal') {
    form.append('first_name_column', 'first_name');
    form.append('last_name_column', 'last_name');
  }
  form.append('trace_type', type);
  const url = `${TRACERFY_ORIGIN}${BATCH_TRACE_PATH}`;
  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: authHeaders(key), body: form });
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
    err.code = res.status === 402 ? 'NO_CREDITS' : 'TRACERFY';
    throw err;
  }
  const queueId = Number(json?.queue_id || 0);
  if (!queueId) {
    const err = new Error('Skip tracing did not return a queue id');
    err.status = 502;
    throw err;
  }
  return {
    queueId,
    traceType: type,
    creditsPerLead: Number(json?.credits_per_lead || (type === 'advanced' ? ADVANCED_CREDITS : NORMAL_CREDITS)),
    estimatedWaitSeconds: Number(json?.estimated_wait_seconds || 0),
  };
}

export async function fetchQueueHits(queueId, { apiKey, fetchImpl } = {}) {
  const url = `${TRACERFY_ORIGIN}/v1/api/queue/${queueId}`;
  const res = await fetchImpl(url, { headers: authHeaders(apiKey) });
  const json = await readJson(res);
  if (!res.ok) {
    const err = new Error(json?.error || `Queue read failed (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return Array.isArray(json) ? json : [];
}

export async function fetchQueuePending(queueId, { apiKey, fetchImpl } = {}) {
  const url = `${TRACERFY_ORIGIN}/v1/api/queues/`;
  const res = await fetchImpl(url, { headers: authHeaders(apiKey) });
  const json = await readJson(res);
  if (!res.ok) return true;
  const rows = Array.isArray(json) ? json : [];
  const row = rows.find((item) => Number(item?.id) === Number(queueId));
  if (!row) return true;
  return Boolean(row.pending);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Submit a batch and poll until the queue is not pending, or until timeout. */
export async function runBatchTrace(rows, traceType, options = {}) {
  const created = await submitTraceBatch(rows, traceType, options);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 90_000;
  const intervalMs = Number.isFinite(options.intervalMs) ? options.intervalMs : 2_000;
  const wait = options.sleep || sleep;
  const started = Date.now();
  while (true) {
    const pending = await fetchQueuePending(created.queueId, options);
    if (!pending) {
      const hits = await fetchQueueHits(created.queueId, options);
      return { ...created, pending: false, hits };
    }
    if (Date.now() - started >= timeoutMs) break;
    await wait(intervalMs);
  }
  return { ...created, pending: true, hits: [] };
}
