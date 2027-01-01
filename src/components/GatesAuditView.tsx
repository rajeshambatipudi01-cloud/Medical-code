import { RotateCcw } from 'lucide-react';
import type { AuditEntry, GateConfig, ManifestResponse } from '../types';

interface GatesAuditViewProps {
  gates: GateConfig;
  onChangeGates: (next: GateConfig) => void;
  manifest: ManifestResponse | null;
  auditLog: AuditEntry[];
  onClearAudit: () => void;
}

interface GateRow {
  key: keyof GateConfig;
  title: string;
  repoRef: string;
  description: string;
  upstreamDefault: string;
  type: 'boolean' | 'validation' | 'extractor';
}

const GATE_ROWS: GateRow[] = [
  {
    key: 'codingEnabled',
    title: 'Artifact coding_enabled lock',
    repoRef: 'backend/app/models/reference_artifact.py · ck_reference_artifact_coding_disabled',
    description:
      'Upstream DB CHECK constraint pins coding_enabled = 0, so load_validated_reference_records() always returns []. Turn off to reproduce the upstream block.',
    upstreamDefault: 'Locked (false)',
    type: 'boolean',
  },
  {
    key: 'validationMode',
    title: 'Phrase matching strategy',
    repoRef: 'backend/app/services/validated_code_matcher.py',
    description:
      'Strict Exact requires a character-normalized match to an alias and silently drops ambiguous terms. Token-Assisted searches all 74,879 billable FY2027 codes and surfaces disambiguation options.',
    upstreamDefault: 'Strict Exact',
    type: 'validation',
  },
  {
    key: 'extractorMode',
    title: 'Clinical evidence extractor',
    repoRef: 'backend/app/services/clinical_evidence.py',
    description:
      'Legacy mode mirrors the upstream 8 hardcoded condition words. Expanded mode reads Diagnosis/Assessment headers and a broad homecare condition lexicon while keeping negation/history flags.',
    upstreamDefault: 'Legacy (8 terms)',
    type: 'extractor',
  },
  {
    key: 'enforceEffectiveDate',
    title: 'FY2027 effective-date gate',
    repoRef: 'backend/app/services/reference_sets.py · 2026-10-01 to 2027-09-30',
    description:
      'Blocks US candidate evaluation when the visit service date falls outside the official FY2027 ICD-10-CM effective window.',
    upstreamDefault: 'Enforced (true)',
    type: 'boolean',
  },
  {
    key: 'allowUnreviewed',
    title: 'Require persisted human review',
    repoRef: 'backend/app/api/patients.py & backend/app/main.py',
    description:
      'When off (safe default), only approved or edited condition_candidate items enter code matching. Turn on to test rapid extraction-to-code previews.',
    upstreamDefault: 'Review required',
    type: 'boolean',
  },
  {
    key: 'includeHeaders',
    title: 'Include non-billable header codes',
    repoRef: 'data/icd10cm-fy2027.tsv · billable flag 0/1',
    description:
      'Non-billable category headers (23,524 codes) are excluded by default so only claim-valid billable ICD-10-CM codes appear as candidates.',
    upstreamDefault: 'Billable only',
    type: 'boolean',
  },
  {
    key: 'indiaProfileValidated',
    title: 'India national profile gate',
    repoRef: 'backend/app/services/jurisdiction_coding.py · national_profile_validated=False',
    description:
      'Upstream always passes false for India. Even if simulated open, no local WHO ICD-11 MMS release is loaded and US codes are never substituted.',
    upstreamDefault: 'Locked (false)',
    type: 'boolean',
  },
];

export function GatesAuditView({
  gates,
  onChangeGates,
  manifest,
  auditLog,
  onClearAudit,
}: GatesAuditViewProps) {
  const applyUpstreamStrict = () => {
    onChangeGates({
      codingEnabled: false,
      validationMode: 'strict_exact',
      enforceEffectiveDate: true,
      includeHeaders: false,
      indiaProfileValidated: false,
      allowUnreviewed: false,
      extractorMode: 'legacy_8_term',
    });
  };

  const applySyntheticSandbox = () => {
    onChangeGates({
      codingEnabled: true,
      validationMode: 'token_assisted',
      enforceEffectiveDate: true,
      includeHeaders: false,
      indiaProfileValidated: false,
      allowUnreviewed: false,
      extractorMode: 'expanded_homecare',
    });
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Pipeline Gates & Provenance
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Inspect and toggle the exact upstream fail-closed gates from{' '}
            <span className="font-mono text-xs text-slate-800">homecare-coding-v2</span> for synthetic testing.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={applyUpstreamStrict}
            className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            Mirror Upstream Locks
          </button>
          <button
            type="button"
            onClick={applySyntheticSandbox}
            className="rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            Enable Synthetic Testing
          </button>
        </div>
      </div>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="divide-y divide-slate-100">
          {GATE_ROWS.map((row) => (
            <div
              key={row.key}
              className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="max-w-2xl">
                <div className="flex flex-wrap items-baseline gap-2">
                  <h2 className="text-sm font-semibold text-slate-900">{row.title}</h2>
                  <span className="text-xs text-slate-400">·</span>
                  <span className="font-mono text-xs text-slate-500">{row.repoRef}</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{row.description}</p>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs text-slate-400 whitespace-nowrap">
                  Upstream: {row.upstreamDefault}
                </span>
                {row.type === 'boolean' && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(gates[row.key])}
                    onClick={() =>
                      onChangeGates({
                        ...gates,
                        [row.key]: !gates[row.key],
                      })
                    }
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                      gates[row.key]
                        ? 'border-teal-700 bg-teal-700 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {gates[row.key] ? 'Enabled' : 'Blocked'}
                  </button>
                )}
                {row.type === 'validation' && (
                  <div className="inline-flex rounded-lg bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => onChangeGates({ ...gates, validationMode: 'strict_exact' })}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        gates.validationMode === 'strict_exact'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      Strict Exact
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeGates({ ...gates, validationMode: 'token_assisted' })}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        gates.validationMode === 'token_assisted'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      Token-Assisted
                    </button>
                  </div>
                )}
                {row.type === 'extractor' && (
                  <div className="inline-flex rounded-lg bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => onChangeGates({ ...gates, extractorMode: 'legacy_8_term' })}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        gates.extractorMode === 'legacy_8_term'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      Legacy 8
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeGates({ ...gates, extractorMode: 'expanded_homecare' })}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        gates.extractorMode === 'expanded_homecare'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      Expanded
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {manifest && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900">Loaded Reference Provenance</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5 text-xs">
              <p className="font-medium text-slate-900">
                United States · {manifest.us.code_system} {manifest.us.release} · {manifest.us.assessment_standard}
              </p>
              <p className="text-slate-600">
                Source: <span className="font-mono">{manifest.us.source_artifact}</span>
              </p>
              <p className="text-slate-600">
                Effective: <span className="font-mono tabular-nums">{manifest.us.effective_from}</span> to{' '}
                <span className="font-mono tabular-nums">{manifest.us.effective_to}</span>
              </p>
              <p className="text-slate-600">
                Counts: <span className="font-mono tabular-nums">{manifest.us.total_records.toLocaleString()}</span> total /{' '}
                <span className="font-mono tabular-nums">{manifest.us.billable_records.toLocaleString()}</span> billable
              </p>
              <p className="break-all text-slate-500">
                ZIP SHA-256: <span className="font-mono">{manifest.us.source_zip_sha256}</span>
              </p>
              <p className="break-all text-slate-500">
                Order SHA-256: <span className="font-mono">{manifest.us.order_file_sha256}</span>
              </p>
              {manifest.us.tabular_xml_sha256 && (
                <p className="break-all text-slate-500">
                  Tabular XML SHA-256: <span className="font-mono">{manifest.us.tabular_xml_sha256}</span>
                  {manifest.us.codes_with_rules ? (
                    <span className="ml-1.5 text-slate-600">
                      ({manifest.us.codes_with_rules.toLocaleString()} codes with rules)
                    </span>
                  ) : null}
                </p>
              )}
            </div>
            <div className="space-y-1.5 text-xs">
              <p className="font-medium text-slate-900">
                India · {manifest.india.code_system}
              </p>
              <p className="text-slate-600">Release: {manifest.india.release}</p>
              <p className="text-amber-700 font-medium">
                National profile not validated — US codes remain strictly isolated
              </p>
              <p className="text-slate-500 leading-relaxed">{manifest.india.note}</p>
            </div>
          </div>
        </section>
      )}

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Local Session Audit Trail</h2>
            <p className="text-xs text-slate-500">
              {auditLog.length} recorded actions · Stored in browser localStorage only
            </p>
          </div>
          {auditLog.length > 0 && (
            <button
              type="button"
              onClick={onClearAudit}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear Log
            </button>
          )}
        </div>
        {auditLog.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-slate-500">
            Actions taken in the workbench (extractions, evidence reviews, gate changes, evaluations) will appear here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-5 py-2.5 whitespace-nowrap">Timestamp</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Jurisdiction</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Action</th>
                  <th className="px-5 py-2.5">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLog.map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {entry.timestamp}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                      {entry.jurisdiction}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                      {entry.action}
                    </td>
                    <td className="px-5 py-2.5 text-slate-600">{entry.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
