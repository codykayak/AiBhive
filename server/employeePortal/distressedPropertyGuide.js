/**
 * Employee distressed-property study guide — chunked retrieval for Grok chat.
 * Source: content/employee-distressed-property-guide.md
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MD_PATH = path.join(__dirname, '../../content/employee-distressed-property-guide.md');

const STATE_ALIASES = {
  oregon: 'OR',
  or: 'OR',
  washington: 'WA',
  wa: 'WA',
  california: 'CA',
  ca: 'CA',
  arizona: 'AZ',
  az: 'AZ',
  texas: 'TX',
  tx: 'TX',
  florida: 'FL',
  fl: 'FL',
};

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text) {
  const stop = new Set(['a', 'an', 'the', 'is', 'are', 'to', 'of', 'and', 'or', 'for', 'with', 'it', 'this', 'that', 'in', 'on']);
  return normalize(text)
    .split(/\s+/)
    .filter((t) => t.length > 2 && !stop.has(t));
}

let cache = { mtimeMs: 0, sections: [], states: [] };

function readRaw() {
  try {
    return fs.readFileSync(MD_PATH, 'utf8');
  } catch {
    return '';
  }
}

function parseStateCodeFromTitle(title) {
  const m = title.match(/\(([A-Z]{2})\)/);
  if (m) return m[1];
  const lower = title.toLowerCase();
  for (const [key, code] of Object.entries(STATE_ALIASES)) {
    if (lower.includes(key) && key.length > 2) return code;
  }
  return null;
}

function slugId(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

function loadSections() {
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(MD_PATH).mtimeMs;
  } catch {
    return cache;
  }
  if (cache.sections.length && cache.mtimeMs === mtimeMs) return cache;

  const raw = readRaw();
  const sections = [];
  const states = new Set();

  const parts = raw.split(/\n(?=## )/);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('## ')) continue;
    const lines = trimmed.split('\n');
    const title = lines[0].replace(/^##\s+/, '').trim();
    const body = lines.slice(1).join('\n').trim();
    const stateCode = parseStateCodeFromTitle(title);
    if (stateCode) states.add(stateCode);

    const subChunks = body.split(/\n(?=### )/);
    const parentId = slugId(title);
    if (subChunks.length <= 1) {
      sections.push({
        id: parentId,
        title,
        stateCode,
        text: body,
        level: 2,
      });
      continue;
    }
    sections.push({
      id: parentId,
      title,
      stateCode,
      text: body.split(/\n(?=### )/)[0].trim(),
      level: 2,
    });
    for (const sub of subChunks.slice(1)) {
      const subLines = sub.trim().split('\n');
      const subTitle = subLines[0].replace(/^###\s+/, '').trim();
      const subBody = subLines.slice(1).join('\n').trim();
      sections.push({
        id: `${parentId}--${slugId(subTitle)}`,
        title: `${title} — ${subTitle}`,
        stateCode,
        text: `${subTitle}\n\n${subBody}`,
        level: 3,
      });
    }
  }

  cache = {
    mtimeMs,
    sections,
    states: [...states].sort(),
  };
  return cache;
}

function scoreSection(section, query) {
  const q = normalize(query);
  if (!q) return 0;
  const blob = normalize([section.title, section.text, section.stateCode].filter(Boolean).join(' '));
  let score = 0;
  if (blob.includes(q)) score += 16;
  for (const t of tokens(query)) {
    if (blob.includes(t)) score += 2;
  }
  const qUpper = query.toUpperCase();
  if (section.stateCode && (qUpper.includes(section.stateCode) || normalize(query).includes(section.stateCode.toLowerCase()))) {
    score += 8;
  }
  for (const [alias, code] of Object.entries(STATE_ALIASES)) {
    if (section.stateCode === code && normalize(query).includes(alias)) score += 6;
  }
  if (/tax|delinquen|lien|certificate/i.test(query) && /tax/i.test(section.title + section.text)) score += 4;
  if (/bank|mortgage|trustee|judicial|non.?judicial/i.test(query) && /bank|mortgage|trustee|foreclosure/i.test(section.title + section.text)) {
    score += 4;
  }
  if (/probate|heir|inherited|death|estate/i.test(query) && /probate|heir/i.test(section.title + section.text)) score += 4;
  return score;
}

export function getDistressedGuideStates() {
  return loadSections().states;
}

export function getDistressedGuideMeta() {
  return {
    states: getDistressedGuideStates(),
    disclaimer:
      'Training material only — not legal advice. Laws change; owners should verify with county officials and licensed counsel.',
    guideVersion: 1,
  };
}

export function getDistressedGuideSectionByState(stateCode) {
  const code = String(stateCode || '').toUpperCase();
  const { sections } = loadSections();
  const match = sections.filter((s) => s.level === 2 && s.stateCode === code);
  if (!match.length) return null;
  const children = sections.filter((s) => s.stateCode === code);
  return {
    stateCode: code,
    title: match[0].title,
    sections: children.map((s) => ({
      id: s.id,
      title: s.title,
      text: s.text,
      level: s.level,
    })),
  };
}

export function searchDistressedGuide(query, { stateCode, limit = 5 } = {}) {
  const { sections } = loadSections();
  const code = stateCode ? String(stateCode).toUpperCase() : null;
  const ranked = sections
    .map((s) => ({ s, score: scoreSection(s, query) + (code && s.stateCode === code ? 10 : 0) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => r.s);

  if (ranked.length) return ranked;

  if (code) {
    const fallback = sections.filter((s) => s.stateCode === code).slice(0, limit);
    if (fallback.length) return fallback;
  }

  return sections.filter((s) => /disclaimer|vocabulary|cross-state|example questions/i.test(s.title)).slice(0, 3);
}

export function formatDistressedGuideForPrompt(chunks) {
  if (!chunks?.length) return '';
  const lines = chunks.map((c, i) => {
    const excerpt = String(c.text || '').slice(0, 900).trim();
    return `### Excerpt ${i + 1}: ${c.title}\n${excerpt}`;
  });
  return [
    '\n--- DISTRESSED PROPERTY GUIDE (retrieved excerpts; cite these; not legal advice) ---',
    lines.join('\n\n'),
    '--- END GUIDE EXCERPTS ---',
    'Rules: Answer using excerpts above when relevant. Always remind callers this is general training info, not legal advice. Never invent statutes or deadlines.',
  ].join('\n');
}

export function buildDistressedGuideChatContext(message, { stateCode } = {}) {
  const chunks = searchDistressedGuide(message, { stateCode, limit: 6 });
  return formatDistressedGuideForPrompt(chunks);
}