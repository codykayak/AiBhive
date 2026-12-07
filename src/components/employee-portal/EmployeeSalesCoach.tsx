import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Calendar,
  ChevronRight,
  Crosshair,
  Loader2,
  MapPin,
  Phone,
  RefreshCw,
  Target,
  TrendingUp,
  X,
  Zap,
} from 'lucide-react';
import {
  dismissEmployeeCoachingBriefing,
  fetchEmployeeCoaching,
  saveEmployeeCoachingProspects,
  setEmployeeSalesFocus,
  type EmployeeCoachingSnapshot,
  type CoachingProspect,
} from '../../lib/employeePortalApi';
import { WEEKLY_SALES_PLAYBOOK } from '../../content/employeeSalesCoach';

type Props = {
  user: User;
  businessId?: string;
  compact?: boolean;
  onNavigatePanel?: (panel: string) => void;
};

function GoalRing({ label, current, target, pct }: { label: string; current: number; target: number; pct: number }) {
  const done = current >= target;
  return (
    <div
      className={`rounded-2xl border p-4 ${done ? 'border-emerald-500/40 bg-emerald-950/20' : 'border-white/10 bg-white/[0.03]'}`}
    >
      <p className="text-[10px] uppercase tracking-widest text-slate-500">{label}</p>
      <p className="text-2xl font-black mt-1 tabular-nums">
        {current}
        <span className="text-base font-semibold text-slate-500"> / {target}</span>
      </p>
      <div className="h-2 rounded-full bg-white/10 mt-3 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${done ? 'bg-emerald-400' : 'bg-bee-amber'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function newProspectId() {
  return `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const todayKey = () => new Date().toISOString().slice(0, 10);

export function EmployeeCoachBriefingBanner({
  coaching,
  onDismiss,
  onOpenCoach,
}: {
  coaching: EmployeeCoachingSnapshot;
  onDismiss: () => void;
  onOpenCoach?: () => void;
}) {
  if (!coaching.showBriefing) return null;
  const { briefing } = coaching;
  return (
    <div className="rounded-2xl border border-bee-amber/40 bg-gradient-to-r from-bee-amber/15 via-amber-950/30 to-transparent p-5 relative">
      <button
        type="button"
        onClick={onDismiss}
        className="absolute top-3 right-3 p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
        aria-label="Dismiss for today"
      >
        <X className="w-4 h-4" />
      </button>
      <p className="text-xs font-bold uppercase tracking-widest text-bee-amber flex items-center gap-2">
        <Zap className="w-4 h-4" /> Today&apos;s revenue focus
      </p>
      <h3 className="text-xl font-black mt-2 pr-8">{briefing.headline}</h3>
      <p className="text-sm text-amber-100/90 mt-2">{briefing.subhead}</p>
      <ul className="mt-3 space-y-1 text-sm text-slate-300">
        {briefing.lines.map((line) => (
          <li key={line}>• {line}</li>
        ))}
      </ul>
      <ul className="mt-4 space-y-2">
        {briefing.focusActions.map((a) => (
          <li key={a.id} className="flex gap-2 text-sm">
            <ChevronRight className="w-4 h-4 text-bee-amber shrink-0 mt-0.5" />
            <span>
              <strong className="text-white">{a.title}</strong>
              <span className="text-slate-400"> — {a.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      {onOpenCoach ? (
        <button
          type="button"
          onClick={onOpenCoach}
          className="mt-4 text-sm font-bold text-bee-amber hover:underline"
        >
          Open full sales coach →
        </button>
      ) : null}
    </div>
  );
}

export default function EmployeeSalesCoach({ user, businessId = 'macrorei', compact, onNavigatePanel }: Props) {
  const [coaching, setCoaching] = useState<EmployeeCoachingSnapshot | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState({
    company: '',
    contact: '',
    phone: '',
    email: '',
    segmentId: 'hvac-eugene',
    notes: '',
  });

  const reload = useCallback(async () => {
    const snap = await fetchEmployeeCoaching(user, businessId);
    setCoaching(snap);
    return snap;
  }, [user, businessId]);

  useEffect(() => {
    void reload().catch((e) => setError(e instanceof Error ? e.message : 'Could not load coach'));
  }, [reload]);

  const weekday = useMemo(() => {
    return new Date().toLocaleDateString(undefined, { weekday: 'long' });
  }, []);

  const weekPlan = useMemo(() => {
    if (weekday === 'Monday') return WEEKLY_SALES_PLAYBOOK[0];
    if (weekday === 'Thursday') return WEEKLY_SALES_PLAYBOOK[2];
    if (weekday === 'Friday') return WEEKLY_SALES_PLAYBOOK[3];
    return WEEKLY_SALES_PLAYBOOK[1];
  }, [weekday]);

  const dismissBriefing = async () => {
    setBusy('dismiss');
    try {
      await dismissEmployeeCoachingBriefing(user);
      setCoaching((c) => (c ? { ...c, showBriefing: false } : c));
    } finally {
      setBusy('');
    }
  };

  const addProspect = async () => {
    if (!coaching || !form.company.trim()) return;
    const day = todayKey();
    const next: CoachingProspect = {
      id: newProspectId(),
      company: form.company.trim(),
      contact: form.contact.trim(),
      phone: form.phone.trim(),
      email: form.email.trim(),
      segmentId: form.segmentId,
      status: 'new',
      notes: form.notes.trim(),
      addedOn: day,
      updatedOn: day,
    };
    setBusy('save');
    try {
      const prospects = [...coaching.prospects, next];
      await saveEmployeeCoachingProspects(user, prospects);
      setCoaching({ ...coaching, prospects });
      setForm({ company: '', contact: '', phone: '', email: '', segmentId: form.segmentId, notes: '' });
    } finally {
      setBusy('');
    }
  };

  const updateProspectStatus = async (id: string, status: CoachingProspect['status']) => {
    if (!coaching) return;
    const day = todayKey();
    const prospects = coaching.prospects.map((p) => (p.id === id ? { ...p, status, updatedOn: day } : p));
    setBusy('save');
    try {
      await saveEmployeeCoachingProspects(user, prospects);
      setCoaching({ ...coaching, prospects });
    } finally {
      setBusy('');
    }
  };

  const changeFocus = async (focus: 'both' | 'aibhive' | 'macrorei') => {
    setBusy('focus');
    try {
      await setEmployeeSalesFocus(user, focus);
      await reload();
    } finally {
      setBusy('');
    }
  };

  if (error) {
    return <p className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-sm text-amber-100">{error}</p>;
  }

  if (!coaching) {
    return (
      <div className="flex items-center gap-2 text-slate-400 py-8">
        <Loader2 className="w-5 h-5 animate-spin text-bee-amber" /> Loading sales coach…
      </div>
    );
  }

  const nudge = coaching.nudges[0];

  if (compact) {
    return (
      <div className="space-y-4">
        <EmployeeCoachBriefingBanner coaching={coaching} onDismiss={() => void dismissBriefing()} />
        {nudge ? (
          <motionNudge nudge={nudge} onNavigatePanel={onNavigatePanel} />
        ) : null}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {coaching.dailyGoals.slice(0, 3).map((g) => (
            <GoalRing key={g.id} label={g.label} current={g.current} target={g.target} pct={g.pct} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-bee-amber flex items-center gap-2">
            <Target className="w-4 h-4" /> Sales coach
          </p>
          <h2 className="text-2xl font-black mt-1">Daily & weekly client goals</h2>
          <p className="text-sm text-slate-400 mt-1">
            Hunt local service businesses for AiBhive phone AI — track calls, work your target list, book demos.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          {(['both', 'aibhive', 'macrorei'] as const).map((f) => (
            <button
              key={f}
              type="button"
              disabled={busy === 'focus'}
              onClick={() => void changeFocus(f)}
              className={`rounded-full px-3 py-1 text-xs font-bold border ${
                coaching.focus === f ? 'bg-bee-amber text-bee-black border-bee-amber' : 'border-white/20 text-slate-300'
              }`}
            >
              {f === 'both' ? 'B2B + MacroREI' : f === 'aibhive' ? 'AiBhive B2B' : 'MacroREI'}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void reload()}
            className="inline-flex items-center gap-1 rounded-xl border border-white/15 px-3 py-1.5 text-xs font-bold text-slate-300 hover:border-bee-amber/40"
          >
            <RefreshCw className="w-3 h-3" /> Refresh
          </button>
        </div>
      </div>

      <EmployeeCoachBriefingBanner
        coaching={coaching}
        onDismiss={() => void dismissBriefing()}
      />

      {coaching.nudges.map((n) => (
        <motionNudge key={n.id} nudge={n} onNavigatePanel={onNavigatePanel} />
      ))}

      <section className="rounded-2xl border border-white/10 p-4">
        <h3 className="font-bold flex items-center gap-2">
          <Calendar className="w-4 h-4 text-bee-amber" /> {weekPlan.day}: {weekPlan.theme}
        </h3>
        <ul className="mt-3 space-y-2 text-sm text-slate-300">
          {weekPlan.tasks.map((t) => (
            <li key={t} className="flex gap-2">
              <span className="text-bee-amber">□</span> {t}
            </li>
          ))}
        </ul>
      </section>

      <div className="grid md:grid-cols-2 gap-4">
        <GoalsSection title="Today" goals={coaching.dailyGoals} />
        <GoalsSection title="This week" goals={coaching.weeklyGoals} />
      </div>

      <section className="rounded-2xl border border-white/10 p-4">
        <h3 className="font-bold flex items-center gap-2">
          <Crosshair className="w-4 h-4 text-bee-amber" /> My target list ({coaching.prospects.length})
        </h3>
        <p className="text-xs text-slate-500 mt-1">Companies you chose to pursue — call from dialer or cell and log outcomes.</p>
        <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
          <input
            placeholder="Company *"
            value={form.company}
            onChange={(e) => setForm({ ...form, company: e.target.value })}
            className="rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm"
          />
          <input
            placeholder="Contact name"
            value={form.contact}
            onChange={(e) => setForm({ ...form, contact: e.target.value })}
            className="rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm"
          />
          <input
            placeholder="Phone"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
            className="rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm font-mono"
          />
          <input
            placeholder="Email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm"
          />
          <select
            value={form.segmentId}
            onChange={(e) => setForm({ ...form, segmentId: e.target.value })}
            className="rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm"
          >
            {coaching.playbooks.map((pb) => (
              <option key={pb.id} value={pb.id}>
                {pb.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy === 'save' || !form.company.trim()}
            onClick={() => void addProspect()}
            className="rounded-xl bg-bee-amber text-bee-black font-extrabold text-sm py-2 disabled:opacity-50"
          >
            Add prospect
          </button>
        </div>
        <div className="mt-4 overflow-auto max-h-64">
          <table className="w-full text-sm">
            <thead className="text-[10px] uppercase text-slate-500">
              <tr>
                <th className="text-left p-2">Company</th>
                <th className="text-left p-2">Contact</th>
                <th className="text-left p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {coaching.prospects.length ? (
                coaching.prospects.map((p) => (
                  <tr key={p.id} className="border-t border-white/5">
                    <td className="p-2 font-semibold">{p.company}</td>
                    <td className="p-2 text-slate-400">
                      {p.contact || '—'}
                      <br />
                      <span className="font-mono text-xs">{p.phone}</span>
                    </td>
                    <td className="p-2">
                      <select
                        value={p.status}
                        onChange={(e) => void updateProspectStatus(p.id, e.target.value as CoachingProspect['status'])}
                        className="rounded-lg bg-black/50 border border-white/10 text-xs px-2 py-1"
                      >
                        <option value="new">New</option>
                        <option value="contacting">Contacting</option>
                        <option value="demo_booked">Demo booked</option>
                        <option value="won">Won</option>
                        <option value="lost">Lost</option>
                      </select>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3} className="p-4 text-slate-500 text-center">
                    No targets yet — use a playbook below and add 5 companies.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="space-y-4">
        <h3 className="font-bold flex items-center gap-2">
          <MapPin className="w-4 h-4 text-bee-amber" /> Where to find clients & how to reach them
        </h3>
        {coaching.playbooks.map((pb) => (
          <details key={pb.id} className="rounded-2xl border border-white/10 bg-white/[0.02] group" open={pb.id === 'hvac-eugene'}>
            <summary className="cursor-pointer p-4 font-bold list-none flex items-center justify-between gap-2">
              <span>{pb.title}</span>
              <span className="text-xs font-normal text-slate-500">~{pb.weeklyTarget || '—'}/week</span>
            </summary>
            <div className="px-4 pb-4 space-y-4 text-sm">
              <p className="text-slate-300">
                <strong className="text-white">Offer:</strong> {pb.offer}
              </p>
              <p className="text-slate-400">{pb.idealCustomer}</p>
              <p className="rounded-xl bg-black/40 border border-bee-amber/20 p-3 font-mono text-xs text-slate-200 whitespace-pre-wrap">
                {pb.opener}
              </p>
              <div>
                <p className="text-xs uppercase text-slate-500 mb-2">Where to look</p>
                <ul className="space-y-2">
                  {pb.whereToFind.map((w) => (
                    <li key={w.label} className="rounded-xl border border-white/10 p-3">
                      <a href={w.url} target="_blank" rel="noopener noreferrer" className="text-bee-amber font-bold hover:underline">
                        {w.label}
                      </a>
                      <p className="text-slate-500 text-xs mt-1">{w.tip}</p>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="text-xs uppercase text-slate-500 mb-2">Best contact order</p>
                <ul className="space-y-1">
                  {pb.contactOrder.map((c) => (
                    <li key={`${c.channel}-${c.priority}`} className="flex flex-wrap gap-2 text-slate-300">
                      <span className="font-bold text-white">{c.priority}. {c.channel}</span>
                      <span className="text-slate-500">{c.when}</span>
                      <span>— {c.note}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </details>
        ))}
      </div>

      <section className="rounded-2xl border border-emerald-500/25 bg-emerald-950/15 p-4 flex flex-wrap gap-4 items-center">
        <TrendingUp className="w-8 h-8 text-emerald-400 shrink-0" />
        <div className="flex-1 min-w-[200px]">
          <p className="font-bold text-emerald-100">Close the loop</p>
          <p className="text-sm text-slate-300 mt-1">
            After any interested call, send{' '}
            <a href={coaching.resources.consultation} className="text-bee-amber underline" target="_blank" rel="noreferrer">
              book consultation
            </a>{' '}
            and mention the pilot offer ($1,500 setup).
          </p>
        </div>
        <a
          href={coaching.resources.phoneSolution}
          target="_blank"
          rel="noreferrer"
          className="rounded-xl border border-white/20 px-4 py-2 text-sm font-bold hover:border-bee-amber/40"
        >
          Solution page
        </a>
        {onNavigatePanel ? (
          <button
            type="button"
            onClick={() => onNavigatePanel('dialer')}
            className="inline-flex items-center gap-2 rounded-xl bg-bee-amber text-bee-black font-extrabold px-4 py-2 text-sm"
          >
            <Phone className="w-4 h-4" /> Dial now
          </button>
        ) : null}
      </section>
    </div>
  );
}

function GoalsSection({ title, goals }: { title: string; goals: EmployeeCoachingSnapshot['dailyGoals'] }) {
  return (
    <section className="rounded-2xl border border-white/10 p-4 space-y-3">
      <h3 className="font-bold">{title}</h3>
      {goals.map((g) => (
        <GoalRing key={g.id} label={g.label} current={g.current} target={g.target} pct={g.pct} />
      ))}
    </section>
  );
}

function motionNudge({
  nudge,
  onNavigatePanel,
}: {
  nudge: EmployeeCoachingSnapshot['nudges'][0];
  onNavigatePanel?: (panel: string) => void;
}) {
  const tone =
    nudge.severity === 'urgent'
      ? 'border-red-500/40 bg-red-950/25'
      : nudge.severity === 'warn'
        ? 'border-amber-500/40 bg-amber-950/25'
        : 'border-sky-500/30 bg-sky-950/20';
  return (
    <div className={`rounded-2xl border p-4 flex flex-wrap items-start gap-3 ${tone}`}>
      <AlertTriangle className={`w-5 h-5 shrink-0 ${nudge.severity === 'urgent' ? 'text-red-300' : 'text-amber-300'}`} />
      <div className="flex-1 min-w-[180px]">
        <p className="font-bold">{nudge.title}</p>
        <p className="text-sm text-slate-300 mt-1">{nudge.body}</p>
      </div>
      {onNavigatePanel && nudge.ctaPanel ? (
        <button
          type="button"
          onClick={() => onNavigatePanel(nudge.ctaPanel!)}
          className="rounded-xl bg-white/10 hover:bg-white/15 px-4 py-2 text-sm font-bold"
        >
          {nudge.cta}
        </button>
      ) : null}
    </div>
  );
}