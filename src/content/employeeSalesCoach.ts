/** Client-side labels for sales coach (server owns stats + playbooks). */

export const WEEKLY_SALES_PLAYBOOK = [
  {
    day: 'Monday',
    theme: 'Fill the funnel',
    tasks: [
      'Add 10 new prospects from Maps (HVAC or dental segment).',
      'Send 3 follow-up emails to last week’s warm leads.',
      'Book 1 demo slot on Cody’s calendar for Thu/Fri.',
    ],
  },
  {
    day: 'Tuesday–Wednesday',
    theme: 'Dial depth',
    tasks: [
      'Two 25-call power hours (log every disposition).',
      'Work callback queue before cold list.',
      'Text consultation link after any positive call.',
    ],
  },
  {
    day: 'Thursday',
    theme: 'Demos & pilots',
    tasks: [
      'Run scheduled demos — show missed-call → text thread.',
      'Offer pilot: $1,500 setup + $1,000 first month.',
      'Log demo outcome on prospect target.',
    ],
  },
  {
    day: 'Friday',
    theme: 'Close & coach',
    tasks: [
      'Ask every warm lead: "Can we start pilot Monday?"',
      'Complete shift notes with objections heard.',
      'Hit weekly call minimum before signing off.',
    ],
  },
] as const;

export const SALES_DAILY_CHECKLIST_EXTRA = [
  { id: 'coach-briefing', label: 'Read today’s sales coach briefing (Command center)' },
  { id: 'prospects-5', label: 'Add or update 5 prospect companies on target list' },
  { id: 'calls-25', label: 'Log 25+ calls with dispositions (power dialer)' },
  { id: 'consult-link', label: 'Send book-consultation link to at least 1 warm lead' },
  { id: 'demo-ask', label: 'Ask for a 15-minute demo on 3 calls' },
] as const;

export type ProspectStatus = 'new' | 'contacting' | 'demo_booked' | 'won' | 'lost';

export type CoachingProspect = {
  id: string;
  company: string;
  contact: string;
  phone: string;
  email: string;
  segmentId: string;
  status: ProspectStatus;
  notes: string;
  addedOn: string;
  updatedOn: string;
};