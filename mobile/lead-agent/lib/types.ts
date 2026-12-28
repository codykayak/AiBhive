export type Business = {
  id: string;
  name: string;
  tagline?: string;
  brandColor?: string;
  phoneDisplay?: string;
  phoneE164?: string;
  website?: string;
  dailySmsLimit?: number;
  dailySmsSuggested?: number;
  smsProvider?: 'phone' | 'twilio';
  twilioSid?: string;
  twilioFrom?: string;
  twilioTokenSet?: boolean;
  agentEnabled?: boolean;
  automationEnabled?: boolean;
  autoRepliesEnabled?: boolean;
  autoReplyDailyCap?: number;
  autoReplyMinConfidence?: number;
  autoReplyMaxPerContact?: number;
  autoReplyContactTags?: string[];
  minDelayMinutes?: number;
  maxDelayMinutes?: number;
  sendWindowStart?: number;
  sendWindowStartWeekend?: number;
  sendWindowEnd?: number;
  sendTimezone?: string;
  sendWindowTimezone?: string;
  smsOpenerMode?: 'standard' | 'ab_test';
  greeting?: string;
  outboundTemplate?: string;
  escalationKeywords?: string[];
  escalationMessage?: string;
  knowledge?: string;
  smsSentByDay?: Record<string, number>;
};

export type TracePhone = {
  number?: string;
  phone?: string;
  type?: string;
  dnc?: boolean;
  tcpa?: boolean;
  litigator?: boolean;
  blocked?: boolean;
  carrier?: string;
};

export type Relative = {
  name?: string;
  fullName?: string;
  firstName?: string;
  lastName?: string;
  relation?: string;
  age?: string | number | null;
  deceased?: boolean;
  phones?: TracePhone[];
  emails?: { email: string }[];
  addresses?: { street?: string; city?: string; state?: string; zip?: string }[];
};

export type Lead = {
  id: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  phone: string;
  phones?: string[];
  dialPhoneIndex?: number;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  mailAddress?: string;
  propertyAddress?: string;
  notes?: string;
  status?: 'new' | 'texted' | 'replied' | 'appointment' | 'dead';
  pipelineStage?: 'New' | 'Contacted' | 'Negotiating' | 'Under Contract' | 'Dead' | string;
  talkedTo?: boolean;
  agentPaused?: boolean;
  optedOut?: boolean;
  dnc?: boolean;
  needsHuman?: boolean;
  lastContactAt?: string;
  lastCallAt?: string;
  lastOutcome?: string;
  callbackAt?: string;
  listId?: string;
  listName?: string;
  deceased?: boolean;
  ownerAge?: string | number | null;
  relatives?: Relative[];
  linkedAddresses?: { street?: string; city?: string; state?: string; zip?: string }[];
  skipTrace?: {
    tracedAt?: string;
    hit?: boolean;
    deceased?: boolean;
    phones?: TracePhone[];
    emails?: { email: string }[];
    relatives?: Relative[];
    familyTracedAt?: string;
  };
  sellerDeal?: {
    askingPrice?: string;
    timeline?: string;
    condition?: string;
    occupancy?: string;
    notes?: string;
  };
  timeline?: { at: string; type: string; outcome?: string; note?: string; phone?: string }[];
};

export type LeadList = {
  id: string;
  name: string;
  leadCount?: number;
  stats?: { total: number; traced: number; called: number; hot: number; dnc: number };
  createdAt?: string;
  updatedAt?: string;
};

export type Message = {
  id: string;
  direction: 'inbound' | 'outbound';
  body: string;
  at?: string;
  automated?: boolean;
};

export type SmsTemplate = {
  id: string;
  label: string;
  body: string;
};
