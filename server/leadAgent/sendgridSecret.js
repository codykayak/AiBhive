/**
 * Cloud Run reads SENDGRID_API_KEY from process.env, same as TRACERFY_API_KEY.
 * If the env var is empty on Cloud Run, load Secret Manager secret
 * SENDGRID_API_KEY with the runtime service account. Never log the value.
 * Missing secret or permission does not fail startup.
 */

const SECRET_ID = 'SENDGRID_API_KEY';
const DEFAULT_PROJECT = 'project-c223f844-6371-4c3f-a0c';
const METADATA = 'http://metadata.google.internal/computeMetadata/v1';

async function readText(res) {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

async function metadata(fetchImpl, path) {
  const res = await fetchImpl(`${METADATA}/${path}`, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) return '';
  return (await readText(res)).trim();
}

export async function loadSendgridApiKeyFromSecretManager({
  fetchImpl = globalThis.fetch,
  env = process.env,
} = {}) {
  if (String(env.SENDGRID_API_KEY || '').trim()) return { loaded: false, reason: 'already-set' };
  if (!env.K_SERVICE) return { loaded: false, reason: 'not-cloud-run' };
  try {
    let project = String(env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || '').trim();
    if (!project) project = await metadata(fetchImpl, 'project/project-id');
    if (!project) project = DEFAULT_PROJECT;
    const tokenRes = await fetchImpl(`${METADATA}/instance/service-accounts/default/token`, {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(4000),
    });
    if (!tokenRes.ok) return { loaded: false, reason: 'no-metadata' };
    const tokenJson = await tokenRes.json();
    const token = tokenJson?.access_token;
    if (!token) return { loaded: false, reason: 'no-metadata' };
    const url = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(project)}/secrets/${SECRET_ID}/versions/latest:access`;
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { loaded: false, reason: `http-${res.status}` };
    const body = await res.json();
    const raw = body?.payload?.data;
    if (typeof raw !== 'string' || !raw) return { loaded: false, reason: 'empty' };
    const value = Buffer.from(raw, 'base64').toString('utf8').trim();
    if (!value) return { loaded: false, reason: 'empty' };
    env.SENDGRID_API_KEY = value;
    return { loaded: true };
  } catch {
    return { loaded: false, reason: 'error' };
  }
}
