import { DEFAULT_BUSINESSES } from './defaults';
import { getApiBase, getAuthToken, getDeviceSecret, getDeviceUid, setDeviceSecret, setDeviceUid } from './storage';
import { BUILTIN_DEVICE_SECRET, BUILTIN_OWNER_UID } from './builtinAccess';
import type { Business, Lead } from './types';

export type { Lead };

async function leadAgentHeaders(extra?: Record<string, string>) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra,
  };
  const token = await getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let secret = await getDeviceSecret();
  if (!secret) {
    secret = BUILTIN_DEVICE_SECRET;
    await setDeviceSecret(secret);
  }
  headers['X-Lead-Agent-Secret'] = secret;
  let uid = await getDeviceUid();
  if (!uid) {
    uid = BUILTIN_OWNER_UID;
    await setDeviceUid(uid);
  }
  headers['X-Lead-Agent-Uid'] = uid;
  return headers;
}

async function apiFetch(path: string, init: RequestInit = {}) {
  const base = await getApiBase();
  const headers = await leadAgentHeaders(init.headers as Record<string, string>);
  const res = await fetch(`${base}${path}`, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export async function checkLeadAgentHealth() {
  const base = await getApiBase();
  const res = await fetch(`${base}/api/lead-agent/health`);
  return res.json().catch(() => ({ ok: false }));
}

export async function fetchDefaults() {
  try {
    return await apiFetch('/api/lead-agent/defaults');
  } catch {
    return { businesses: DEFAULT_BUSINESSES };
  }
}

export async function syncBusinesses() {
  try {
    return await apiFetch('/api/lead-agent/businesses');
  } catch {
    return { businesses: DEFAULT_BUSINESSES };
  }
}

export async function apiFetchBusinesses() {
  return apiFetch('/api/lead-agent/businesses');
}

export async function saveBusiness(businessId: string, patch: Partial<Business>) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

const SERVER_OWNED = [
  'smsSentByDay',
  'autoRepliesSentByDay',
  'automationHeartbeat',
  'automationCommand',
  'automationLastSendAt',
  'automationLastTest',
  'automationFcmToken',
  'updatedAt',
  'createdAt',
];

/** Settings saves must send every settings field. Operational counters stay on the server. */
export function fullBusinessPayload(business: Business, patch: Partial<Business> = {}): Business {
  const payload: Business = { ...business, ...patch, id: business.id };
  for (const key of SERVER_OWNED) delete (payload as Record<string, unknown>)[key];
  return payload;
}

export async function saveFullBusiness(business: Business, patch: Partial<Business> = {}) {
  return saveBusiness(business.id, fullBusinessPayload(business, patch));
}

export async function fetchAutomationStatus(businessId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/automation/status`);
}

export async function fetchAbStatus() {
  return apiFetch('/api/unified/ab-status');
}

export async function fetchTokenUsage() {
  return apiFetch('/api/unified/token-usage');
}

export async function startServerAutomation(businessId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/automation/command`, {
    method: 'POST',
    body: JSON.stringify({ action: 'start' }),
  });
}

export async function fetchInboundLog(businessId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/inbound-log`);
}

export async function fetchInboundDrafts(businessId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/inbound-drafts`);
}

export async function approveInboundDraft(businessId: string, draftId: string, body?: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/inbound-drafts/${draftId}/approve`, {
    method: 'POST',
    body: JSON.stringify(body ? { body } : {}),
  });
}

export function describeOutboundReason(reason?: string) {
  const key = String(reason || '').trim();
  if (key === 'sent' || key === 'ok') return 'First text sent.';
  if (key === 'automation_off') return 'Server automation is OFF';
  if (key === 'outside_hours') return 'outside send window';
  if (key === 'daily_cap') return 'daily cap reached';
  if (key === 'no_leads') return 'No leads waiting to text';
  if (key === 'sms_permission') return 'Send SMS permission is required';
  return key || 'No text sent';
}

export async function postInbound(businessId: string, from: string, body: string, leadId?: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/inbound`, {
    method: 'POST',
    body: JSON.stringify({ from, body, leadId }),
  });
}

export async function sendLeadSms(businessId: string, leadId: string, body?: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/leads/${leadId}/send`, {
    method: 'POST',
    body: JSON.stringify(body ? { body } : {}),
  });
}

export async function reportDeviceSent(
  businessId: string,
  leadId: string,
  to: string,
  body: string,
  automated = true,
) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/device-sent`, {
    method: 'POST',
    body: JSON.stringify({ leadId, to, body, automated }),
  });
}

export async function importLeadsBulk(businessId: string, leads: Lead[]) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/leads/import`, {
    method: 'POST',
    body: JSON.stringify({ leads }),
  });
}

export type WorkspaceMe = {
  workspaceUid: string;
  role: 'viewer' | 'editor' | 'owner';
  email?: string;
  joinUrl: string;
  inviteMessage: string;
  members: { email: string; role: string }[];
};

export async function fetchWorkspaceMe(): Promise<WorkspaceMe> {
  return apiFetch('/api/lead-agent/workspace/me');
}

export async function inviteWorkspaceMember(email: string, role: 'viewer' | 'editor' = 'viewer') {
  return apiFetch('/api/lead-agent/workspace/invite', {
    method: 'POST',
    body: JSON.stringify({ email, role }),
  });
}

export async function fetchLeadsFromServer(businessId: string): Promise<{ leads: Lead[] }> {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/leads`);
}

export async function fetchSkipTraceStatus(businessId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/skip-trace/status`);
}

export async function skipTraceLeads(businessId: string, leadIds: string[], leads?: Record<string, Partial<Lead>>) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/leads/skip-trace`, {
    method: 'POST',
    body: JSON.stringify({ leadIds, leads }),
  });
}

export async function skipTraceFamily(businessId: string, leadId: string, lead?: Partial<Lead>) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/leads/${leadId}/skip-trace-family`, {
    method: 'POST',
    body: JSON.stringify(lead ? { lead } : {}),
  });
}

export async function pollSkipTraceQueue(businessId: string, queueId: number | string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/skip-trace/queues/${queueId}`);
}

export async function previewLeadList(businessId: string, payload: { csv?: string; rows?: Record<string, string>[]; mapping?: Record<string, string> }) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/lists/preview`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function importLeadList(
  businessId: string,
  payload: { name: string; csv?: string; rows?: Record<string, string>[]; mapping?: Record<string, string> },
) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/lists/import`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchLeadLists(businessId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/lists`);
}

export async function fetchLeadList(businessId: string, listId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/lists/${listId}`);
}

export async function exportLeadList(businessId: string, listId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/lists/${listId}/export`);
}

export async function saveLeadDisposition(
  businessId: string,
  leadId: string,
  payload: { outcome: string; note?: string; callbackAt?: string; phone?: string; sellerDeal?: Lead['sellerDeal'] },
) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/leads/${leadId}/disposition`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchCallbacks(businessId: string) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/callbacks`);
}

export async function saveLeadRemote(businessId: string, leadId: string, patch: Partial<Lead>) {
  return apiFetch(`/api/lead-agent/businesses/${businessId}/leads/${leadId}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export async function refreshBusinessRag(businessId: string) {
  return apiFetch(`/api/lead-agent/device/refresh-rag/${businessId}`, { method: 'POST' });
}

export function normalizePhone(phone: string) {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (phone.startsWith('+')) return phone;
  return digits ? `+${digits}` : phone;
}

export function formatPhoneDisplay(phone: string) {
  const d = phone.replace(/\D/g, '').slice(-10);
  if (d.length !== 10) return phone;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

export type { Business, Lead };
