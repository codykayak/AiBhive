import { grokChatMessages } from '../socialPosts/grokProvider.js';
import {
  assignVariant,
  clampOpener,
  fallbackOpener,
  openerMode,
  openerPrompts,
  OPENER_MAX_CHARS,
} from './abOpener.js';
import { readAbResults } from './abStore.js';

function xaiKey() {
  return process.env.XAI_API_KEY || process.env.GROK_API_KEY || '';
}

export async function generateOpenerVariant(variant, lead) {
  const fallback = fallbackOpener(variant, lead);
  const apiKey = xaiKey();
  if (!apiKey) return { body: fallback, source: 'fallback', variant };
  const prompts = openerPrompts(variant, lead);
  try {
    const text = await grokChatMessages(
      apiKey,
      process.env.GROK_CHAT_MODEL || 'grok-3-mini',
      [
        { role: 'system', content: prompts.system },
        { role: 'user', content: prompts.user },
      ],
      { temperature: 0.5, max_tokens: 60, site: 'sms_opener', strictBudget: true },
    );
    const body = clampOpener(text);
    if (!body || body.length >= OPENER_MAX_CHARS) return { body: fallback, source: 'fallback', variant };
    return { body, source: 'grok', variant };
  } catch (err) {
    console.warn('[ab] opener grok failed', err?.message || err);
    return { body: fallback, source: 'fallback', variant };
  }
}

export async function generateBothOpeners(lead) {
  const [property_fact, curiosity_gap] = await Promise.all([
    generateOpenerVariant('property_fact', lead),
    generateOpenerVariant('curiosity_gap', lead),
  ]);
  return { property_fact, curiosity_gap };
}

export async function resolveOutboundOpener({ db, business, lead, fallbackBody }) {
  if (openerMode(business) !== 'ab_test') {
    return { body: fallbackBody, variant: null, mode: 'standard' };
  }
  const status = await readAbResults(db);
  const variant = assignVariant(lead?.id || lead?.sourceLeadId, status.winner);
  const generated = await generateOpenerVariant(variant, lead);
  return { body: generated.body, variant, mode: 'ab_test', source: generated.source, abStatus: status };
}
