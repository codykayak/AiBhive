import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import {
  httpErrorMiddleware,
  httpErrorStatus,
  installAsyncHandlers,
  livenessPayload,
  withDeadline,
  withFirestoreDeadlines,
} from './runtimeGuard.js';

function listen(app) {
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function get(server, path) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, body, json: JSON.parse(body) }));
    });
    req.on('error', reject);
  });
}

test('credential and quota failures are 503s', () => {
  assert.equal(
    httpErrorStatus(
      new Error(
        'Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication/getting-started for more information.',
      ),
    ),
    503,
  );
  assert.equal(httpErrorStatus(Object.assign(new Error('quota'), { code: 8 })), 503);
  assert.equal(httpErrorStatus(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.')), 503);
  assert.equal(httpErrorStatus(Object.assign(new Error('bad input'), { status: 400 })), 400);
});

test('liveness payload does not claim a Firestore check', () => {
  const body = livenessPayload({ PORT: '8080' });
  assert.equal(body.ok, true);
  assert.equal(body.firestore.checked, false);
  assert.equal(body.release, 'firestore-quota-2');
  assert.ok(body.build);
  assert.equal(body.firestore.ok, null);
  assert.equal(body.firestore.error, null);
  assert.equal(typeof body.uptimeSec, 'number');
});

test('late Firestore rejection does not become unhandledRejection', async () => {
  const seen = [];
  const onRejection = (reason) => seen.push(reason);
  process.on('unhandledRejection', onRejection);
  try {
    let rejectLater;
    const hanging = new Promise((_, reject) => {
      rejectLater = reject;
    });
    await assert.rejects(withDeadline(hanging, 40, 'Firestore.get'), (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.code, 'DEADLINE_EXCEEDED');
      assert.match(err.message, /timed out after 40ms/);
      return true;
    });
    rejectLater(new Error('Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication/getting-started for more information.'));
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(seen.length, 0);
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('hung Firestore read returns 503 JSON and the process stays up', async () => {
  const seen = [];
  const onRejection = (reason) => seen.push(reason);
  process.on('unhandledRejection', onRejection);
  function node() {
    return {
      collection() {
        return node();
      },
      doc() {
        return node();
      },
      limit() {
        return this;
      },
      orderBy() {
        return this;
      },
      where() {
        return this;
      },
      get() {
        return new Promise(() => {});
      },
    };
  }
  const db = withFirestoreDeadlines({ collection: () => node() }, 200);
  const app = express();
  installAsyncHandlers(app);
  app.get('/api/health', (_req, res) => {
    res.json(livenessPayload());
  });
  app.get('/api/lead-agent/businesses/:businessId/automation/status', async (req, res) => {
    const snap = await db.collection('lead_agent_workspaces').doc('x').collection('businesses').doc(req.params.businessId).get();
    res.json({ ok: true, exists: snap.exists });
  });
  app.use(httpErrorMiddleware);
  const server = await listen(app);
  try {
    const healthStarted = Date.now();
    const health = await get(server, '/api/health');
    assert.equal(health.status, 200);
    assert.ok(Date.now() - healthStarted < 150);
    assert.equal(health.json.firestore.checked, false);
    const started = Date.now();
    const status = await get(server, '/api/lead-agent/businesses/macrorei/automation/status');
    const elapsed = Date.now() - started;
    assert.equal(status.status, 503);
    assert.match(status.json.error, /Firestore\.get timed out/);
    assert.ok(elapsed < 1000, `expected fail-fast, took ${elapsed}ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(seen.length, 0);
  } finally {
    process.off('unhandledRejection', onRejection);
    await new Promise((resolve) => server.close(resolve));
  }
});
