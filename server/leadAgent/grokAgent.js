import { grokChatMessages } from '../socialPosts/grokProvider.js';
import { isOptOutMessage } from './smsProvider.js';
import { personalizeOutbound } from './outboundMessage.js';
import {
  buildEscalationSmsReply,
  resolveCallbackOffer,
} from './escalationOps.js';
import { applyTokenBudget } from '../grok/tokenBudget.js';
import { resolveOutboundOpener } from '../unified/generateOpener.js';

function getXaiKey() {
  return process.env.XAI_API_KEY || process.env.GROK_API_KEY || '';
}

function buildSystemPrompt(business, lead) {
  return [
    `SMS agent for ${business.name || 'MacroREI'}.`,
    'Reply in ONE SMS under 320 characters. Plain text. One question max.',
    'If STOP, reply: Understood — removed. Reply START to opt back in.',
    'If they want a call or appointment, offer a callback. Do not invent prices.',
    lead?.propertyAddress ? `Property: ${String(lead.propertyAddress).slice(0, 80)}` : '',
    lead?.name ? `Lead: ${String(lead.name).slice(0, 40)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function shouldEscalate(inbound, business) {
  const lower = String(inbound || '').toLowerCase();
  return (business.escalationKeywords || []).some((kw) => lower.includes(String(kw).toLowerCase()));
}

export async function generateSmsReply({ business, lead, history, inbound }) {
  if (isOptOutMessage(inbound)) {
    return {
      reply: 'Understood — removed. Reply START to opt back in.',
      escalated: false,
      optedOut: true,
    };
  }

  if (shouldEscalate(inbound, business)) {
    const offer = resolveCallbackOffer(business);
    return {
      reply: buildEscalationSmsReply(business, offer),
      escalated: true,
      optedOut: false,
      scheduling: offer,
    };
  }

  if (business.agentEnabled === false) {
    return { reply: null, escalated: false, optedOut: false, paused: true };
  }

  const apiKey = getXaiKey();
  if (!apiKey) {
    return {
      reply: 'Thanks for your message — our team will get back to you soon.',
      escalated: false,
      optedOut: false,
      fallback: true,
    };
  }

  const lastOutbound = [...(history || [])].reverse().find((m) => m.role === 'assistant');
  const user = [
    lastOutbound?.text ? `Our last text: ${String(lastOutbound.text).slice(0, 160)}` : '',
    `Inbound: ${String(inbound || '').slice(0, 400)}`,
  ]
    .filter(Boolean)
    .join('\n');
  const guarded = applyTokenBudget(
    [
      { role: 'system', content: buildSystemPrompt(business, lead) },
      { role: 'user', content: user },
    ],
    { keepHistory: false },
  );

  const text = await grokChatMessages(apiKey, process.env.GROK_CHAT_MODEL || 'grok-3-mini', guarded.messages, {
    temperature: 0.4,
    max_tokens: 180,
    site: 'sms_reply',
    strictBudget: true,
  });
  const reply = String(text || '').trim().slice(0, 480);
  return { reply: reply || business.greeting, escalated: false, optedOut: false };
}

export async function generateFirstOutbound({ business, lead, db } = {}) {
  const fallback = personalizeOutbound(business, lead);
  const resolved = await resolveOutboundOpener({ db, business, lead, fallbackBody: fallback });
  return resolved.body;
}

export async function resolveFirstOutbound({ business, lead, db } = {}) {
  const fallback = personalizeOutbound(business, lead);
  return resolveOutboundOpener({ db, business, lead, fallbackBody: fallback });
}
