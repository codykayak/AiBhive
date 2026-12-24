import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Lead, SmsTemplate } from './types';

export type { SmsTemplate };

const KEY = 'leadagent.smsTemplates';

export const DEFAULT_TEMPLATES: SmsTemplate[] = [
  {
    id: 'intro',
    label: 'Introduction',
    body: 'Hi {{firstName}}, this is MacroREI. I noticed your property at {{address}}. Are you open to a quick chat about an offer? Reply STOP to opt out.',
  },
  {
    id: 'followup',
    label: 'Follow-up',
    body: 'Hi {{firstName}}, following up about {{address}}. We buy houses as-is for cash. Interested? Reply STOP to opt out.',
  },
  {
    id: 'family',
    label: 'Family / probate',
    body: 'Hi {{firstName}}, I am trying to reach the family about {{address}}. If you handle the property, can we talk? Reply STOP to opt out.',
  },
  {
    id: 'missed',
    label: 'Missed call',
    body: 'Hi {{firstName}}, sorry we missed you about {{address}}. Call or text back when you can. Reply STOP to opt out.',
  },
];

export function mergeTemplate(body: string, lead: Lead, contactName?: string) {
  const name = String(contactName || lead.name || '').trim();
  const firstName = name.split(/\s+/)[0] || 'there';
  const address = lead.propertyAddress || [lead.address, lead.city, lead.state].filter(Boolean).join(', ') || 'your property';
  return body.replace(/\{\{firstName\}\}/g, firstName).replace(/\{\{address\}\}/g, address).replace(/\{\{name\}\}/g, name || 'there');
}

export async function loadTemplates(): Promise<SmsTemplate[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return DEFAULT_TEMPLATES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_TEMPLATES;
  } catch {
    return DEFAULT_TEMPLATES;
  }
}

export async function saveTemplates(templates: SmsTemplate[]) {
  await AsyncStorage.setItem(KEY, JSON.stringify(templates));
}
