import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import {
  BookmarkCheck,
  Plus,
  Trash2,
  Pencil,
  Copy,
  Check,
  Download,
  Upload,
  Search,
  Sparkles,
  FileText,
  X,
  ImagePlus,
} from 'lucide-react';

import {
  PLAYBOOK_STORAGE_KEY,
  loadPlaybookRules,
  makePlaybookRuleId,
  matchNoteAgainstPlaybook,
} from '../lib/playbook';
import type { PersonalRule, PlaybookSystem } from '../lib/playbook';
import { extractTextFromImageFile } from '../lib/ocr';

export type { PersonalRule };

const CATEGORIES = ['General', 'Diabetes', 'Cardiac', 'Wound', 'Respiratory', 'Renal', 'Medications', 'Mobility'];

const STARTER_RULES: Omit<PersonalRule, 'id' | 'updatedAt'>[] = [
  {
    triggers: ['diabetic foot ulcer', 'dfu'],
    primaryCode: 'E11.621',
    secondaryCodes: ['L97.519', 'Z79.4'],
    system: 'ICD-10-CM',
    category: 'Wound',
    note: 'Verify laterality and ulcer depth/severity for L97.x; add Z79.4 only if long-term insulin is documented.',
  },
  {
    triggers: ['hfref', 'systolic heart failure', 'chronic systolic chf'],
    primaryCode: 'I50.22',
    secondaryCodes: ['I11.0'],
    system: 'ICD-10-CM',
    category: 'Cardiac',
    note: 'If hypertension is also documented, use I11.0 (or I13.x with CKD) before I50.22 per coding sequencing.',
  },
  {
    triggers: ['copd exacerbation', 'acute exacerbation of copd'],
    primaryCode: 'J44.1',
    secondaryCodes: ['Z99.81'],
    system: 'ICD-10-CM',
    category: 'Respiratory',
    note: 'Confirm dependence on supplemental oxygen before adding Z99.81.',
  },
];

function escapeCsv(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function PersonalCodesView() {
  const [rules, setRules] = useState<PersonalRule[]>(() => loadPlaybookRules());

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [triggersInput, setTriggersInput] = useState('');
  const [primaryCodeInput, setPrimaryCodeInput] = useState('');
  const [secondaryCodesInput, setSecondaryCodesInput] = useState('');
  const [systemInput, setSystemInput] = useState<PlaybookSystem>('ICD-10-CM');
  const [categoryInput, setCategoryInput] = useState('General');
  const [noteInput, setNoteInput] = useState('');
  const [formError, setFormError] = useState('');

  const [testNote, setTestNote] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [ocrStatus, setOcrStatus] = useState<{ label: string; percent: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ocrInputRef = useRef<HTMLInputElement | null>(null);

  const handleOcrUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await extractTextFromImageFile(file, (label, percent) => {
        setOcrStatus({ label, percent });
      });
      setTestNote(text);
      flashStatus(`Read ${text.length} characters locally from ${file.name}.`);
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : 'OCR failed on that image.');
    } finally {
      setOcrStatus(null);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem(PLAYBOOK_STORAGE_KEY, JSON.stringify(rules));
    } catch {
      // ignore storage quota errors
    }
  }, [rules]);

  const flashStatus = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => setStatusMsg((prev) => (prev === msg ? '' : prev)), 2600);
  };

  const resetForm = () => {
    setEditingId(null);
    setTriggersInput('');
    setPrimaryCodeInput('');
    setSecondaryCodesInput('');
    setSystemInput('ICD-10-CM');
    setCategoryInput('General');
    setNoteInput('');
    setFormError('');
    setShowForm(false);
  };

  const startEdit = (rule: PersonalRule) => {
    setEditingId(rule.id);
    setTriggersInput(rule.triggers.join(', '));
    setPrimaryCodeInput(rule.primaryCode);
    setSecondaryCodesInput(rule.secondaryCodes.join(', '));
    setSystemInput(rule.system);
    setCategoryInput(rule.category);
    setNoteInput(rule.note);
    setFormError('');
    setShowForm(true);
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    const triggers = triggersInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const primaryCode = primaryCodeInput.trim().toUpperCase();
    const secondaryCodes = secondaryCodesInput
      .split(',')
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);

    if (triggers.length === 0) {
      setFormError('Enter at least one trigger phrase.');
      return;
    }
    if (!primaryCode) {
      setFormError('Enter a primary code.');
      return;
    }

    const updatedAt = new Date().toISOString().slice(0, 10);
    if (editingId) {
      setRules((prev) =>
        prev.map((r) =>
          r.id === editingId
            ? { ...r, triggers, primaryCode, secondaryCodes, system: systemInput, category: categoryInput, note: noteInput.trim(), updatedAt }
            : r,
        ),
      );
      flashStatus(`Updated recommendation for ${primaryCode}.`);
    } else {
      setRules((prev) => [
        {
          id: makePlaybookRuleId(),
          triggers,
          primaryCode,
          secondaryCodes,
          system: systemInput,
          category: categoryInput,
          note: noteInput.trim(),
          updatedAt,
        },
        ...prev,
      ]);
      flashStatus(`Saved ${primaryCode} to My Playbook.`);
    }
    resetForm();
  };

  const handleDelete = (id: string) => {
    setRules((prev) => prev.filter((r) => r.id !== id));
    if (editingId === id) resetForm();
  };

  const loadStarters = () => {
    const today = new Date().toISOString().slice(0, 10);
    const next = STARTER_RULES.map((r) => ({ ...r, id: makePlaybookRuleId(), updatedAt: today }));
    setRules((prev) => [...next, ...prev]);
    flashStatus('Added 3 starter coding rules (edit or remove anytime).');
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(rules, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my-personal-recommendations.json';
    a.click();
    URL.revokeObjectURL(url);
    flashStatus('Exported JSON backup.');
  };

  const exportCsv = () => {
    const header = ['System', 'Category', 'Triggers', 'Primary Code', 'Secondary Codes', 'Personal Note', 'Updated'].join(',');
    const lines = rules.map((r) =>
      [
        escapeCsv(r.system),
        escapeCsv(r.category),
        escapeCsv(r.triggers.join('; ')),
        escapeCsv(r.primaryCode),
        escapeCsv(r.secondaryCodes.join('; ')),
        escapeCsv(r.note),
        escapeCsv(r.updatedAt),
      ].join(','),
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my-personal-recommendations.csv';
    a.click();
    URL.revokeObjectURL(url);
    flashStatus('Exported CSV.');
  };

  const handleImportJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) throw new Error('File must contain a JSON array of rules.');
      const imported: PersonalRule[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const primaryCode = typeof obj.primaryCode === 'string' ? obj.primaryCode.trim().toUpperCase() : '';
        const triggers = Array.isArray(obj.triggers)
          ? obj.triggers.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())
          : [];
        if (!primaryCode || triggers.length === 0) continue;
        const secondaryCodes = Array.isArray(obj.secondaryCodes)
          ? obj.secondaryCodes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim().toUpperCase())
          : [];
        const sys: PlaybookSystem =
          obj.system === 'ICD-11 MMS' ? 'ICD-11 MMS' : obj.system === 'Custom' ? 'Custom' : 'ICD-10-CM';
        imported.push({
          id: makePlaybookRuleId(),
          triggers,
          primaryCode,
          secondaryCodes,
          system: sys,
          category: typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : 'General',
          note: typeof obj.note === 'string' ? obj.note.trim() : '',
          updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString().slice(0, 10),
        });
      }
      if (imported.length === 0) {
        flashStatus('No valid recommendation rules found in that file.');
        return;
      }
      setRules((prev) => [...imported, ...prev]);
      flashStatus(`Imported ${imported.length} recommendation rule(s).`);
    } catch (err) {
      flashStatus(err instanceof Error ? err.message : 'Could not parse JSON file.');
    }
  };

  const availableCategories = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const r of rules) set.add(r.category);
    return Array.from(set);
  }, [rules]);

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rules.filter((r) => {
      if (categoryFilter !== 'All' && r.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        r.primaryCode.toLowerCase().includes(q) ||
        r.secondaryCodes.some((c) => c.toLowerCase().includes(q)) ||
        r.triggers.some((t) => t.toLowerCase().includes(q)) ||
        r.note.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q)
      );
    });
  }, [rules, search, categoryFilter]);

  const noteMatches = useMemo(() => matchNoteAgainstPlaybook(testNote, rules), [rules, testNote]);

  const allMatchedCodes = useMemo(() => {
    const unique = new Set<string>();
    for (const m of noteMatches) {
      if (m.cautions.length > 0) continue;
      unique.add(m.rule.primaryCode);
      for (const sc of m.rule.secondaryCodes) unique.add(sc);
    }
    return Array.from(unique);
  }, [noteMatches]);

  return (
    <div className="space-y-6 hc-fade-up">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            My Personal Code Playbook
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Save your own recommended codes, companion pairings, and sequencing notes. Runs 100% in your browser—works offline and on GitHub Pages.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImportJson(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" />
            Import JSON
          </button>
          <button
            type="button"
            onClick={exportJson}
            disabled={rules.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            JSON
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={rules.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => {
              if (showForm && !editingId) {
                resetForm();
              } else {
                resetForm();
                setShowForm(true);
              }
            }}
            className="hc-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Rule
          </button>
        </div>
      </div>

      {statusMsg && (
        <p className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs font-medium text-emerald-800">
          {statusMsg}
        </p>
      )}

      {/* Privacy & GitHub Pages note */}
      <section className="hc-kpi hc-kpi-amber p-4 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-0.5">
          <p className="text-xs font-semibold text-slate-900">
            Browser-Local Storage &amp; GitHub Pages Ready
          </p>
          <p className="text-xs text-slate-600">
            Rules and pasted test text stay only on this device in your browser. Never commit real patient notes to a public GitHub repository.
          </p>
        </div>
        <span className="font-mono text-xs font-semibold text-amber-800 tabular-nums whitespace-nowrap shrink-0">
          {rules.length} {rules.length === 1 ? 'rule' : 'rules'} saved
        </span>
      </section>

      {showForm && (
        <form onSubmit={handleSave} className="rounded-xl border border-teal-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              {editingId ? 'Edit Personal Recommendation' : 'New Personal Recommendation'}
            </h2>
            <button
              type="button"
              onClick={resetForm}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              aria-label="Close form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {formError && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{formError}</p>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="sm:col-span-2 lg:col-span-3 space-y-1">
              <span className="text-xs font-medium text-slate-700">Trigger Phrase(s) (comma-separated)</span>
              <input
                type="text"
                value={triggersInput}
                onChange={(e) => setTriggersInput(e.target.value)}
                placeholder="e.g. diabetic foot ulcer, dfu"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="space-y-1">
              <span className="text-xs font-medium text-slate-700">Primary Code</span>
              <input
                type="text"
                value={primaryCodeInput}
                onChange={(e) => setPrimaryCodeInput(e.target.value)}
                placeholder="e.g. E11.621 or 5A11"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <label className="space-y-1">
              <span className="text-xs font-medium text-slate-700">Secondary / Companion Codes</span>
              <input
                type="text"
                value={secondaryCodesInput}
                onChange={(e) => setSecondaryCodesInput(e.target.value)}
                placeholder="e.g. L97.519, Z79.4"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-xs font-medium text-slate-700">System</span>
                <select
                  value={systemInput}
                  onChange={(e) => setSystemInput(e.target.value as PlaybookSystem)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="ICD-10-CM">ICD-10-CM</option>
                  <option value="ICD-11 MMS">ICD-11 MMS</option>
                  <option value="Custom">Custom</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-xs font-medium text-slate-700">Category</span>
                <select
                  value={categoryInput}
                  onChange={(e) => setCategoryInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>
            </div>

            <label className="sm:col-span-2 lg:col-span-3 space-y-1">
              <span className="text-xs font-medium text-slate-700">Personal Coding Note / Sequencing Tip</span>
              <textarea
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                rows={2}
                placeholder="Reminder about specificity, laterality, sequencing, or payer edits…"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={resetForm}
              className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="hc-btn-primary rounded-lg px-4 py-2 text-xs font-medium cursor-pointer"
            >
              {editingId ? 'Save Changes' : 'Save Recommendation'}
            </button>
          </div>
        </form>
      )}

      {/* Test note matcher (100% client-side) */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-semibold text-slate-900">
              Match Your Playbook Against Note Text
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={ocrInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.bmp,image/png,image/jpeg,image/webp,image/bmp"
              onChange={(e) => void handleOcrUpload(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => ocrInputRef.current?.click()}
              disabled={Boolean(ocrStatus)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              {ocrStatus ? 'Reading OCR…' : 'Scan Photo (OCR)'}
            </button>
            {allMatchedCodes.length > 0 && (
              <button
                type="button"
                onClick={() => void copyText('matched', allMatchedCodes.join(', '))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100 cursor-pointer whitespace-nowrap shrink-0"
              >
                {copiedKey === 'matched' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedKey === 'matched' ? 'Copied' : `Copy ${allMatchedCodes.length} Code(s)`}
              </button>
            )}
          </div>
        </div>

        {ocrStatus && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 space-y-1">
            <div className="flex items-center justify-between text-xs font-medium text-sky-900">
              <span>{ocrStatus.label}</span>
              <span className="font-mono tabular-nums">{ocrStatus.percent}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-sky-200/70">
              <div
                className="h-full rounded-full bg-gradient-to-r from-teal-600 to-sky-600 transition-all duration-150"
                style={{ width: `${ocrStatus.percent}%` }}
              />
            </div>
          </div>
        )}

        <textarea
          value={testNote}
          onChange={(e) => setTestNote(e.target.value)}
          rows={3}
          placeholder="Paste a synthetic note snippet here — or tap Scan Photo (OCR) to read a chart image locally in your browser…"
          className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
        />

        {testNote.trim() && noteMatches.length === 0 && (
          <p className="text-xs text-slate-500">
            No rules from your playbook matched this snippet. Add a rule or adjust your trigger phrases.
          </p>
        )}

        {noteMatches.length > 0 && (
          <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
            {noteMatches.map((m) => {
              const codeStr = [m.rule.primaryCode, ...m.rule.secondaryCodes].join(', ');
              return (
                <div key={m.rule.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-teal-900 tabular-nums">{codeStr}</span>
                      <span className="text-[11px] text-slate-500">({m.rule.system})</span>
                      {m.cautions.length > 0 && (
                        <span className="text-[11px] font-medium text-amber-800">
                          Review: {m.cautions.join(', ')}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600">
                      Matched “{m.matchedPhrase}”{m.rule.note ? ` · ${m.rule.note}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(`match-${m.rule.id}`, codeStr)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedKey === `match-${m.rule.id}` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === `match-${m.rule.id}` ? 'Copied' : 'Copy'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Filter bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by phrase, code, or note…"
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
          />
        </label>

        <div className="flex flex-wrap items-center gap-1.5">
          {availableCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                categoryFilter === cat
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-200/70 text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Rules list */}
      {rules.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-3">
          <BookmarkCheck className="mx-auto h-8 w-8 text-teal-600" />
          <h3 className="text-sm font-semibold text-slate-900">Your personal playbook is empty</h3>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Add your own preferred primary and companion codes, import a JSON backup, or load 3 editable starter examples to test instant browser matching.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="hc-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add First Rule
            </button>
            <button
              type="button"
              onClick={loadStarters}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-600" />
              Load 3 Starter Examples
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 whitespace-nowrap">Codes</th>
                  <th className="px-4 py-2.5">Triggers &amp; Note</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">System / Category</th>
                  <th className="px-4 py-2.5 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRules.map((rule) => {
                  const codeStr = [rule.primaryCode, ...rule.secondaryCodes].join(', ');
                  return (
                    <tr key={rule.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 align-top whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold text-teal-900 tabular-nums">
                          {rule.primaryCode}
                        </div>
                        {rule.secondaryCodes.length > 0 && (
                          <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                            + {rule.secondaryCodes.join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top space-y-1">
                        <p className="text-xs font-medium text-slate-900">{rule.triggers.join(' · ')}</p>
                        {rule.note && <p className="text-xs text-slate-600">{rule.note}</p>}
                      </td>
                      <td className="px-4 py-3 align-top text-xs text-slate-600 whitespace-nowrap">
                        <div>{rule.system}</div>
                        <div className="text-[11px] text-slate-500">{rule.category}</div>
                      </td>
                      <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void copyText(rule.id, codeStr)}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            title="Copy code set"
                            aria-label={`Copy ${codeStr}`}
                          >
                            {copiedKey === rule.id ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(rule)}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-teal-800 cursor-pointer"
                            title="Edit rule"
                            aria-label={`Edit ${rule.primaryCode}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(rule.id)}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                            title="Delete rule"
                            aria-label={`Delete ${rule.primaryCode}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredRules.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-xs text-slate-500">
                      No rules match your current search or category filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
