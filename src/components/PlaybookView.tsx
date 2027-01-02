import React, { useMemo, useState } from 'react';
import { Check, Copy, Plus, Search, Trash2 } from 'lucide-react';
import type { PlaybookEntry } from '../types.ts';

interface PlaybookViewProps {
  entries: PlaybookEntry[];
  onAdd: (entry: PlaybookEntry) => void;
  onRemove: (id: string) => void;
  onJumpToExplorer: (code: string) => void;
}

export function PlaybookView({ entries, onAdd, onRemove, onJumpToExplorer }: PlaybookViewProps) {
  const [filter, setFilter] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [tip, setTip] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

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
      <div className="border-b border-line pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Personal Code Playbook</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Saved specificity reminders and high-frequency FY2027 home-health codes stored locally in your browser.
        </p>
      </div>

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
              ? 'No saved codes yet. Bookmark any diagnosis from Auto-Coder or Code Explorer, or add a custom tip above.'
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
