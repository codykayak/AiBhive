import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, MessageCircle, Scale } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  fetchDistressedGuideMeta,
  fetchDistressedGuideState,
  type DistressedGuideStatePayload,
} from '../../lib/employeePortalApi';

type Props = {
  user: User;
  onAskAi: (question: string, stateCode?: string) => void;
};

const STATE_LABELS: Record<string, string> = {
  OR: 'Oregon',
  WA: 'Washington',
  CA: 'California',
  AZ: 'Arizona',
  TX: 'Texas',
  FL: 'Florida',
};

function renderMarkdownLite(text: string) {
  const blocks = text.split(/\n\n+/);
  return blocks.map((block, i) => {
    const trimmed = block.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('- ')) {
      const items = trimmed.split('\n').filter((l) => l.startsWith('- '));
      return (
        <ul key={i} className="list-disc pl-5 space-y-1 text-sm text-slate-300">
          {items.map((item, j) => (
            <li key={j}>{item.replace(/^-\s+/, '').replace(/\*\*/g, '')}</li>
          ))}
        </ul>
      );
    }
    if (trimmed.startsWith('*“') || trimmed.startsWith('*')) {
      return (
        <p key={i} className="text-sm text-emerald-100/90 italic border-l-2 border-emerald-500/40 pl-3">
          {trimmed.replace(/^\*|\*$/g, '')}
        </p>
      );
    }
    return (
      <p key={i} className="text-sm text-slate-300 leading-relaxed">
        {trimmed.replace(/\*\*/g, '')}
      </p>
    );
  });
}

export default function EmployeeDistressedPropertyGuide({ user, onAskAi }: Props) {
  const [states, setStates] = useState<string[]>([]);
  const [disclaimer, setDisclaimer] = useState('');
  const [selected, setSelected] = useState('OR');
  const [content, setContent] = useState<DistressedGuideStatePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const meta = await fetchDistressedGuideMeta(user);
        if (cancelled) return;
        setStates(meta.states);
        setDisclaimer(meta.disclaimer);
        if (meta.states.includes('OR')) setSelected('OR');
        else if (meta.states[0]) setSelected(meta.states[0]);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load guide');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const loadState = useCallback(
    async (code: string) => {
      setLoading(true);
      setError('');
      try {
        const data = await fetchDistressedGuideState(user, code);
        setContent(data);
      } catch (e) {
        setContent(null);
        setError(e instanceof Error ? e.message : 'Could not load state section');
      } finally {
        setLoading(false);
      }
    },
    [user],
  );

  useEffect(() => {
    if (!selected) return;
    void loadState(selected);
  }, [selected, loadState]);

  const askSamples = [
    `In ${STATE_LABELS[selected] || selected}, what's the difference between tax delinquency and bank foreclosure?`,
    `Probate and heirship — what should I ask without giving legal advice? (${selected})`,
    `Empathy script for a homeowner who got a sale notice (${selected})`,
  ];

  if (error && !content) {
    return (
      <div className="rounded-2xl border border-red-500/30 bg-red-950/30 p-6 text-red-100 text-sm">{error}</div>
    );
  }

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-black flex items-center gap-2">
          <Scale className="w-7 h-7 text-bee-amber" /> Distressed property study guide
        </h2>
        <p className="text-slate-400 text-sm mt-2 max-w-2xl">
          Tax sales, bank foreclosures, and probate/heirship basics for homeowner conversations. Use{' '}
          <strong className="text-white font-semibold">Ask AI</strong> for live Q&amp;A grounded in this guide.
        </p>
      </div>

      <div className="rounded-2xl border border-amber-500/35 bg-amber-950/25 p-4 flex gap-3">
        <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="text-sm text-amber-100/90 leading-relaxed">
          <p className="font-bold text-amber-200">Not legal advice</p>
          <p className="mt-1">{disclaimer}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {states.map((code) => (
          <button
            key={code}
            type="button"
            onClick={() => setSelected(code)}
            className={`rounded-full px-4 py-2 text-sm font-bold transition-colors ${
              selected === code ? 'bg-bee-amber text-bee-black' : 'bg-white/5 text-slate-300 hover:bg-white/10'
            }`}
          >
            {STATE_LABELS[code] || code}{' '}
            {code === 'OR' ? <span className="text-[10px] opacity-80">· MacroREI</span> : null}
          </button>
        ))}
      </div>

      {loading && !content ? (
        <div className="flex items-center gap-2 text-slate-400 py-8">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading {STATE_LABELS[selected] || selected}…
        </div>
      ) : null}

      {content ? (
        <div className="space-y-6">
          <h3 className="text-xl font-bold text-white">{content.title}</h3>
          {content.sections
            .filter((s) => s.level === 3 || (s.level === 2 && s.text.length > 40))
            .map((s) => (
              <div key={s.id} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-3">
                <h4 className="font-bold text-bee-amber text-sm uppercase tracking-wide">
                  {s.title.includes('—') ? s.title.split('—').slice(1).join('—').trim() : s.title}
                </h4>
                {renderMarkdownLite(s.text)}
              </div>
            ))}
        </div>
      ) : null}

      <div className="rounded-2xl border border-sky-500/30 bg-sky-950/20 p-5">
        <p className="font-bold text-sky-200 flex items-center gap-2">
          <MessageCircle className="w-5 h-5" /> Query with AI
        </p>
        <p className="text-sm text-slate-400 mt-2">
          Opens the employee assistant with your question. Answers pull retrieved sections from this guide.
        </p>
        <EdgeLinkList items={askSamples} onPick={(q) => onAskAi(q, selected)} />
      </div>
    </section>
  );
}

function EdgeLinkList({ items, onPick }: { items: string[]; onPick: (q: string) => void }) {
  return (
    <ul className="mt-4 space-y-2">
      {items.map((q) => (
        <li key={q}>
          <button
            type="button"
            onClick={() => onPick(q)}
            className="text-left w-full text-sm text-sky-200 hover:text-white rounded-xl border border-white/10 px-3 py-2 hover:border-sky-400/40 transition-colors"
          >
            {q}
          </button>
        </li>
      ))}
    </ul>
  );
}