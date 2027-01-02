import React, { useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Plus, Search, Sparkles, Trash2, Upload } from 'lucide-react';
import type { PlaybookEntry } from '../types.ts';
import { downloadTextFile, escapeCsvCell } from '../lib/exportUtils.ts';

interface PlaybookViewProps {
  entries: PlaybookEntry[];
  onAdd: (entry: PlaybookEntry) => void;
  onAddMany: (entries: PlaybookEntry[]) => void;
  onRemove: (id: string) => void;
  onJumpToExplorer: (code: string) => void;
}

const STARTER_PLAYBOOK: Omit<PlaybookEntry, 'id' | 'createdAt'>[] = [
  {
    code: 'I13.0',
    description: 'Hypertensive heart & CKD w/ HF, stage 1–4',
    tip: 'Always pair with specific heart failure (I50.x) and CKD stage (N18.1–N18.4 or N18.9) codes.',
  },
  {
    code: 'E11.22',
    description: 'Type 2 diabetes mellitus w/ diabetic CKD',
    tip: 'Pair with N18.x stage code; add Z79.4 (insulin) or Z79.84 (oral/non-insulin) if long-term therapy is active.',
  },
  {
    code: 'I50.22',
    description: 'Chronic systolic (congestive) heart failure',
    tip: 'Verify acute vs chronic vs acute-on-chronic and systolic/diastolic type before locking M1021.',
  },
  {
    code: 'L89.152',
    description: 'Pressure ulcer of sacral region, stage 2',
    tip: 'Confirm site, laterality (if applicable), and highest documented stage. Ignore negated infection cues.',
  },
  {
    code: 'J44.1',
    description: 'COPD with (acute) exacerbation',
    tip: 'Sequence with Z99.81 when continuous or supplemental home oxygen is documented.',
  },
  {
    code: 'Z79.4',
    description: 'Long-term (current) use of insulin',
    tip: 'Assign with Type 2 diabetes (E11.x) when insulin is actively used. Do not assign for Type 1 (E10.x).',
  },
];

export function PlaybookView({ entries, onAdd, onAddMany, onRemove, onJumpToExplorer }: PlaybookViewProps) {
  const [filter, setFilter] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [tip, setTip] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.code.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        e.tip.toLowerCase().includes(q),
    );
  }, [entries, filter]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || !description.trim()) return;
    onAdd({
      id: `pb-${Date.now()}`,
      code: code.trim().toUpperCase(),
      description: description.trim(),
      tip: tip.trim() || 'Saved personal coding reminder.',
      createdAt: new Date().toISOString(),
    });
    setCode('');
    setDescription('');
    setTip('');
  };

  const handleLoadStarters = () => {
    const now = new Date().toISOString();
    const starters: PlaybookEntry[] = STARTER_PLAYBOOK.map((s, idx) => ({
      ...s,
      id: `pb-starter-${s.code}-${idx}`,
      createdAt: now,
    }));
    onAddMany(starters);
    setNotice('Loaded FY2027 home-health starter tips (duplicates skipped).');
  };

  const handleExportJson = () => {
    downloadTextFile('homecare-playbook.json', JSON.stringify(entries, null, 2), 'application/json;charset=utf-8');
  };

  const handleExportCsv = () => {
    const headers = ['Code', 'Description', 'Specificity Tip', 'Created At'];
    const rows = entries.map((item) =>
      [item.code, item.description, item.tip, item.createdAt].map(escapeCsvCell).join(','),
    );
    downloadTextFile('homecare-playbook.csv', [headers.map(escapeCsvCell).join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  };

  const handleImportJson = async (file: File) => {
    setNotice(null);
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      if (!Array.isArray(parsed)) {
        setNotice('Import file must be a JSON array of playbook entries.');
        return;
      }
      const now = new Date().toISOString();
      const valid: PlaybookEntry[] = parsed
        .map((raw, idx) => {
          const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
          const entryCode = String(obj.code ?? '').trim().toUpperCase();
          const entryDesc = String(obj.description ?? '').trim();
          const entryTip = String(obj.tip ?? '').trim() || 'Imported coding reminder.';
          if (!entryCode || !entryDesc) return null;
          return {
            id: `pb-imp-${Date.now()}-${idx}`,
            code: entryCode,
            description: entryDesc,
            tip: entryTip,
            createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
          };
        })
        .filter((x): x is PlaybookEntry => x !== null);
      if (valid.length === 0) {
        setNotice('No valid playbook entries found in the JSON file.');
        return;
      }
      onAddMany(valid);
      setNotice(`Imported ${valid.length} entry/entries from ${file.name} (duplicates skipped).`);
    } catch {
      setNotice('Unable to parse JSON file.');
    }
  };

  const handleCopy = async (id: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1400);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Personal Code Playbook</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Saved specificity reminders and high-frequency FY2027 home-health codes stored locally in your browser.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportJson(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={handleLoadStarters}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Starter Tips
          </button>
          <button
            type="button"
            onClick={() => importRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            Import JSON
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={entries.length === 0}
            className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={entries.length === 0}
            className="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-muted disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            JSON
          </button>
        </div>
      </div>

      {notice && <p className="text-xs text-ink-muted">{notice}</p>}

      <form onSubmit={handleSubmit} className="rounded-xl border border-line bg-surface p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <label className="md:col-span-2 block">
          <span className="text-xs font-medium text-ink-muted">Code</span>
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="I13.0"
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink focus:border-accent"
          />
        </label>
        <label className="md:col-span-4 block">
          <span className="text-xs font-medium text-ink-muted">Short description</span>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Hyp hrt & CKD w/ HF stage 1-4"
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent"
          />
        </label>
        <label className="md:col-span-4 block">
          <span className="text-xs font-medium text-ink-muted">Specificity tip</span>
          <input
            type="text"
            value={tip}
            onChange={(e) => setTip(e.target.value)}
            placeholder="Always pair with I50.x and N18.x"
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent"
          />
        </label>
        <button
          type="submit"
          className="md:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Entry
        </button>
      </form>

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter playbook..."
          className="w-full rounded-lg border border-line bg-surface pl-9 pr-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-accent"
        />
      </div>

      <div className="rounded-xl border border-line bg-surface divide-y divide-line">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-ink-muted">
            {entries.length === 0
              ? 'No saved codes yet. Click “Starter Tips” above, bookmark a diagnosis from Auto-Coder/Explorer, or add a custom tip.'
              : 'No playbook entries match your filter.'}
          </div>
        ) : (
          filtered.map((item) => (
            <div key={item.id} className="flex flex-wrap items-start justify-between gap-4 p-4 hover:bg-surface-muted/40">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <button
                    type="button"
                    onClick={() => onJumpToExplorer(item.code)}
                    className="font-mono text-sm font-semibold text-ink hover:text-accent tabular-nums cursor-pointer"
                  >
                    {item.code}
                  </button>
                  <span className="text-sm font-medium text-ink">{item.description}</span>
                </div>
                <p className="mt-1 text-xs text-ink-secondary">{item.tip}</p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopy(item.id, item.code)}
                  aria-label={`Copy ${item.code}`}
                  className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink cursor-pointer"
                >
                  {copiedId === item.id ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  aria-label={`Remove ${item.code}`}
                  className="rounded-md p-1.5 text-ink-muted hover:bg-surface-muted hover:text-red-600 cursor-pointer"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
