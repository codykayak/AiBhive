import { grokChatMessages } from '../socialPosts/grokProvider.js';
import {
  classifyWithLeadContext,
  extractEmail,
  isCarrierBounceText,
  isOptOutText,
  looksLikeSchedule,
} from './inboundPolicy.js';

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
  '- carrier_bounce: a carrier delivery failure, not a person',
  '- other: personal, friends, family, unrelated, or you are unsure',
  'confidence is a number from 0 to 1. If you are unsure, category must be other and confidence below 0.5.',
  'If we already texted this homeowner asking whether they own the property and may sell, short replies like Yes, Ya, Yeah, Maybe, Sure, Call me, or Tell me more are seller_interested with confidence at least 0.9.',
  'Polite rejections such as "We own and we are not.", "Not interested", "Not selling", or "Already sold" are not_interested.',
  'Carrier notices such as "Message Blocking is active" are carrier_bounce, never a homeowner reply.',
  'MacroREI buys houses for cash in western Oregon and recruits commission-only remote cold callers at 50% commission.',
  'Do not invent pay, bonuses, benefits, or promises.',
  'gaveTime is true only when they name a day or a clock time.',
  'name and email only when the text itself states them.',
].join('\n');

function parseClassification(text, inbound, context) {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return classifyWithLeadContext(inbound, context);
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
    return classifyWithLeadContext(inbound, context);
  }
}

export async function classifyInboundText(inbound, context = {}) {
  const text = String(inbound || '');
  const ruled = classifyWithLeadContext(text, context);
  if (isOptOutText(text) || isCarrierBounceText(text)) return ruled;
  if (ruled.category !== 'other' && ruled.confidence >= 0.9) return ruled;
  const apiKey = process.env.XAI_API_KEY || process.env.GROK_API_KEY || '';
  if (!apiKey) return ruled;
  try {
    const model = process.env.GROK_CHAT_MODEL || 'grok-3-mini';
    const outbound = String(context.lastOutbound || '').slice(0, 160);
    const user = [
      context.knownOutreach ? 'Known homeowner we already texted about selling.' : 'Unknown or unsolicited sender.',
      outbound ? `Our last outbound text: ${outbound}` : '',
      `Inbound reply: ${text.slice(0, 400)}`,
    ]
      .filter(Boolean)
      .join('\n');
    const reply = await grokChatMessages(
      apiKey,
      model,
      [
        { role: 'system', content: CLASSIFY_PROMPT },
        { role: 'user', content: user },
      ],
      { temperature: 0, max_tokens: 280, site: 'inbound_classify', strictBudget: true },
    );
    const parsed = parseClassification(reply, text, context);
    if ((parsed.category === 'other' || Number(parsed.confidence) < 0.75) && ruled.category !== 'other') {
      return ruled;
    }
    return parsed;
  } catch (err) {
    console.warn('[inbound] classify failed', err?.message || err);
    return ruled;
  }
}
