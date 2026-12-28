#!/usr/bin/env node
/**
 * Idempotent migration of Lead Agent workspace leads (Oregon) plus optional
 * Columbia SC / buyer JSON files into unified Firestore collections:
 *   leads, buyers, outreach_log, ab_test_results
 *
 * Usage:
 *   node scripts/migrate-unified-firestore.mjs
 *   node scripts/migrate-unified-firestore.mjs --leads columbia.json --buyers buyers.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

function arg(name) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0) return process.argv[idx + 1];
  return '';
}

function readJson(file) {
  if (!file) return [];
  const abs = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
  const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw.leads)) return raw.leads;
  if (Array.isArray(raw.buyers)) return raw.buyers;
  if (Array.isArray(raw.rows)) return raw.rows;
  return [];
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
  });
}

const db = getFirestore();
const { migrateUnifiedFirestore } = await import('../server/unified/migrate.js');

const extraLeads = readJson(arg('--leads'));
const buyers = readJson(arg('--buyers'));

const result = await migrateUnifiedFirestore(db, {
  extraLeads,
  buyers,
  businessId: arg('--business') || 'macrorei',
});

console.log(JSON.stringify({ root, ...result }, null, 2));
