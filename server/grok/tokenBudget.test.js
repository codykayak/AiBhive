import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyTokenBudget,
  assertWithinBudget,
  batchRowsForPrompt,
  estimateTokens,
  SYSTEM_TOKEN_CAP,
  USER_TOKEN_CAP,
} from './tokenBudget.js';
import { recordGrokUsage, readDailyTokenLog, resetMemoryTokenLog } from './dailyTokenLog.js';

test('estimateTokens grows with length', () => {
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateTokens('abcd') >= 1);
  assert.ok(estimateTokens('a'.repeat(400)) > estimateTokens('a'.repeat(40)));
});

test('applyTokenBudget truncates system under 500 and user under 300 and drops history', () => {
  const system = 'S'.repeat(4000);
  const user = 'U'.repeat(2000);
  const guarded = applyTokenBudget([
    { role: 'system', content: system },
    { role: 'user', content: 'prior turn' },
    { role: 'assistant', content: 'prior reply' },
    { role: 'user', content: user },
  ]);
  assert.equal(guarded.messages.length, 2);
  assert.equal(guarded.messages[0].role, 'system');
  assert.equal(guarded.messages[1].role, 'user');
  assert.ok(estimateTokens(guarded.messages[0].content) < SYSTEM_TOKEN_CAP);
  assert.ok(estimateTokens(guarded.messages[1].content) < USER_TOKEN_CAP);
  assert.equal(guarded.historyDropped, true);
  assert.doesNotThrow(() => assertWithinBudget(guarded.messages));
});

test('assertWithinBudget rejects oversized prompts', () => {
  assert.throws(() => assertWithinBudget([{ role: 'system', content: 'x'.repeat(2500) }]));
  assert.throws(() =>
    assertWithinBudget([
      { role: 'system', content: 'ok' },
      { role: 'user', content: 'y'.repeat(2000) },
    ]),
  );
});

test('batchRowsForPrompt combines scoring rows instead of one call per row', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ id: i, address: `123 Main ${i}` }));
  const batches = batchRowsForPrompt(rows, (row) => `${row.id}|${row.address}|score please`, {
    header: 'Score these leads',
  });
  assert.ok(batches.length >= 1);
  assert.ok(batches.length < rows.length);
  assert.equal(batches.flat().length, rows.length);
});

test('daily token log increments request and token counts', async () => {
  resetMemoryTokenLog();
  await recordGrokUsage(null, { promptTokens: 10, completionTokens: 5, site: 'sms_opener' });
  await recordGrokUsage(null, { promptTokens: 20, completionTokens: 7, site: 'sms_opener' });
  const log = await readDailyTokenLog(null);
  assert.equal(log.requestCount, 2);
  assert.equal(log.promptTokens, 30);
  assert.equal(log.completionTokens, 12);
  assert.equal(log.totalTokens, 42);
});
