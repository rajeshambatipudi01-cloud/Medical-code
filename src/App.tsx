import { useEffect, useState } from 'react';
import { ClipboardCheck, BookOpen, ShieldCheck, Calculator, ListChecks, FileCheck2, Target, Layers } from 'lucide-react';
import { AutoCoderView } from './components/AutoCoderView';
import { MultiChartQueueView } from './components/MultiChartQueueView';
import { WorkbenchView } from './components/WorkbenchView';
import { CodeBrowserView } from './components/CodeBrowserView';
import { BatchAuditView } from './components/BatchAuditView';
import { BenchmarkView } from './components/BenchmarkView';
import { GatesAuditView } from './components/GatesAuditView';
import { EmCalculatorView } from './components/EmCalculatorView';
import type { AuditEntry, GateConfig, Jurisdiction, ManifestResponse, NavView } from './types';

const GATES_STORAGE_KEY = 'hc_workbench_gates_v1';
const AUDIT_STORAGE_KEY = 'hc_workbench_audit_v1';

const DEFAULT_GATES: GateConfig = {
  codingEnabled: true,
  validationMode: 'token_assisted',
  enforceEffectiveDate: true,
  includeHeaders: false,
  indiaProfileValidated: false,
  allowUnreviewed: false,
  extractorMode: 'expanded_homecare',
};

const NAV_ITEMS: Array<{ id: NavView; label: string; icon: typeof ClipboardCheck; accent: string }> = [
  { id: 'auto', label: 'Auto-Code & Audit', icon: FileCheck2, accent: 'text-teal-300' },
  { id: 'queue', label: 'Multi-Chart Queue', icon: Layers, accent: 'text-sky-300' },
  { id: 'workbench', label: 'Manual Review', icon: ClipboardCheck, accent: 'text-emerald-300' },
  { id: 'browser', label: 'FY2027 Code Browser', icon: BookOpen, accent: 'text-indigo-300' },
  { id: 'batch', label: 'Batch Auditor', icon: ListChecks, accent: 'text-violet-300' },
  { id: 'benchmark', label: 'HH Benchmark', icon: Target, accent: 'text-amber-300' },
  { id: 'gates', label: 'Gates & Audit', icon: ShieldCheck, accent: 'text-rose-300' },
  { id: 'em', label: 'E/M Calculator', icon: Calculator, accent: 'text-cyan-300' },
];

export default function App() {
  const [view, setView] = useState<NavView>('auto');
  const [manifest, setManifest] = useState<ManifestResponse | null>(null);
  const [gates, setGates] = useState<GateConfig>(() => {
    try {
      const saved = localStorage.getItem(GATES_STORAGE_KEY);
      if (saved) return { ...DEFAULT_GATES, ...(JSON.parse(saved) as Partial<GateConfig>) };
    } catch {
      // ignore invalid localStorage
    }
    return DEFAULT_GATES;
  });

  const [auditLog, setAuditLog] = useState<AuditEntry[]>(() => {
    try {
      const saved = localStorage.getItem(AUDIT_STORAGE_KEY);
      if (saved) return JSON.parse(saved) as AuditEntry[];
    } catch {
      // ignore
    }
    return [];
  });

  useEffect(() => {
    fetch('/api/manifest')
      .then((res) => res.json())
      .then((data: ManifestResponse) => setManifest(data))
      .catch(() => setManifest(null));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(GATES_STORAGE_KEY, JSON.stringify(gates));
    } catch {
      // ignore
    }
  }, [gates]);

  useEffect(() => {
    try {
      localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(auditLog.slice(0, 100)));
    } catch {
      // ignore
    }
  }, [auditLog]);

  const logAudit = (action: string, detail: string, jurisdiction: Jurisdiction) => {
    setAuditLog((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
        action,
        detail,
        jurisdiction,
      },
      ...prev.slice(0, 99),
    ]);
  };

  const handleChangeGates = (next: GateConfig) => {
    setGates(next);
    logAudit(
      'gates.updated',
      `codingEnabled=${next.codingEnabled}, mode=${next.validationMode}, extractor=${next.extractorMode}`,
      'US',
    );
  };

  const activeNav = NAV_ITEMS.find((n) => n.id === view) ?? NAV_ITEMS[0];

  return (
    <div className="flex min-h-screen text-slate-900">
      {/* Sidebar */}
      <aside className="hc-sidebar hidden md:flex md:w-64 md:flex-col text-white shrink-0 shadow-xl">
        <div className="flex h-14 items-center border-b border-white/10 px-5">
          <span className="text-sm font-semibold tracking-tight text-white whitespace-nowrap">
            Homecare Coding
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap cursor-pointer transition-all duration-150 ${
                  active
                    ? 'bg-gradient-to-r from-teal-500/30 to-sky-500/25 text-white border border-teal-300/35 shadow-sm'
                    : 'text-slate-200/80 border border-transparent hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-white' : item.accent}`} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-4 text-[11px] leading-relaxed text-slate-200/80">
          <p className="font-semibold text-white">Synthetic Testing Mode</p>
          <p className="mt-1">
            {manifest
              ? `CDC FY2027 · ${manifest.us.billable_records.toLocaleString()} billable codes`
              : 'Loading FY2027 index…'}
          </p>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex flex-1 flex-col min-w-0">
        <header className="hc-header-bar sticky top-0 z-20 flex h-14 items-center justify-between gap-4 px-4 md:px-8 shrink-0">
          <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
            <span className="font-semibold text-teal-800 md:hidden whitespace-nowrap">
              Homecare Coding
            </span>
            <span className="hidden md:inline whitespace-nowrap text-slate-500">Homecare Coding</span>
            <span aria-hidden="true" className="text-slate-300">/</span>
            <span className="truncate font-semibold text-slate-900">{activeNav.label}</span>
          </div>

          <div className="flex items-center gap-1.5 md:hidden overflow-x-auto">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  view === item.id
                    ? 'bg-gradient-to-r from-teal-600 to-sky-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {item.label.split(' ')[0]}
              </button>
            ))}
          </div>

          <div className="hidden md:flex items-center gap-4 text-xs text-slate-600 shrink-0">
            <span className="whitespace-nowrap font-medium">
              US ICD-10-CM FY2027 · OASIS-E2
            </span>
          </div>
        </header>

        <main className="flex-1 p-4 md:p-8 max-w-6xl w-full mx-auto">
          {view === 'auto' && <AutoCoderView onLogAudit={logAudit} />}
          {view === 'queue' && <MultiChartQueueView onLogAudit={logAudit} />}
          {view === 'workbench' && (
            <WorkbenchView
              gates={gates}
              onChangeGates={handleChangeGates}
              onOpenGates={() => setView('gates')}
              onLogAudit={logAudit}
            />
          )}
          {view === 'browser' && <CodeBrowserView manifest={manifest} />}
          {view === 'batch' && <BatchAuditView />}
          {view === 'benchmark' && <BenchmarkView />}
          {view === 'gates' && (
            <GatesAuditView
              gates={gates}
              onChangeGates={handleChangeGates}
              manifest={manifest}
              auditLog={auditLog}
              onClearAudit={() => setAuditLog([])}
            />
          )}
          {view === 'em' && <EmCalculatorView />}
        </main>
      </div>
    </div>
  );
}
