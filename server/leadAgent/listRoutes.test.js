import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_DEVICE_SECRET } from './builtinAccess.js';
import { registerListRoutes } from './listRoutes.js';

const SECRET = BUILTIN_DEVICE_SECRET;

function memoryDb() {
  const docs = new Map();
  function collection(path) {
    const api = {
      doc(id) {
        const docPath = `${path}/${id}`;
        return {
          id,
          async get() {
            if (!docs.has(docPath)) return { exists: false, id, data: () => undefined };
            return { exists: true, id, data: () => docs.get(docPath) };
          },
          async set(data, opts) {
            const prev = opts?.merge && docs.has(docPath) ? docs.get(docPath) : {};
            docs.set(docPath, { ...(prev || {}), ...data });
          },
          collection(name) {
            return collection(`${docPath}/${name}`);
          },
        };
      },
      async get() {
        const prefix = `${path}/`;
        const found = [];
        for (const [key, value] of docs.entries()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          if (rest.includes('/')) continue;
          found.push({ id: rest, data: () => value });
        }
        return { docs: found };
      },
      limit() {
        return api;
      },
      where(field, _op, value) {
        return {
          limit() {
            return this;
          },
          async get() {
            const all = await api.get();
            return { docs: all.docs.filter((d) => (d.data() || {})[field] === value) };
          },
        };
      },
    };
    return api;
  }
  return { collection };
}

function fakeApp() {
  const routes = [];
  const add = (method, path, handler) => routes.push({ method, path, handler });
  return {
    get: (path, handler) => add('GET', path, handler),
    post: (path, handler) => add('POST', path, handler),
    async request(method, url, { headers = {}, body } = {}) {
      const path = url.split('?')[0];
      const hit = routes.find((r) => r.method === method && match(r.path, path));
      if (!hit) return { status: 404, json: { error: 'no route' } };
      const params = paramsOf(hit.path, path);
      const req = { method, headers: lower(headers), body: body || {}, params, query: {} };
      let status = 200;
      let json = null;
      const res = {
        status(code) { status = code; return this; },
        json(data) { json = data; return this; },
      };
      await hit.handler(req, res);
      return { status, json };
    },
  };
}

function lower(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = v;
  return out;
}

function match(pattern, path) {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return false;
  return a.every((part, i) => part.startsWith(':') || part === b[i]);
}

function paramsOf(pattern, path) {
  const params = {};
  pattern.split('/').forEach((part, i) => {
    if (part.startsWith(':')) params[part.slice(1)] = path.split('/')[i];
  });
  return params;
}

async function auth(req, res) {
  if (req.headers['x-lead-agent-secret'] !== SECRET) {
    res.status(401).json({ error: 'auth' });
    return null;
  }
  return { uid: 'owner', workspaceUid: 'owner', role: 'owner' };
}

test('CSV list import stores named list and address-only leads', async () => {
  const app = fakeApp();
  const db = memoryDb();
  registerListRoutes(app, db, { auth, wsUid: (u) => u.workspaceUid });
  const headers = { 'x-lead-agent-secret': SECRET };
  const csv = `Owner Name,Property Address,City,State,Zip,Phone
Jane Doe,1 Main St,Eugene,OR,97401,5415550100
John Smith,2 Oak Ave,Springfield,OR,97477,`;
  const preview = await app.request('POST', '/api/lead-agent/businesses/macrorei/lists/preview', {
    headers,
    body: { csv },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.leads.length, 2);

  const imported = await app.request('POST', '/api/lead-agent/businesses/macrorei/lists/import', {
    headers,
    body: { name: 'Probate March', csv },
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.json));
  assert.equal(imported.json.imported, 2);
  assert.equal(imported.json.list.name, 'Probate March');

  const listed = await app.request('GET', '/api/lead-agent/businesses/macrorei/lists', { headers });
  assert.equal(listed.json.lists.length, 1);

  const detail = await app.request('GET', `/api/lead-agent/businesses/macrorei/lists/${imported.json.list.id}`, { headers });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.leads.length, 2);

  const leadId = detail.json.leads[0].id;
  const disp = await app.request('POST', `/api/lead-agent/businesses/macrorei/leads/${leadId}/disposition`, {
    headers,
    body: { outcome: 'hot', note: 'Wants an offer' },
  });
  assert.equal(disp.status, 200);
  assert.equal(disp.json.lead.pipelineStage, 'Negotiating');
  assert.equal(disp.json.lead.needsHuman, true);

  const exported = await app.request('GET', `/api/lead-agent/businesses/macrorei/lists/${imported.json.list.id}/export`, { headers });
  assert.equal(exported.status, 200);
  assert.match(exported.json.csv, /Jane Doe|John Smith/);
});
