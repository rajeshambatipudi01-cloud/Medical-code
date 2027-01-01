import { useState, useRef, useEffect } from 'react';
import type { ChangeEvent } from 'react';
import {
  FileUp,
  Search,
  Check,
  X,
  Pencil,
  Download,
  AlertTriangle,
  ArrowRight,
  Lock,
  ArrowUp,
  ArrowDown,
  Trash2,
  BookmarkPlus,
  BookText,
} from 'lucide-react';
import { SYNTHETIC_CASES } from '../data/syntheticCases';
import type {
  CodingCandidate,
  CodingEvaluateResponse,
  CombinationHint,
  EffectiveRules,
  EvidenceItem,
  GateConfig,
  IcdDetailResult,
  IcdSearchResult,
  Jurisdiction,
  ReviewDecision,
  ReviewState,
  SyntheticCase,
  ValidationIssue,
} from '../types';

const SAVED_CASES_KEY = 'hc_workbench_saved_cases_v1';

interface WorkbenchViewProps {
  gates: GateConfig;
  onChangeGates: (next: GateConfig) => void;
  onOpenGates: () => void;
  onLogAudit: (action: string, detail: string, jurisdiction: Jurisdiction) => void;
}

export function WorkbenchView({
  gates,
  onChangeGates,
  onOpenGates,
  onLogAudit,
}: WorkbenchViewProps) {
  const [savedCases, setSavedCases] = useState<SyntheticCase[]>(() => {
    try {
      const raw = localStorage.getItem(SAVED_CASES_KEY);
      if (raw) return JSON.parse(raw) as SyntheticCase[];
    } catch {
      // ignore invalid storage
    }
    return [];
  });
  const [selectedCaseId, setSelectedCaseId] = useState(SYNTHETIC_CASES[0].id);
  const [jurisdiction, setJurisdiction] = useState<Jurisdiction>(SYNTHETIC_CASES[0].jurisdiction);
  const [serviceDate, setServiceDate] = useState(SYNTHETIC_CASES[0].serviceDate);
  const [noteText, setNoteText] = useState(SYNTHETIC_CASES[0].noteText);
  const [caseLabelInput, setCaseLabelInput] = useState('');
  const [showSaveBar, setShowSaveBar] = useState(false);

  const [evidence, setEvidence] = useState<EvidenceItem[]>([]);
  const [reviews, setReviews] = useState<Record<string, ReviewState>>({});
  const [extractBusy, setExtractBusy] = useState(false);
  const [evalBusy, setEvalBusy] = useState(false);
  const [evalResult, setEvalResult] = useState<CodingEvaluateResponse | null>(null);
  const [sequencedCandidates, setSequencedCandidates] = useState<CodingCandidate[]>([]);
  const [validationIssues, setValidationIssues] = useState<ValidationIssue[]>([]);
  const [combinationHints, setCombinationHints] = useState<CombinationHint[]>([]);
  const [validateBusy, setValidateBusy] = useState(false);
  const [expandedRuleCode, setExpandedRuleCode] = useState<string | null>(null);
  const [codeRulesCache, setCodeRulesCache] = useState<Record<string, EffectiveRules>>({});

  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [lookupTargetId, setLookupTargetId] = useState<string | null>(null);
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupResults, setLookupResults] = useState<IcdSearchResult[]>([]);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [showAllEvidence, setShowAllEvidence] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_CASES_KEY, JSON.stringify(savedCases));
    } catch {
      // ignore
    }
  }, [savedCases]);

  const allCases = [...SYNTHETIC_CASES, ...savedCases];
  const inFy2027 = serviceDate >= '2026-10-01' && serviceDate <= '2027-09-30';

  const selectCase = (caseId: string) => {
    const found = allCases.find((c) => c.id === caseId);
    if (!found) return;
    setSelectedCaseId(found.id);
    setJurisdiction(found.jurisdiction);
    setServiceDate(found.serviceDate);
    setNoteText(found.noteText);
    setEvidence([]);
    setReviews({});
    setEvalResult(null);
    setSequencedCandidates([]);
    setValidationIssues([]);
    setCombinationHints([]);
    setExpandedRuleCode(null);
    setError('');
    setEditingId(null);
    setLookupTargetId(null);
  };

  const handleSaveCustomCase = () => {
    const label = caseLabelInput.trim();
    if (!label || !noteText.trim()) return;
    const id = `saved-${Date.now()}`;
    const newCase: SyntheticCase = {
      id,
      patientRef: `SYN-${jurisdiction}-${String(Math.floor(4000 + Math.random() * 5999))}`,
      label,
      jurisdiction,
      serviceDate,
      setting: `Saved synthetic chart · ${serviceDate}`,
      noteText,
    };
    setSavedCases((prev) => [newCase, ...prev]);
    setSelectedCaseId(id);
    setCaseLabelInput('');
    setShowSaveBar(false);
    onLogAudit('case.saved', `Saved synthetic chart "${label}" (${newCase.patientRef})`, jurisdiction);
  };

  const deleteSavedCase = (caseId: string) => {
    const target = savedCases.find((c) => c.id === caseId);
    setSavedCases((prev) => prev.filter((c) => c.id !== caseId));
    if (selectedCaseId === caseId) {
      selectCase(SYNTHETIC_CASES[0].id);
    }
    if (target) {
      onLogAudit('case.deleted', `Deleted saved synthetic chart "${target.label}"`, target.jurisdiction);
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    setError('');
    setEvidence([]);
    setReviews({});
    setEvalResult(null);
    setSequencedCandidates([]);
    setValidationIssues([]);

    if (isPdf) {
      setExtractBusy(true);
      try {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => reject(new Error('Could not read PDF file.'));
          reader.readAsDataURL(file);
        });
        const res = await fetch('/api/extract-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base64, fileName: file.name }),
        });
        const json = (await res.json()) as { text?: string; pageCount?: number; error?: string };
        if (!res.ok || !json.text) throw new Error(json.error ?? 'PDF text extraction failed.');
        setNoteText(json.text);
        onLogAudit(
          'document.pdf_extracted',
          `Extracted "${file.name}" (${json.pageCount ?? 1}p, ${json.text.length} chars)`,
          jurisdiction,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'PDF upload failed.');
      } finally {
        setExtractBusy(false);
      }
    } else {
      const text = await file.text();
      setNoteText(text);
      onLogAudit('document.loaded', `Loaded synthetic text file "${file.name}" (${text.length} chars)`, jurisdiction);
    }
    e.target.value = '';
  };

  const runValidateSequence = async (candidates: CodingCandidate[]) => {
    if (jurisdiction !== 'US' || candidates.length === 0) {
      setValidationIssues([]);
      setCombinationHints([]);
      return;
    }
    setValidateBusy(true);
    try {
      const res = await fetch('/api/coding/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codes: candidates.map((c) => c.code), note_text: noteText }),
      });
      const json = (await res.json()) as {
        issues?: ValidationIssue[];
        combination_hints?: CombinationHint[];
      };
      setValidationIssues(json.issues ?? []);
      setCombinationHints(json.combination_hints ?? []);
    } catch {
      // keep previous issues on transient failure
    } finally {
      setValidateBusy(false);
    }
  };

  const applyHint = (hint: CombinationHint) => {
    const replaceSet = new Set(hint.replaceCodes.map((c) => c.toUpperCase().replace(/\./g, '')));
    const newCandidate: CodingCandidate = {
      evidence_id: `guideline-${hint.id}`,
      evidence_text: hint.triggerSource,
      code: hint.suggestedCode,
      title: hint.suggestedTitle,
      billable: hint.billable,
      parentCode: null,
      score: 100,
      matchMethod: 'coder_selected',
      source_location: 'Guideline Hint',
      source_snippet: hint.guideline,
      context_flags: [],
      requires_coder_confirmation: true,
    };

    let next: CodingCandidate[];
    if (replaceSet.size > 0) {
      let inserted = false;
      next = [];
      for (const c of sequencedCandidates) {
        const raw = c.code.toUpperCase().replace(/\./g, '');
        if (replaceSet.has(raw)) {
          if (!inserted) {
            next.push(newCandidate);
            inserted = true;
          }
          continue;
        }
        next.push(c);
      }
      if (!inserted) next.push(newCandidate);
    } else {
      next = [...sequencedCandidates, newCandidate];
    }
    setSequencedCandidates(next);
    void runValidateSequence(next);
    onLogAudit(
      'code.guideline_applied',
      `Applied ${hint.suggestedCode}${hint.replaceCodes.length ? ` replacing ${hint.replaceCodes.join(', ')}` : ''}`,
      jurisdiction,
    );
  };

  const moveCandidate = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sequencedCandidates.length) return;
    const next = [...sequencedCandidates];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setSequencedCandidates(next);
    void runValidateSequence(next);
    onLogAudit(
      'code.resequenced',
      `Moved ${moved.code} to position #${target + 1} (${target === 0 ? 'Primary M1021' : 'Secondary M1023'})`,
      jurisdiction,
    );
  };

  const removeCandidate = (index: number) => {
    const removed = sequencedCandidates[index];
    const next = sequencedCandidates.filter((_, i) => i !== index);
    setSequencedCandidates(next);
    void runValidateSequence(next);
    if (removed) {
      onLogAudit('code.removed', `Removed ${removed.code} from diagnosis sequence`, jurisdiction);
    }
  };

  const toggleCandidateRules = async (code: string) => {
    if (expandedRuleCode === code) {
      setExpandedRuleCode(null);
      return;
    }
    setExpandedRuleCode(code);
    if (codeRulesCache[code]) return;
    try {
      const res = await fetch(`/api/codes/${encodeURIComponent(code)}`);
      if (!res.ok) return;
      const detail = (await res.json()) as IcdDetailResult;
      if (detail.rules) {
        setCodeRulesCache((prev) => ({ ...prev, [code]: detail.rules! }));
      }
    } catch {
      // ignore
    }
  };

  const runExtract = async (overrideMode?: 'legacy_8_term' | 'expanded_homecare') => {
    const mode = overrideMode ?? gates.extractorMode;
    setExtractBusy(true);
    setError('');
    setEvalResult(null);
    setSequencedCandidates([]);
    setValidationIssues([]);
    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: noteText, mode }),
      });
      const json = (await res.json()) as {
        evidence: EvidenceItem[];
        condition_count: number;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? 'Extraction failed.');
      setEvidence(json.evidence);
      const initial: Record<string, ReviewState> = {};
      for (const item of json.evidence) {
        initial[item.id] = {
          decision: 'pending',
          reviewed_text: item.candidate_text,
          rationale: '',
        };
      }
      setReviews(initial);
      onLogAudit(
        'evidence.extracted',
        `Extracted ${json.evidence.length} items (${json.condition_count} conditions) via ${mode}`,
        jurisdiction,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not extract evidence.');
    } finally {
      setExtractBusy(false);
    }
  };

  const approveNonNegated = () => {
    let count = 0;
    setReviews((prev) => {
      const next = { ...prev };
      for (const item of evidence) {
        if (item.category !== 'condition_candidate') continue;
        const flagged =
          item.context_flags.includes('possible_negated') ||
          item.context_flags.includes('possible_historical');
        if (!flagged) {
          next[item.id] = {
            ...next[item.id],
            decision: next[item.id]?.selected_code ? 'edited' : 'approved',
            reviewed_text: next[item.id]?.reviewed_text || item.candidate_text,
            rationale: next[item.id]?.rationale || 'Active documented condition in synthetic chart',
          };
          count++;
        }
      }
      return next;
    });
    onLogAudit('evidence.bulk_approved', `Approved ${count} non-negated condition candidates`, jurisdiction);
  };

  const setDecision = (item: EvidenceItem, decision: ReviewDecision) => {
    setReviews((prev) => ({
      ...prev,
      [item.id]: {
        decision,
        reviewed_text: prev[item.id]?.reviewed_text || item.candidate_text,
        rationale: prev[item.id]?.rationale || '',
        selected_code: prev[item.id]?.selected_code,
        selected_title: prev[item.id]?.selected_title,
      },
    }));
  };

  const openCodeLookup = async (item: EvidenceItem) => {
    setLookupTargetId(item.id);
    const seed = reviews[item.id]?.reviewed_text || item.candidate_text;
    setLookupQuery(seed);
    await searchLookupCodes(seed);
  };

  const searchLookupCodes = async (q: string) => {
    setLookupBusy(true);
    try {
      const params = new URLSearchParams({
        q,
        limit: '12',
        billableOnly: gates.includeHeaders ? 'false' : 'true',
      });
      const res = await fetch(`/api/codes/search?${params.toString()}`);
      const json = (await res.json()) as { results: IcdSearchResult[] };
      setLookupResults(json.results ?? []);
    } catch {
      setLookupResults([]);
    } finally {
      setLookupBusy(false);
    }
  };

  const attachCode = (evidenceId: string, code: string, title: string) => {
    const nextReviews: Record<string, ReviewState> = {
      ...reviews,
      [evidenceId]: {
        decision: 'edited',
        reviewed_text: title,
        rationale: `Coder selected FY2027 code ${code}`,
        selected_code: code,
        selected_title: title,
      },
    };
    setReviews(nextReviews);
    setLookupTargetId(null);
    onLogAudit('code.selected', `Assigned ${code} (${title}) to ${evidenceId}`, jurisdiction);
    void runEvaluate(nextReviews);
  };

  const runEvaluate = async (
    overrideReviews?: Record<string, ReviewState>,
    overrideGates?: GateConfig,
  ) => {
    const activeReviews = overrideReviews ?? reviews;
    const activeGates = overrideGates ?? gates;
    setEvalBusy(true);
    setError('');
    try {
      const payloadReviews = evidence.map((item) => {
        const r = activeReviews[item.id];
        return {
          id: item.id,
          category: item.category,
          original_text: item.candidate_text,
          reviewed_text: r?.reviewed_text || item.candidate_text,
          decision: r?.decision ?? 'pending',
          selected_code: r?.selected_code,
          source_location: item.source_location,
          source_snippet: item.source_snippet,
          context_flags: item.context_flags,
          rationale: r?.rationale,
        };
      });

      const res = await fetch('/api/coding/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jurisdiction,
          service_date: serviceDate,
          note_text: noteText,
          reviews: payloadReviews,
          gates: activeGates,
        }),
      });
      const json = (await res.json()) as CodingEvaluateResponse;
      setEvalResult(json);
      setSequencedCandidates(json.code_candidates);
      setValidationIssues(json.validation_issues ?? []);
      setCombinationHints(json.combination_hints ?? []);
      onLogAudit(
        `coding.${json.status}`,
        `${json.code_candidates.length} candidates, ${json.ambiguous_matches.length} ambiguous, ${(json.validation_issues ?? []).length} rule notices`,
        jurisdiction,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Evaluation failed.');
    } finally {
      setEvalBusy(false);
    }
  };

  const exportBundle = () => {
    if (!evalResult) return;
    const blob = new Blob(
      [
        JSON.stringify(
          {
            synthetic_only: true,
            exported_at: new Date().toISOString(),
            case_id: selectedCaseId,
            jurisdiction,
            service_date: serviceDate,
            gates,
            sequenced_diagnoses: sequencedCandidates.map((c, idx) => ({
              sequence: idx + 1,
              oasis_slot: idx === 0 ? 'M1021 Primary' : `M1023 Secondary #${idx}`,
              ...c,
            })),
            validation_issues: validationIssues,
            ambiguous_matches: evalResult.ambiguous_matches,
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `synthetic-coding-${selectedCaseId}-${serviceDate}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const conditionItems = evidence.filter((e) => e.category === 'condition_candidate');
  const otherItems = evidence.filter((e) => e.category !== 'condition_candidate');
  const approvedCount = conditionItems.filter(
    (e) => reviews[e.id]?.decision === 'approved' || reviews[e.id]?.decision === 'edited',
  ).length;
  const errorIssues = validationIssues.filter((i) => i.severity === 'error');
  const warningIssues = validationIssues.filter((i) => i.severity === 'warning');
  const infoIssues = validationIssues.filter((i) => i.severity === 'info');

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Coding Workbench
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Synthetic testing only · Real CDC FY2027 ICD-10-CM codes &amp; tabular rules · No real patient information
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenGates}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Lock className="h-3.5 w-3.5 text-slate-500" />
            {gates.codingEnabled ? 'Synthetic Gates Open' : 'Upstream Lock Active'}
          </button>
          {evalResult && (
            <button
              type="button"
              onClick={exportBundle}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSON
            </button>
          )}
        </div>
      </div>

      {/* Case Selector Strip */}
      <div className="flex flex-wrap items-center gap-2">
        {allCases.map((sc) => {
          const active = selectedCaseId === sc.id;
          const isSaved = sc.id.startsWith('saved-');
          return (
            <div
              key={sc.id}
              className={`inline-flex items-center rounded-lg border transition-colors ${
                active
                  ? 'border-teal-700 bg-teal-50/70 text-teal-950'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <button
                type="button"
                onClick={() => selectCase(sc.id)}
                className="px-3.5 py-2 text-left text-xs cursor-pointer"
              >
                <span className="font-mono font-semibold mr-1.5">{sc.patientRef}</span>
                <span className="text-slate-400 mr-1.5">·</span>
                <span className="font-medium">{sc.label}</span>
              </button>
              {isSaved && (
                <button
                  type="button"
                  title="Delete saved chart"
                  onClick={() => deleteSavedCase(sc.id)}
                  className="pr-2.5 pl-1 py-2 text-slate-400 hover:text-red-700 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => setShowSaveBar((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-transparent px-3 py-2 text-xs font-medium text-slate-600 hover:border-slate-400 hover:text-slate-900 whitespace-nowrap cursor-pointer transition-colors"
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          Save Current Note
        </button>
      </div>

      {showSaveBar && (
        <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:flex-row sm:items-center">
          <input
            type="text"
            value={caseLabelInput}
            onChange={(e) => setCaseLabelInput(e.target.value)}
            placeholder="Name for this synthetic chart (stored locally in browser)…"
            className="flex-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
          />
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSaveCustomCase}
              disabled={!caseLabelInput.trim() || !noteText.trim()}
              className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
            >
              Save Chart
            </button>
            <button
              type="button"
              onClick={() => setShowSaveBar(false)}
              className="rounded-md px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Step 1: Clinical Note & Controls */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">1. Clinical Source Note</h2>
            <p className="text-xs text-slate-500">
              {jurisdiction === 'US' ? 'US Home Health · OASIS-E2' : 'India Home Care · Unpinned ICD-11 MMS'} · Edit text directly or load a .txt/.md file
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
              Jurisdiction
              <select
                value={jurisdiction}
                onChange={(e) => {
                  setJurisdiction(e.target.value as Jurisdiction);
                  setEvalResult(null);
                  setSequencedCandidates([]);
                  setValidationIssues([]);
                }}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
              >
                <option value="US">US (ICD-10-CM)</option>
                <option value="IN">IN (ICD-11 MMS)</option>
              </select>
            </label>

            <label className="flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
              Service Date
              <input
                type="date"
                value={serviceDate}
                onChange={(e) => {
                  setServiceDate(e.target.value);
                  setEvalResult(null);
                }}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </label>

            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md,application/pdf,text/plain"
              className="hidden"
              onChange={handleFileUpload}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <FileUp className="h-3.5 w-3.5" />
              Upload PDF / TXT
            </button>
          </div>
        </div>

        <textarea
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          rows={9}
          className="w-full rounded-lg border border-slate-200 bg-slate-50/50 p-3.5 font-mono text-xs leading-relaxed text-slate-800 focus:border-teal-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-700/15"
        />

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">Extractor:</span>
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => onChangeGates({ ...gates, extractorMode: 'expanded_homecare' })}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  gates.extractorMode === 'expanded_homecare'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Expanded Homecare
              </button>
              <button
                type="button"
                onClick={() => onChangeGates({ ...gates, extractorMode: 'legacy_8_term' })}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  gates.extractorMode === 'legacy_8_term'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Legacy 8 Terms
              </button>
            </div>

            {jurisdiction === 'US' && !inFy2027 && (
              <span className="text-xs font-medium text-amber-700">
                Date outside FY2027 window (2026-10-01 – 2027-09-30)
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => void runExtract()}
            disabled={extractBusy || !noteText.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {extractBusy ? 'Extracting…' : 'Extract Clinical Evidence'}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {error}
        </div>
      )}

      {/* Step 2: Evidence Review */}
      {evidence.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">2. Evidence Review Queue</h2>
              <p className="text-xs text-slate-500">
                <span className="tabular-nums">{conditionItems.length}</span> condition candidates ·{' '}
                <span className="tabular-nums">{approvedCount}</span> approved/edited ·{' '}
                <span className="tabular-nums">{otherItems.length}</span> supporting items
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={approveNonNegated}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                Approve Active Conditions
              </button>
              <button
                type="button"
                onClick={() => void runEvaluate()}
                disabled={evalBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {evalBusy ? 'Evaluating…' : 'Generate Code Candidates'}
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {conditionItems.map((item) => {
              const rev = reviews[item.id] ?? {
                decision: 'pending' as ReviewDecision,
                reviewed_text: item.candidate_text,
                rationale: '',
              };
              const isEditing = editingId === item.id;
              const isNegated = item.context_flags.includes('possible_negated');
              const isHistorical = item.context_flags.includes('possible_historical');

              return (
                <div key={item.id} className="px-5 py-3.5 hover:bg-slate-50/60 transition-colors">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-sm font-medium text-slate-900">
                          {rev.reviewed_text || item.candidate_text}
                        </span>
                        {rev.selected_code && (
                          <span className="font-mono text-xs font-semibold text-teal-700 tabular-nums">
                            {rev.selected_code}
                          </span>
                        )}
                        <span className="text-xs text-slate-400">·</span>
                        <span className="text-xs text-slate-500">{item.source_location}</span>
                        {isNegated && (
                          <span className="text-xs font-medium text-red-700">· Possible negated</span>
                        )}
                        {isHistorical && (
                          <span className="text-xs font-medium text-amber-700">· Possible historical</span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 truncate">{item.source_snippet}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <span
                        className={`mr-2 text-xs font-medium capitalize ${
                          rev.decision === 'approved' || rev.decision === 'edited'
                            ? 'text-emerald-700'
                            : rev.decision === 'rejected'
                              ? 'text-red-700'
                              : 'text-slate-400'
                        }`}
                      >
                        {rev.decision}
                      </span>
                      <button
                        type="button"
                        onClick={() => setDecision(item, 'approved')}
                        title="Approve"
                        className={`rounded-md border p-1.5 cursor-pointer transition-colors ${
                          rev.decision === 'approved'
                            ? 'border-emerald-700 bg-emerald-700 text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(isEditing ? null : item.id)}
                        title="Edit phrase"
                        className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 cursor-pointer transition-colors"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDecision(item, 'rejected')}
                        title="Reject"
                        className={`rounded-md border p-1.5 cursor-pointer transition-colors ${
                          rev.decision === 'rejected'
                            ? 'border-red-700 bg-red-700 text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      {jurisdiction === 'US' && (
                        <button
                          type="button"
                          onClick={() => void openCodeLookup(item)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer transition-colors"
                        >
                          <Search className="h-3 w-3" />
                          Match Code
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing && (
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={rev.reviewed_text}
                        onChange={(e) =>
                          setReviews((prev) => ({
                            ...prev,
                            [item.id]: {
                              ...rev,
                              decision: 'edited',
                              reviewed_text: e.target.value,
                              selected_code: undefined,
                              selected_title: undefined,
                            },
                          }))
                        }
                        className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                        placeholder="Enter more specific ICD-10-CM phrase…"
                      />
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap cursor-pointer"
                      >
                        Save Phrase
                      </button>
                    </div>
                  )}

                  {lookupTargetId === item.id && (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={lookupQuery}
                          onChange={(e) => {
                            setLookupQuery(e.target.value);
                            void searchLookupCodes(e.target.value);
                          }}
                          className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                          placeholder="Search FY2027 ICD-10-CM…"
                        />
                        <button
                          type="button"
                          onClick={() => setLookupTargetId(null)}
                          className="text-xs font-medium text-slate-500 hover:text-slate-900 px-2 py-1 cursor-pointer"
                        >
                          Close
                        </button>
                      </div>
                      {lookupBusy ? (
                        <p className="text-xs text-slate-500">Searching…</p>
                      ) : lookupResults.length === 0 ? (
                        <p className="text-xs text-slate-500">No matching codes.</p>
                      ) : (
                        <div className="max-h-48 overflow-y-auto divide-y divide-slate-200/70">
                          {lookupResults.map((res) => (
                            <button
                              key={res.rawCode}
                              type="button"
                              onClick={() => attachCode(item.id, res.code, res.longDesc)}
                              className="flex w-full items-center justify-between gap-3 py-1.5 px-1 text-left text-xs hover:bg-white rounded cursor-pointer transition-colors"
                            >
                              <span>
                                <span className="font-mono font-semibold text-slate-900 mr-2 tabular-nums">
                                  {res.code}
                                </span>
                                <span className="text-slate-700">{res.longDesc}</span>
                              </span>
                              <span className="shrink-0 font-medium text-teal-700">
                                {res.billable ? 'Select' : 'Header'}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {otherItems.length > 0 && (
            <div className="border-t border-slate-100 bg-slate-50/50 px-5 py-3">
              <button
                type="button"
                onClick={() => setShowAllEvidence((v) => !v)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                {showAllEvidence ? 'Hide' : 'Show'} {otherItems.length} supporting items (symptoms, interventions, medications, vitals, dates)
              </button>
              {showAllEvidence && (
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {otherItems.map((item) => (
                    <div key={item.id} className="text-xs text-slate-600">
                      <span className="font-medium text-slate-800">{item.candidate_text}</span>
                      <span className="text-slate-400"> · {item.category.replace('_candidate', '')}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Step 3: Code Sequencing & Live CDC FY2027 Rule Validation */}
      {evalResult && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                3. Sequenced Diagnosis Set &amp; Rule Checks · {evalResult.code_system} {evalResult.reference_version}
              </h2>
              <p className="text-xs text-slate-500">
                Status: <span className="font-medium text-slate-800">{evalResult.status.replace(/_/g, ' ')}</span> ·{' '}
                Sequenced: <span className="font-mono tabular-nums">{sequencedCandidates.length}</span> ·{' '}
                Service date: <span className="font-mono tabular-nums">{evalResult.service_date}</span>
              </p>
            </div>
            {evalResult.reference_sha256 && (
              <p className="font-mono text-[11px] text-slate-400">
                Order SHA-256: {evalResult.reference_sha256.slice(0, 16)}…
              </p>
            )}
          </div>

          {evalResult.blocked_reasons.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div className="space-y-2">
                    <p className="text-sm font-semibold text-amber-950">
                      Code generation blocked by active gate
                    </p>
                    {evalResult.blocked_reasons.map((b) => (
                      <div key={b.gate} className="text-xs text-amber-900 space-y-0.5">
                        <p>{b.message}</p>
                        <p className="font-mono text-[11px] text-amber-700">{b.sourceRef}</p>
                      </div>
                    ))}
                  </div>
                </div>
                {!gates.codingEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = { ...gates, codingEnabled: true };
                      onChangeGates(next);
                      void runEvaluate(undefined, next);
                    }}
                    className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-950 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Unlock for Synthetic Test
                  </button>
                )}
              </div>
            </div>
          )}

          {sequencedCandidates.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-5 py-3 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  Diagnosis Sequence ({sequencedCandidates.length}) · Position #1 is Primary (OASIS-E2 M1021)
                </h3>
                <span className="text-xs text-slate-500">
                  {validateBusy ? 'Validating CDC rules…' : 'Live FY2027 validation active'}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-100 bg-slate-50 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 whitespace-nowrap">Slot</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">Code</th>
                      <th className="px-4 py-2.5">Official FY2027 Description</th>
                      <th className="px-4 py-2.5 whitespace-nowrap">Match</th>
                      <th className="px-4 py-2.5 whitespace-nowrap text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sequencedCandidates.map((cand, idx) => {
                      const rulesExpanded = expandedRuleCode === cand.code;
                      const cachedRules = codeRulesCache[cand.code];
                      return (
                        <tr key={`${cand.evidence_id}-${cand.code}`} className="align-top">
                          <td className="px-4 py-3 font-mono text-xs whitespace-nowrap text-slate-600 tabular-nums">
                            {idx === 0 ? 'M1021 Primary' : `M1023 #${idx}`}
                          </td>
                          <td className="px-4 py-3 font-mono text-sm font-semibold tabular-nums text-teal-800 whitespace-nowrap">
                            {cand.code}
                          </td>
                          <td className="px-4 py-3 text-slate-900 text-xs leading-relaxed">
                            <div>
                              <span>{cand.title}</span>
                              {!cand.billable && (
                                <span className="ml-2 font-medium text-red-700">· Non-billable header</span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              From: &ldquo;{cand.evidence_text}&rdquo; · {cand.source_location}
                            </div>

                            {rulesExpanded && (
                              <div className="mt-2.5 rounded-lg bg-slate-50 border border-slate-200/80 p-3 space-y-2 text-[11px]">
                                {!cachedRules ? (
                                  <p className="text-slate-500">Loading official CDC rules…</p>
                                ) : (
                                  <>
                                    {cachedRules.excludes1.length > 0 && (
                                      <div>
                                        <span className="font-semibold text-red-800">Excludes1: </span>
                                        <span className="text-slate-700">
                                          {cachedRules.excludes1.slice(0, 3).map((n) => `${n.text} (${n.sourceCode})`).join(' · ')}
                                        </span>
                                      </div>
                                    )}
                                    {cachedRules.codeFirst.length > 0 && (
                                      <div>
                                        <span className="font-semibold text-amber-800">Code First: </span>
                                        <span className="text-slate-700">
                                          {cachedRules.codeFirst.map((n) => `${n.text} (${n.sourceCode})`).join(' · ')}
                                        </span>
                                      </div>
                                    )}
                                    {cachedRules.useAdditionalCode.length > 0 && (
                                      <div>
                                        <span className="font-semibold text-teal-800">Use Additional Code: </span>
                                        <span className="text-slate-700">
                                          {cachedRules.useAdditionalCode.slice(0, 3).map((n) => `${n.text} (${n.sourceCode})`).join(' · ')}
                                        </span>
                                      </div>
                                    )}
                                    {cachedRules.includes.length > 0 && (
                                      <div>
                                        <span className="font-semibold text-slate-700">Includes: </span>
                                        <span className="text-slate-600">
                                          {cachedRules.includes.slice(0, 3).map((n) => n.text).join(' · ')}
                                        </span>
                                      </div>
                                    )}
                                    {cachedRules.excludes1.length === 0 &&
                                      cachedRules.codeFirst.length === 0 &&
                                      cachedRules.useAdditionalCode.length === 0 &&
                                      cachedRules.includes.length === 0 && (
                                        <p className="text-slate-500">No tabular notes for {cand.code}.</p>
                                      )}
                                  </>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap font-mono tabular-nums">
                            {cand.matchMethod === 'coder_selected'
                              ? 'coder selected'
                              : cand.matchMethod === 'approved_exact_alias'
                                ? 'exact 100%'
                                : `token ${cand.score}%`}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void toggleCandidateRules(cand.code)}
                                title="Inspect CDC rules"
                                className={`rounded border p-1 cursor-pointer transition-colors ${
                                  rulesExpanded
                                    ? 'border-teal-700 bg-teal-50 text-teal-800'
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                <BookText className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveCandidate(idx, -1)}
                                disabled={idx === 0}
                                title="Move up"
                                className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveCandidate(idx, 1)}
                                disabled={idx === sequencedCandidates.length - 1}
                                title="Move down"
                                className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeCandidate(idx)}
                                title="Remove from sequence"
                                className="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:text-red-700 hover:border-red-200 cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Verified Combination & Companion Z-Code Hints */}
          {combinationHints.length > 0 && (
            <div className="rounded-xl border border-teal-200 bg-teal-50/40 divide-y divide-teal-100">
              <div className="px-5 py-3 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-teal-950">
                  FY2027 Combination &amp; Companion Code Suggestions ({combinationHints.length})
                </h3>
                <span className="text-xs text-teal-800">Verified against CDC FY2027 order file</span>
              </div>
              {combinationHints.map((hint) => (
                <div
                  key={hint.id}
                  className="px-5 py-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1 text-xs max-w-2xl">
                    <p className="font-medium text-slate-900">
                      <span className="font-mono font-semibold text-teal-800 mr-1.5 tabular-nums">
                        {hint.suggestedCode}
                      </span>
                      {hint.suggestedTitle}
                    </p>
                    <p className="text-slate-700 leading-relaxed">{hint.reason}</p>
                    <p className="text-[11px] text-slate-500">{hint.guideline}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => applyHint(hint)}
                    className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    {hint.replaceCodes.length > 0
                      ? `Swap ${hint.replaceCodes.join(', ')} → ${hint.suggestedCode}`
                      : `Add ${hint.suggestedCode}`}
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Cross-Code Official CDC Rule Validation Summary */}
          {sequencedCandidates.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Official CDC FY2027 Tabular Rule Check
                </h3>
                <p className="text-xs tabular-nums text-slate-500">
                  <span className={errorIssues.length > 0 ? 'font-semibold text-red-700' : ''}>
                    {errorIssues.length} errors
                  </span>
                  {' · '}
                  <span className={warningIssues.length > 0 ? 'font-semibold text-amber-700' : ''}>
                    {warningIssues.length} warnings
                  </span>
                  {' · '}
                  <span>{infoIssues.length} coding prompts</span>
                </p>
              </div>

              {validationIssues.length === 0 ? (
                <p className="text-xs text-emerald-700 font-medium">
                  No Excludes1 conflicts, non-billable headers, duplicate codes, or Code First primary-sequencing issues detected.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100 text-xs">
                  {validationIssues.map((issue, idx) => (
                    <li key={`${issue.ruleType}-${issue.code}-${idx}`} className="py-2 flex items-start gap-3">
                      <span
                        className={`shrink-0 font-semibold w-16 ${
                          issue.severity === 'error'
                            ? 'text-red-700'
                            : issue.severity === 'warning'
                              ? 'text-amber-700'
                              : 'text-teal-700'
                        }`}
                      >
                        {issue.severity === 'error'
                          ? 'Conflict'
                          : issue.severity === 'warning'
                            ? 'Warning'
                            : 'Prompt'}
                      </span>
                      <span className="text-slate-700 leading-relaxed">{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {evalResult.ambiguous_matches.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
              <div className="px-5 py-3">
                <h3 className="text-xs font-semibold text-slate-900">
                  Coder Disambiguation Required ({evalResult.ambiguous_matches.length})
                </h3>
              </div>
              {evalResult.ambiguous_matches.map((amb) => (
                <div key={amb.evidence_id} className="px-5 py-4 space-y-2.5">
                  <div>
                    <p className="text-sm font-medium text-slate-900">{amb.phrase}</p>
                    <p className="text-xs text-slate-500 mt-0.5">{amb.reason}</p>
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                    {amb.options.map((opt) => (
                      <button
                        key={opt.rawCode}
                        type="button"
                        onClick={() => attachCode(amb.evidence_id, opt.code, opt.title)}
                        className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:border-teal-700 hover:bg-teal-50/40 cursor-pointer transition-colors"
                      >
                        <div>
                          <span className="font-mono font-semibold tabular-nums text-slate-900 mr-2">
                            {opt.code}
                          </span>
                          <span className="text-slate-700">{opt.title}</span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums text-teal-700">
                          {opt.score}%
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {evalResult.blocked_reasons.length === 0 &&
            evalResult.eligible_evidence_count === 0 && (
              <div className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center">
                <p className="text-sm font-medium text-slate-900">No approved conditions submitted</p>
                <p className="mt-1 text-xs text-slate-500">
                  Approve or edit at least one condition candidate above (or click &ldquo;Approve Active Conditions&rdquo;) and re-run evaluation.
                </p>
              </div>
            )}
        </section>
      )}
    </div>
  );
}
