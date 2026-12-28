import { normalizePhone } from './smsProvider.js';
import { resolvePropertyAddress } from './outboundMessage.js';
import { getSerpApiKey } from '../intelCloudKeys.js';
import { grokChatMessages } from '../socialPosts/grokProvider.js';
import { applyTokenBudget } from '../grok/tokenBudget.js';

function extractPhones(text) {
  const raw = String(text || '');
  const matches = raw.match(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g) || [];
  return matches.map((m) => normalizePhone(m)).filter((p) => p.replace(/\D/g, '').length >= 10);
}

async function serpQuery(apiKey, q) {
  const url = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(q)}&api_key=${apiKey}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`SerpAPI ${res.status}`);
  const data = await res.json();
  const organic = data.organic_results || [];
  return organic.slice(0, 8).map((r) => `${r.title || ''} ${r.snippet || ''}`).join('\n');
}

async function parseContactsWithGrok(snippetBlob, lead) {
  const key = process.env.XAI_API_KEY || process.env.GROK_API_KEY;
  if (!key) return null;
  const address = resolvePropertyAddress(lead);
  const guarded = applyTokenBudget(
    [
      {
        role: 'system',
        content:
          'List up to 4 relatives or associates from snippets. Return ONLY JSON array [{"name":"...","phone":"+1...","relationship":"spouse|child|sibling|other"}]. Empty array if none.',
      },
      {
        role: 'user',
        content: `Owner ${lead.name || 'unknown'} at ${address}. Snippets: ${snippetBlob.slice(0, 900)}`,
      },
    ],
    { keepHistory: false },
  );

  let text = '';
  try {
    text = await grokChatMessages(key, 'grok-3-mini', guarded.messages, {
      temperature: 0.2,
      max_tokens: 220,
      site: 'relative_lookup',
      strictBudget: true,
    });
  } catch {
    return null;
  }
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const arr = JSON.parse(match[0]);
    return (Array.isArray(arr) ? arr : [])
      .map((row) => ({
        name: String(row.name || '').slice(0, 80),
        phone: normalizePhone(row.phone || ''),
        relationship: String(row.relationship || 'associate').slice(0, 40),
        source: 'serp+grok',
      }))
      .filter((c) => c.phone.replace(/\D/g, '').length >= 10);
  } catch {
    return [];
  }
}

function fallbackPhonesFromSnippets(snippetBlob) {
  const phones = [...new Set(extractPhones(snippetBlob))];
  return phones.slice(0, 3).map((phone, i) => ({
    name: '',
    phone,
    relationship: 'associate',
    source: 'serp_phone_regex',
  }));
}

export async function runRelativeLookup(lead, business) {
  const address = resolvePropertyAddress(lead);
  if (!address) return { ok: false, error: 'missing_address', contacts: [] };

  const apiKey = getSerpApiKey();
  if (!apiKey) {
    return { ok: false, error: 'SERPAPI_KEY not configured on server', contacts: [] };
  }

  const name = String(lead.name || '').trim();
  const queries = [
    `"${address}" Eugene Oregon relative phone`,
    name ? `"${name}" "${address}" family contact` : `"${address}" owner family phone Oregon`,
    `"${address}" whitepages OR truepeoplesearch OR fastpeoplesearch`,
  ];

  let blob = '';
  try {
    for (const q of queries) {
      blob += `\n---\n${q}\n${await serpQuery(apiKey, q)}`;
    }
  } catch (e) {
    return { ok: false, error: e.message || 'serp_failed', contacts: [] };
  }

  let contacts = await parseContactsWithGrok(blob, lead);
  if (!contacts?.length) contacts = fallbackPhonesFromSnippets(blob);

  contacts = contacts.filter((c) => normalizePhone(c.phone) !== normalizePhone(lead.phone));

  if (!contacts.length) {
    return { ok: false, error: 'no_contacts_found', contacts: [], rawChars: blob.length };
  }

  return { ok: true, contacts, rawChars: blob.length };
}
