import assert from 'node:assert/strict';
import test from 'node:test';
import { previewAllTemplates, wordCount } from './buyerEmailTemplates.js';
import {
  assertSendApproval,
  buildSendgridPayload,
  DEFAULT_DAILY_CAP,
  previewCampaign,
  sendCampaign,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
  SENDGRID_SEND_URL,
} from './buyerEmail.js';
import { registerBuyerEmailRoutes } from './buyerEmailRoutes.js';
import { loadSendgridApiKeyFromSecretManager } from './sendgridSecret.js';

const SECRET = 'test-unsub-secret';
const ENV = {
  SENDGRID_API_KEY: 'SG.test-key',
  SENDGRID_UNSUBSCRIBE_SECRET: SECRET,
  MACROREI_MAILING_ADDRESS: '123 Willamette St, Eugene, OR 97401',
  SENDGRID_DAILY_CAP: '100',
};

const BUYERS = [
  { id: 'c1', email: 'columbia@example.com', entityName: 'Palmetto LLC', county: 'Richland', zip: '29201', market: 'south_carolina' },
  { id: 's1', email: 'spartan@example.com', entityName: 'Upstate Homes', county: 'Spartanburg', zip: '29301', market: 'south_carolina' },
  { id: 'e1', email: 'eugene@example.com', entityName: 'Lane Cash', county: 'Lane', zip: '97401', market: 'oregon' },
  { id: 'u1', email: 'gone@example.com', entityName: 'Unsub', county: 'Lane', zip: '97401', unsubscribed: true },
  { id: 'b1', email: 'bounce@example.com', entityName: 'Bounce', county: 'Lane', zip: '97401', bounced: true },
];

function fakeApp() {
  const routes = [];
  const add = (method, path, handler) => routes.push({ method, path, handler });
  return {
    get: (path, handler) => add('GET', path, handler),
    post: (path, handler) => add('POST', path, handler),
    async request(method, url, { body } = {}) {
      const path = url.split('?')[0];
      const hit = routes.find((r) => r.method === method && match(r.path, path));
      if (!hit) return { status: 404, json: { error: 'no route' } };
      const params = {};
      hit.path.split('/').forEach((part, i) => {
        if (part.startsWith(':')) params[part.slice(1)] = path.split('/')[i];
      });
      const query = Object.fromEntries(new URLSearchParams(url.split('?')[1] || ''));
      const req = { method, headers: {}, body: body || {}, params, query };
      let status = 200;
      let json = null;
      let html = null;
      const res = {
        status(code) { status = code; return this; },
        json(data) { json = data; return this; },
        type() { return this; },
        send(data) { html = data; return this; },
      };
      await hit.handler(req, res);
      return { status, json, html };
    },
  };
}

function match(pattern, path) {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return false;
  return a.every((part, i) => part.startsWith(':') || part === b[i]);
}

test('three market templates stay under 150 words and include cash-buyers link + CAN-SPAM footer', () => {
  const templates = previewAllTemplates({
    mailingAddress: ENV.MACROREI_MAILING_ADDRESS,
    unsubscribeUrl: 'https://aibhive.com/api/lead-agent/email/unsubscribe?token=abc',
  });
  assert.equal(templates.length, 3);
  for (const row of templates) {
    assert.ok(row.bodyWordCount < 150, `${row.market} is ${row.bodyWordCount} words`);
    assert.ok(row.under150Words);
    assert.match(row.text, /https:\/\/macrorei.com\/cash-buyers/);
    assert.match(row.text, /Unsubscribe:/);
    assert.match(row.text, /123 Willamette St/);
  }
  assert.match(templates.find((t) => t.market === 'columbia_sc').text, /expanding into South Carolina/);
  assert.match(templates.find((t) => t.market === 'spartanburg_sc').text, /expanding into South Carolina/);
  assert.match(templates.find((t) => t.market === 'eugene_or').text, /Right here in Lane County/);
  assert.ok(wordCount(templates[0].text) > 20);
});

test('unsubscribe tokens verify and reject tampering', () => {
  const token = signUnsubscribeToken({ buyerId: 'c1', email: 'columbia@example.com', secret: SECRET });
  assert.deepEqual(verifyUnsubscribeToken(token, SECRET), { buyerId: 'c1', email: 'columbia@example.com' });
  assert.equal(verifyUnsubscribeToken(token + 'x', SECRET), null);
  assert.equal(verifyUnsubscribeToken(token, 'other'), null);
});

test('dry-run preview counts markets and suppressions and sends nothing', async () => {
  let fetches = 0;
  const preview = await previewCampaign({
    buyers: BUYERS,
    env: ENV,
    memoryDaily: {},
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.sent, false);
  assert.equal(preview.recipientCounts.columbia_sc, 1);
  assert.equal(preview.recipientCounts.spartanburg_sc, 1);
  assert.equal(preview.recipientCounts.eugene_or, 1);
  assert.equal(preview.suppressedCount, 2);
  assert.equal(preview.eligibleCount, 3);
  assert.equal(preview.dailyCap, DEFAULT_DAILY_CAP);
  assert.equal(fetches, 0);
});

test('approval gate rejects live send without approvedByUser and dryRun false', () => {
  assert.throws(() => assertSendApproval({}), /approvedByUser/);
  assert.throws(() => assertSendApproval({ approvedByUser: true }), /dryRun/);
  assert.throws(() => assertSendApproval({ approvedByUser: true, dryRun: true }), /dryRun/);
  assert.doesNotThrow(() => assertSendApproval({ approvedByUser: true, dryRun: false }));
});

test('live send requires SENDGRID_API_KEY and respects the 100/day cap', async () => {
  await assert.rejects(
    () => sendCampaign({ buyers: BUYERS, env: { ...ENV, SENDGRID_API_KEY: '' }, body: { approvedByUser: true, dryRun: false } }),
    /SENDGRID_API_KEY/,
  );

  const memoryDaily = { [new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })]: 99 };
  // Use pacific day from the module via preview after one send.
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { status: 202, ok: true };
  };
  const first = await sendCampaign({
    buyers: BUYERS,
    env: ENV,
    fetchImpl,
    memoryDaily: {},
    body: { approvedByUser: true, dryRun: false },
  });
  assert.equal(first.sent, 3);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, SENDGRID_SEND_URL);
  const payload = JSON.parse(calls[0].init.body);
  assert.equal(payload.from.email, 'cody@mail.macrorei.com');
  assert.equal(payload.reply_to.email, 'cody@macrorei.com');
  assert.equal(payload.content[0].type, 'text/plain');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer SG.test-key');

  const cappedMemory = {};
  const dayPreview = await previewCampaign({ buyers: BUYERS, env: ENV, memoryDaily: cappedMemory });
  cappedMemory[Object.keys(cappedMemory)[0] || 'x'] = 100;
  // Fill today's bucket to the cap.
  const { pacificDayKey } = await import('./buyerEmail.js');
  cappedMemory[pacificDayKey()] = 100;
  const capped = await sendCampaign({
    buyers: BUYERS,
    env: ENV,
    fetchImpl,
    memoryDaily: cappedMemory,
    body: { approvedByUser: true, dryRun: false },
  });
  assert.equal(capped.sent, 0);
  assert.equal(dayPreview.dailyCap, 100);
});

test('SendGrid v3 payload uses mail/send shape', () => {
  const payload = buildSendgridPayload({
    toEmail: 'buyer@example.com',
    toName: 'Buyer LLC',
    subject: 'Hello',
    text: 'plain',
    html: '<p>plain</p>',
    fromEmail: 'cody@mail.macrorei.com',
    replyTo: 'cody@macrorei.com',
    buyerId: 'c1',
    market: 'columbia_sc',
  });
  assert.equal(payload.personalizations[0].to[0].email, 'buyer@example.com');
  assert.equal(payload.from.email, 'cody@mail.macrorei.com');
  assert.equal(payload.reply_to.email, 'cody@macrorei.com');
  assert.equal(payload.content[1].type, 'text/html');
});

test('campaign send route enforces the approval gate', async () => {
  const app = fakeApp();
  registerBuyerEmailRoutes(app, null, {
    auth: async () => ({ uid: 'owner', role: 'owner' }),
  });
  const denied = await app.request('POST', '/api/lead-agent/businesses/macrorei/email/campaign/send', {
    body: { dryRun: false },
  });
  assert.equal(denied.status, 403);
  const preview = await app.request('POST', '/api/lead-agent/businesses/macrorei/email/campaign/preview', {
    body: { buyers: BUYERS },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.dryRun, true);
  assert.equal(preview.json.sent, false);
  const templates = await app.request('GET', '/api/lead-agent/businesses/macrorei/email/templates');
  assert.equal(templates.json.templates.length, 3);
});

test('SendGrid secret loader matches the Tracerfy Cloud Run path', async () => {
  const env = { K_SERVICE: 'aibhive', GOOGLE_CLOUD_PROJECT: 'project-c223f844-6371-4c3f-a0c' };
  const payload = Buffer.from('SG.live-key', 'utf8').toString('base64');
  const urls = [];
  const result = await loadSendgridApiKeyFromSecretManager({
    env,
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (String(url).includes('/token')) {
        return { ok: true, status: 200, async json() { return { access_token: 'ya29' }; }, async text() { return ''; } };
      }
      return { ok: true, status: 200, async json() { return { payload: { data: payload } }; }, async text() { return ''; } };
    },
  });
  assert.equal(result.loaded, true);
  assert.equal(env.SENDGRID_API_KEY, 'SG.live-key');
  assert.equal(urls.some((u) => u.includes('secrets/SENDGRID_API_KEY/versions/latest:access')), true);
});
