/** Daily/weekly sales coaching for employee portal — goals, nudges, prospect playbooks. */

export const DEFAULT_SALES_GOALS = {
  dailyCalls: Number(process.env.EMPLOYEE_COACH_DAILY_CALLS) || 25,
  dailyConversations: Number(process.env.EMPLOYEE_COACH_DAILY_TALKED) || 4,
  dailyProspectTouches: 8,
  weeklyCalls: Number(process.env.EMPLOYEE_COACH_WEEKLY_CALLS) || 125,
  weeklyConversations: Number(process.env.EMPLOYEE_COACH_WEEKLY_TALKED) || 18,
  weeklyDemos: Number(process.env.EMPLOYEE_COACH_WEEKLY_DEMOS) || 3,
  weeklyNewProspects: 40,
};

const PACIFIC = 'America/Los_Angeles';

function dayKeyInTz(date = new Date(), timeZone = PACIFIC) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      date,
    );
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function weekdayIndexInTz(date = new Date(), timeZone = PACIFIC) {
  try {
    const wd = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(date);
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return map[wd] ?? new Date(date).getDay();
  } catch {
    return new Date(date).getDay();
  }
}

/** Last N calendar days (YYYY-MM-DD) ending today in tz. */
export function recentDayKeys(n = 7, timeZone = PACIFIC) {
  const keys = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    keys.push(dayKeyInTz(d, timeZone));
  }
  return keys;
}

export function sumDeskDays(profile, dayKeys) {
  const bucket = profile?.deskDays || {};
  let calls = 0;
  let texts = 0;
  for (const key of dayKeys) {
    const day = bucket[key] || {};
    calls += Number(day.calls || 0);
    texts += Number(day.texts || 0);
  }
  return { calls, texts };
}

export function filterLogsForEmployee(logs, { uid, email }, sinceIso) {
  const since = sinceIso ? new Date(sinceIso).getTime() : 0;
  const normEmail = String(email || '').toLowerCase();
  return logs.filter((log) => {
    if (since && log.at) {
      const t = new Date(log.at).getTime();
      if (!Number.isNaN(t) && t < since) return false;
    }
    if (uid && log.employeeUid === uid) return true;
    if (normEmail && String(log.employeeEmail || '').toLowerCase() === normEmail) return true;
    return false;
  });
}

export function aggregateCallStats(logs) {
  const byDisposition = {};
  let talked = 0;
  let callbacks = 0;
  for (const log of logs) {
    const disp = log.disposition || 'unknown';
    byDisposition[disp] = (byDisposition[disp] || 0) + 1;
    if (disp === 'talked') talked += 1;
    if (disp === 'callback') callbacks += 1;
  }
  const attempts = Object.entries(byDisposition).reduce(
    (sum, [k, v]) => sum + (k === 'skipped' ? 0 : Number(v)),
    0,
  );
  return {
    attempts,
    talked,
    callbacks,
    conversations: talked + callbacks,
    byDisposition,
  };
}

function pct(current, target) {
  if (!target || target <= 0) return 100;
  return Math.min(100, Math.round((current / target) * 100));
}

function googleMapsQuery(q) {
  return `https://www.google.com/maps/search/${encodeURIComponent(q)}`;
}

function googleSearch(q) {
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

/** Curated segments — where to hunt + how to reach (human sends; no spam bots). */
export function prospectPlaybooks(focus = 'both') {
  const b2b = [
    {
      id: 'hvac-eugene',
      title: 'HVAC & plumbing (local service)',
      offer: 'Missed-call AI text-back + appointment booking',
      idealCustomer: 'Owner or ops manager; 5–40 trucks; loses jobs when phones ring during installs.',
      weeklyTarget: 12,
      whereToFind: [
        {
          label: 'Google Maps — HVAC near Eugene',
          url: googleMapsQuery('HVAC contractor Eugene OR'),
          tip: 'Open each listing → website → look for a direct owner name on About/Team. Note businesses with no online booking.',
        },
        {
          label: 'Google — “hvac eugene” reviews no callback',
          url: googleSearch('hvac eugene reviews never called back'),
          tip: '1-star reviews mentioning “never called back” = perfect opener for speed-to-lead pitch.',
        },
        {
          label: 'BBB accredited contractors',
          url: googleSearch('site:bbb.org hvac eugene oregon'),
          tip: 'BBB pages often list owner name + business phone on one screen.',
        },
      ],
      contactOrder: [
        { channel: 'Phone', priority: 1, when: 'Tue–Thu 7:30–9am or 4–5pm', note: 'Call main line; ask for owner or service manager.' },
        { channel: 'Email', priority: 2, when: 'After voicemail', note: 'Subject: missed calls → booked jobs at [Company].' },
        { channel: 'LinkedIn', priority: 3, when: 'Same day', note: 'Connection note only — no pitch in connect request.' },
      ],
      opener:
        'Hi [Name] — quick question: when your team is on a job and a homeowner calls, what happens to that lead? We set up AI text-back in under a minute for shops like yours in Eugene.',
    },
    {
      id: 'dental-medspa',
      title: 'Dental & med spas',
      offer: 'After-hours SMS + consult booking',
      idealCustomer: 'Front desk manager or practice owner; high inbound call volume.',
      weeklyTarget: 10,
      whereToFind: [
        { label: 'Maps — cosmetic dental Eugene', url: googleMapsQuery('cosmetic dentist Eugene OR'), tip: 'Practices with Instagram but no chat widget = strong fit.' },
        { label: 'Maps — med spa Eugene', url: googleMapsQuery('med spa Eugene OR'), tip: 'Call during lunch hour; front desk often answers.' },
      ],
      contactOrder: [
        { channel: 'Phone', priority: 1, when: 'Mon/Wed 12–1pm', note: 'Ask for office manager.' },
        { channel: 'Contact form', priority: 2, when: 'If no answer', note: 'Keep under 80 words; ask for 10-minute demo only.' },
      ],
      opener:
        'Hi — when someone calls after you close, do they get a human text back or voicemail? We help Eugene practices book consults from missed calls automatically.',
    },
    {
      id: 'property-mgmt',
      title: 'Property managers & brokerages',
      offer: 'ManyDoors-style resident SMS + leasing speed-to-lead',
      idealCustomer: 'PM company 50+ doors or boutique brokerage with Zillow leads.',
      weeklyTarget: 8,
      whereToFind: [
        { label: 'Maps — property management Eugene', url: googleMapsQuery('property management Eugene OR'), tip: 'Check if they use AppFolio/Buildium — mention integration not replacement.' },
        { label: 'NARPM chapter directory', url: googleSearch('NARPM Oregon member directory property management'), tip: 'Regional lists often show direct emails.' },
      ],
      contactOrder: [
        { channel: 'Phone', priority: 1, when: 'Tue–Thu 9–11am', note: 'Leasing line often reaches the right person.' },
        { channel: 'Email', priority: 2, when: 'Follow-up', note: 'Link manydoorsai.com + one case metric if you have it.' },
      ],
      opener:
        'Hi [Name] — are missed leasing inquiries or after-hours maintenance texts a bottleneck? ManyDoors layers AI on the PMS you already run.',
    },
    {
      id: 'real-estate-investors',
      title: 'RE investors & wholesalers (AiBhive + MacroREI stack)',
      offer: 'Farm lists + paced SMS + Grok inbound',
      idealCustomer: 'Active investor doing 2+ deals/year; already buying lists.',
      weeklyTarget: 10,
      whereToFind: [
        { label: 'Meetup / REI groups Oregon', url: googleSearch('real estate investor meetup Eugene Portland Oregon'), tip: 'Attend one meeting; collect 5 cards; follow up within 24h.' },
        { label: 'Facebook groups', url: googleSearch('Oregon real estate investors facebook group'), tip: 'Answer questions publicly before DM — build trust first.' },
      ],
      contactOrder: [
        { channel: 'Phone', priority: 1, when: 'Morning', note: 'They live on speed-to-lead.' },
        { channel: 'SMS', priority: 2, when: 'Only if they gave number', note: 'Never cold SMS investors without consent.' },
      ],
      opener:
        'Hey [Name] — saw you’re active in [market]. We run paced owner SMS from your cell with Grok handling replies off macrorei.com — want a 10-minute walkthrough?',
    },
  ];

  const macrorei = [
    {
      id: 'farm-absentee',
      title: 'Absentee owner farm (MacroREI list work)',
      offer: 'Property-specific owner outreach for Cody',
      idealCustomer: 'Owner on your imported list with situs address + phone.',
      weeklyTarget: 0,
      whereToFind: [
        { label: 'Your Lead board / CSV import', url: 'https://aibhive.com/employee', tip: 'Command center → List import. Every row needs Property Address + Phone.' },
        { label: 'County assessor (Lane)', url: googleSearch('Lane County Oregon property owner search'), tip: 'Cross-check mailing vs situs for absentee flags.' },
      ],
      contactOrder: [
        { channel: 'Paced SMS', priority: 1, when: 'Automation window 9a–6p PT', note: 'Lead Agent or laptop dialer; honor caps.' },
        { channel: 'Phone', priority: 2, when: 'After text 24h+', note: 'Reference the exact address in first sentence.' },
      ],
      opener: 'Use MacroREI playbook scripts in portal → MacroREI tab.',
    },
  ];

  if (focus === 'macrorei') return macrorei;
  if (focus === 'aibhive') return b2b;
  return [...b2b, ...macrorei];
}

function buildNudges({ goals, today, week, weekDayIndex, hourLocal }) {
  const nudges = [];
  const weekProgress = weekDayIndex === 0 ? 0.15 : weekDayIndex / 5;
  const expectedWeekCalls = Math.round(goals.weeklyCalls * Math.min(1, weekProgress + 0.1));

  if (week.calls < expectedWeekCalls && weekDayIndex >= 1 && weekDayIndex <= 5) {
    const gap = expectedWeekCalls - week.calls;
    nudges.push({
      id: 'weekly-calls',
      severity: gap > 30 ? 'urgent' : 'warn',
      title: `Weekly calls: ${week.calls} / ${goals.weeklyCalls}`,
      body: `You're about ${gap} calls behind pace for this week. Block 45 minutes on the dialer and run power mode until you log ${Math.min(gap, 20)} more.`,
      cta: 'Open live dialer',
      ctaPanel: 'dialer',
    });
  }

  if (today.calls < goals.dailyCalls && hourLocal >= 11 && weekDayIndex >= 1 && weekDayIndex <= 5) {
    const gap = goals.dailyCalls - today.calls;
    nudges.push({
      id: 'daily-calls',
      severity: gap > 15 ? 'urgent' : 'info',
      title: `Today's calls: ${today.calls} / ${goals.dailyCalls}`,
      body: `Aim for ${gap} more logged calls before end of shift. Voicemails count — disposition everything so we track connect rate.`,
      cta: 'Start dialing',
      ctaPanel: 'dialer',
    });
  }

  if (week.conversations < Math.round(goals.weeklyConversations * weekProgress) && week.calls > 20) {
    nudges.push({
      id: 'connect-rate',
      severity: 'info',
      title: 'Need more live conversations',
      body: 'Try calling 7:30–9am and 4–5pm local time. Ask for the owner by name and lead with the missed-call pain point.',
      cta: 'Review scripts',
      ctaPanel: 'coach',
    });
  }

  return nudges;
}

function pickFocusActions({ focus, today, week, prospects }) {
  const openProspects = (prospects || []).filter((p) => p.status === 'new' || p.status === 'contacting').slice(0, 5);
  const actions = [];

  if (openProspects.length) {
    actions.push({
      id: 'work-list',
      title: `Call ${openProspects.length} prospect${openProspects.length === 1 ? '' : 's'} on your target list`,
      detail: openProspects.map((p) => p.company || p.contact).join(', '),
    });
  } else {
    actions.push({
      id: 'fill-list',
      title: 'Add 5 businesses to your target list',
      detail: 'Pick HVAC or dental segment → Maps search → copy owner name + main phone into My targets.',
    });
  }

  if (focus !== 'macrorei') {
    actions.push({
      id: 'demo-link',
      title: 'Send one /book-consultation link',
      detail: 'After any positive conversation, text: aibhive.com/book-consultation — Phone & SMS integration.',
    });
  }

  if (today.calls < 10) {
    actions.push({
      id: 'power-hour',
      title: 'Run a 25-call power hour',
      detail: 'Command center → Live dialer → enable power mode; log every disposition.',
    });
  } else if (week.conversations < 3) {
    actions.push({
      id: 'callbacks',
      title: 'Work callback queue first',
      detail: 'Callbacks due today beat cold calls — check Lead board filter.',
    });
  } else {
    actions.push({
      id: 'follow-up',
      title: 'Follow up 3 warm leads',
      detail: 'Sort lead board by recent activity; text or email with a specific time proposal.',
    });
  }

  return actions.slice(0, 4);
}

export function buildLoginBriefing(ctx) {
  const { displayName, goals, today, week, nudges, focusActions, companyRevenueGoal } = ctx;
  const first = String(displayName || 'team').split(/\s+/)[0];
  const topNudge = nudges[0];

  const headline = topNudge?.severity === 'urgent'
    ? topNudge.title
    : `Good shift, ${first} — here's how we earn clients today`;

  const lines = [
    companyRevenueGoal,
    `Today: ${today.calls}/${goals.dailyCalls} calls · ${today.conversations}/${goals.dailyConversations} conversations.`,
    `Week: ${week.calls}/${goals.weeklyCalls} calls · ${week.conversations}/${goals.weeklyConversations} live talks · target ${goals.weeklyDemos} demos booked.`,
  ];

  if (topNudge) lines.push(topNudge.body);

  return {
    headline,
    subhead: 'Primary offer: missed-call AI text-back — $1,500 setup + $2,000/mo. One client pays for the week.',
    lines,
    focusActions,
  };
}

export function buildEmployeeCoaching({
  user,
  profile = {},
  callLogs = [],
  businessId = 'macrorei',
  timeZone = PACIFIC,
}) {
  const goals = { ...DEFAULT_SALES_GOALS };
  const focus =
    profile.salesFocus === 'macrorei' || profile.salesFocus === 'aibhive'
      ? profile.salesFocus
      : businessId === 'macrorei'
        ? 'both'
        : 'aibhive';

  const todayKey = dayKeyInTz(new Date(), timeZone);
  const weekKeys = recentDayKeys(7, timeZone);
  const weekStartIso = `${weekKeys[0]}T00:00:00.000Z`;

  const deskWeek = sumDeskDays(profile, weekKeys);
  const todayDesk = sumDeskDays(profile, [todayKey]);

  const myLogsWeek = filterLogsForEmployee(callLogs, user, weekStartIso);
  const myStatsWeek = aggregateCallStats(myLogsWeek);
  const myLogsToday = myLogsWeek.filter((l) => dayKeyInTz(l.at ? new Date(l.at) : new Date(), timeZone) === todayKey);
  const myStatsToday = aggregateCallStats(myLogsToday);

  const today = {
    date: todayKey,
    calls: Math.max(todayDesk.calls, myStatsToday.attempts),
    texts: todayDesk.texts,
    conversations: myStatsToday.conversations,
    talked: myStatsToday.talked,
  };

  const week = {
    calls: Math.max(deskWeek.calls, myStatsWeek.attempts),
    texts: deskWeek.texts,
    conversations: myStatsWeek.conversations,
    talked: myStatsWeek.talked,
    callbacks: myStatsWeek.callbacks,
  };

  const weekDayIndex = weekdayIndexInTz(new Date(), timeZone);
  let hourLocal = 12;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: false }).formatToParts(
      new Date(),
    );
    const h = parts.find((p) => p.type === 'hour');
    hourLocal = h ? Number(h.value) : 12;
  } catch {
    hourLocal = new Date().getHours();
  }

  const prospects = Array.isArray(profile.coachingProspects) ? profile.coachingProspects.slice(0, 80) : [];
  const nudges = buildNudges({ goals, today, week, weekDayIndex, hourLocal });
  const focusActions = pickFocusActions({ focus, today, week, prospects });

  const briefing = buildLoginBriefing({
    displayName: profile.displayName || user.email,
    goals,
    today,
    week,
    nudges,
    focusActions,
    companyRevenueGoal:
      'Team goal: 5 retainer clients ($2k/mo) = $10k MRR — every conversation should ask for a 15-minute demo.',
  });

  const dismissedDate = profile.coachingBriefingDismissedDate;
  const showBriefing = dismissedDate !== todayKey;

  const dailyGoals = [
    { id: 'calls', label: 'Logged calls', current: today.calls, target: goals.dailyCalls },
    { id: 'conversations', label: 'Live conversations', current: today.conversations, target: goals.dailyConversations },
    { id: 'prospects', label: 'New prospects added', current: prospects.filter((p) => p.addedOn === todayKey).length, target: 5 },
  ].map((g) => ({ ...g, pct: pct(g.current, g.target) }));

  const weeklyGoals = [
    { id: 'w-calls', label: 'Weekly calls', current: week.calls, target: goals.weeklyCalls },
    { id: 'w-convos', label: 'Weekly conversations', current: week.conversations, target: goals.weeklyConversations },
    { id: 'w-demos', label: 'Demos booked (log in targets)', current: prospects.filter((p) => p.status === 'demo_booked' && weekKeys.includes(p.updatedOn)).length, target: goals.weeklyDemos },
  ].map((g) => ({ ...g, pct: pct(g.current, g.target) }));

  return {
    syncedAt: new Date().toISOString(),
    focus,
    goals,
    today,
    week,
    dailyGoals,
    weeklyGoals,
    nudges,
    focusActions,
    briefing,
    showBriefing,
    playbooks: prospectPlaybooks(focus),
    prospects,
    resources: {
      consultation: 'https://aibhive.com/book-consultation',
      phoneSolution: 'https://aibhive.com/solutions/phone-systems-ai-integration',
      realEstateSolution: 'https://aibhive.com/solutions/real-estate-ai-automation',
      prosLanding: 'https://aibhive.com/pros',
    },
  };
}