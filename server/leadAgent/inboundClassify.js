import { grokChatMessages } from '../socialPosts/grokProvider.js';
import { extractEmail, isOptOutText, keywordClassification, looksLikeSchedule } from './inboundPolicy.js';

const CLASSIFY_PROMPT = [
  'You classify one inbound SMS to Cody Sims at MacroREI.',
  'Return ONLY JSON with keys category, confidence, name, email, gaveTime, draft.',
  'Categories:',
  '- seller_interested: a homeowner wants to sell or talk about selling their house',
  '- seller_question: they ask about price, an offer, or terms. Put a short plain draft reply in draft. No links.',
  '- not_interested: they do not want to sell',
  '- opt_out: STOP, unsubscribe, do not text me, or wrong number',
  '- buyer: an investor wants deals or the buyers list',
  '- job_applicant: they ask about a job, cold calling, an ad, commission, or work',
  '- other: personal, friends, family, unrelated, or you are unsure',
  'confidence is a number from 0 to 1. If you are unsure, category must be other and confidence below 0.5.',
  'MacroREI buys houses for cash in western Oregon and recruits commission-only remote cold callers at 50% commission.',
  'Do not invent pay, bonuses, benefits, or promises.',
  'gaveTime is true only when they name a day or a clock time.',
  'name and email only when the text itself states them.',
].join('\n');

function parseClassification(text, inbound) {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return keywordClassification(inbound);
  try {
    const json = JSON.parse(raw.slice(start, end + 1));
    return {
      category: json.category,
      confidence: Number(json.confidence),
      name: String(json.name || '').slice(0, 120),
      email: extractEmail(json.email || ''),
      gaveTime: Boolean(json.gaveTime) || looksLikeSchedule(inbound),
      draft: String(json.draft || '').slice(0, 320),
    };
  } catch {
    return keywordClassification(inbound);
  }
}

export async function classifyInboundText(inbound) {
  const text = String(inbound || '');
  if (isOptOutText(text)) return keywordClassification(text);
  const apiKey = process.env.XAI_API_KEY || process.env.GROK_API_KEY || '';
  if (!apiKey) return keywordClassification(text);
  try {
    const model = process.env.GROK_CHAT_MODEL || 'grok-3-mini';
    const reply = await grokChatMessages(
      apiKey,
      model,
      [
        { role: 'system', content: CLASSIFY_PROMPT },
        { role: 'user', content: text.slice(0, 1000) },
      ],
      { temperature: 0, max_tokens: 280 },
    );
    return parseClassification(reply, text);
  } catch (err) {
    console.warn('[inbound] classify failed', err?.message || err);
    return keywordClassification(text);
  }
}
