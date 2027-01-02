import { authFetch } from '../lib/authFetch';
import { useEffect, useState } from 'react';
import { Search, ChevronRight, Globe2, Copy, Check, Activity } from 'lucide-react';
import type { IcdDetailResult, IcdSearchResult, ManifestResponse } from '../types';
import { WhoEctPanel } from './WhoEctPanel';

interface CodeBrowserViewProps {
  manifest: ManifestResponse | null;
}

interface WhoHit {
  code: string;
  title: string;
  uri: string;
  score: number;
  chapter: string | null;
}

interface WhoAutocode {
  releaseId: string;
  searchText: string;
  theCode: string | null;
  matchingText: string | null;
  matchLevel: string | null;
  score: number | null;
  foundationUri: string | null;
  linearizationUri: string | null;
}

interface WhoCodeInfo {
  releaseId: string;
  code: string;
  stemId: string | null;
  simplifiedCode: string | null;
  isPostcoordinated: boolean;
  foundationUri: string | null;
  linearizationUri: string | null;
  errorMessage: string | null;
  rawSummary: Array<{ label: string; value: string }>;
}

export function CodeBrowserView({ manifest }: CodeBrowserViewProps) {
  const [system, setSystem] = useState<'US' | 'IN'>('US');
  const [query, setQuery] = useState('type 2 diabetes hyperglycemia');
  const [filterMode, setFilterMode] = useState<'all' | 'billable' | 'headers'>('billable');
  const [results, setResults] = useState<IcdSearchResult[]>([]);
  const [whoResults, setWhoResults] = useState<WhoHit[]>([]);
  const [whoMode, setWhoMode] = useState<'search' | 'autocode' | 'codeinfo'>('search');
  const [whoAutocodeInput, setWhoAutocodeInput] = useState('acute myocardial infarction');
  const [whoAutocodeResult, setWhoAutocodeResult] = useState<WhoAutocode | null>(null);
  const [whoCodeInput, setWhoCodeInput] = useState('5A11');
  const [whoCodeInfo, setWhoCodeInfo] = useState<WhoCodeInfo | null>(null);
  const [whoConfigured, setWhoConfigured] = useState<boolean>(manifest?.india.configured ?? false);
  const [whoRelease, setWhoRelease] = useState<string>(manifest?.india.release ?? '2026-01');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [detail, setDetail] = useState<IcdDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<'run' | 'compose' | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthResult, setHealthResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs: number | null;
  } | null>(null);

  const dockerRunCmd = 'docker run -d --name who-icd-api -p 8080:80 -e acceptLicense=true -e include=2026-01_en -e saveAnalytics=false whoicd/icd-api';
  const dockerComposeCmd = 'docker compose up --build';

  const copyCommand = async (key: 'run' | 'compose', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmd(key);
      window.setTimeout(() => setCopiedCmd((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // clipboard blocked in sandboxed frames
    }
  };

  const testWhoConnection = async () => {
    setHealthLoading(true);
    setHealthResult(null);
    try {
      const res = await authFetch('/api/india/health');
      const data = (await res.json()) as { ok?: boolean; message?: string; latencyMs?: number | null };
      setHealthResult({
        ok: Boolean(data.ok),
        message: data.message ?? 'Health check finished.',
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : null,
      });
    } catch (err) {
      setHealthResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Health check request failed.',
        latencyMs: null,
      });
    } finally {
      setHealthLoading(false);
    }
  };

  useEffect(() => {
    if (manifest?.india) {
      setWhoConfigured(Boolean(manifest.india.configured));
      setWhoRelease(manifest.india.release);
    }
  }, [manifest]);

  useEffect(() => {
    if (system === 'IN' && whoMode !== 'search') return;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        if (system === 'US') {
          const params = new URLSearchParams({
            q: query,
            limit: '50',
            billableOnly: filterMode === 'billable' ? 'true' : 'false',
            headersOnly: filterMode === 'headers' ? 'true' : 'false',
          });
          const res = await authFetch(`/api/codes/search?${params.toString()}`);
          if (!res.ok) throw new Error('Search request failed.');
          const data = (await res.json()) as { results: IcdSearchResult[] };
          setResults(data.results);
        } else {
          const params = new URLSearchParams({ q: query, limit: '20' });
          const res = await authFetch(`/api/india/search?${params.toString()}`);
          const data = (await res.json()) as {
            configured?: boolean;
            releaseId?: string;
            results?: WhoHit[];
            error?: string;
          };
          setWhoConfigured(Boolean(data.configured));
          if (data.releaseId) setWhoRelease(`WHO ${data.releaseId}`);
          if (!res.ok) {
            setWhoResults([]);
            if (data.configured) setError(data.error ?? 'WHO ICD-11 MMS search failed.');
          } else {
            setWhoResults(Array.isArray(data.results) ? data.results : []);
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Search failed.');
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query, filterMode, system, whoMode]);

  const runWhoAutocode = async (textOverride?: string) => {
    const text = (textOverride ?? whoAutocodeInput).trim();
    if (!text) return;
    setLoading(true);
    setError('');
    setWhoAutocodeResult(null);
    try {
      const res = await authFetch(`/api/india/autocode?${new URLSearchParams({ text }).toString()}`);
      const data = (await res.json()) as WhoAutocode & { configured?: boolean; error?: string };
      setWhoConfigured(Boolean(data.configured));
      if (data.releaseId) setWhoRelease(`WHO ${data.releaseId}`);
      if (!res.ok) {
        setError(data.error ?? 'WHO ICD-11 MMS autocode failed.');
        return;
      }
      setWhoAutocodeResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Autocode request failed.');
    } finally {
      setLoading(false);
    }
  };

  const runWhoCodeInfo = async (codeOverride?: string) => {
    const code = (codeOverride ?? whoCodeInput).trim();
    if (!code) return;
    setLoading(true);
    setError('');
    setWhoCodeInfo(null);
    try {
      const res = await authFetch(`/api/india/codeinfo?${new URLSearchParams({ code }).toString()}`);
      const data = (await res.json()) as WhoCodeInfo & { configured?: boolean; error?: string };
      setWhoConfigured(Boolean(data.configured));
      if (data.releaseId) setWhoRelease(`WHO ${data.releaseId}`);
      if (!res.ok && res.status !== 404) {
        setError(data.error ?? 'WHO ICD-11 MMS codeinfo lookup failed.');
        return;
      }
      setWhoCodeInfo(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Code info lookup failed.');
    } finally {
      setLoading(false);
    }
  };

  const openCodeInfo = (code: string) => {
    setWhoCodeInput(code);
    setWhoMode('codeinfo');
    void runWhoCodeInfo(code);
  };

  const inspectCode = async (code: string) => {
    setSelectedCode(code);
    setDetailLoading(true);
    try {
      const res = await authFetch(`/api/codes/${encodeURIComponent(code)}`);
      if (!res.ok) throw new Error('Code not found.');
      const data = (await res.json()) as IcdDetailResult;
      setDetail(data);
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <div className="space-y-6 hc-fade-up">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            {system === 'US' ? 'FY2027 ICD-10-CM Reference Index' : 'India WHO ICD-11 MMS Lookup'}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {system === 'US'
              ? manifest
                ? `${manifest.us.total_records.toLocaleString()} official CDC codes · ${manifest.us.billable_records.toLocaleString()} billable · ${manifest.us.header_records.toLocaleString()} header categories · Effective ${manifest.us.effective_from} to ${manifest.us.effective_to}`
                : 'Loading official CDC FY2027 order file manifest…'
              : `Live WHO ICD-11 MMS API v2 proxy · ${whoRelease} · Strictly isolated from US ICD-10-CM`}
          </p>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setSystem('US');
              setError('');
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-all ${
              system === 'US'
                ? 'bg-gradient-to-r from-teal-600 to-sky-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            US ICD-10-CM
          </button>
          <button
            type="button"
            onClick={() => {
              setSystem('IN');
              setSelectedCode(null);
              setDetail(null);
              setError('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-all ${
              system === 'IN'
                ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Globe2 className="h-3.5 w-3.5" />
            India ICD-11 MMS
          </button>
        </div>
      </div>

      {system === 'IN' && <WhoEctPanel />}

      {system === 'IN' && (
        <section className="hc-kpi hc-kpi-violet p-5 space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900">
                {whoConfigured
                  ? 'WHO ICD-11 MMS Server Connection'
                  : 'Self-Hosted WHO Docker Setup (whoicd/icd-api)'}
              </h2>
              <p className="text-xs leading-relaxed text-slate-700 max-w-3xl">
                {whoConfigured
                  ? `Target release ${whoRelease}. Test connectivity to verify the container or API responds before searching or coding India charts.`
                  : 'This project includes a ready-to-run Dockerfile and docker-compose.yml. Run locally with Docker Compose, or deploy whoicd/icd-api to a public HTTPS host and set WHO_ICD_BASE_URL in Settings -> Secrets.'}
              </p>
            </div>
            <button
              type="button"
              onClick={testWhoConnection}
              disabled={healthLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-50 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <Activity className="h-3.5 w-3.5" />
              {healthLoading ? 'Testing…' : 'Test Connection'}
            </button>
          </div>

          {healthResult && (
            <p
              className={`rounded-lg px-3 py-2 text-xs font-medium ${
                healthResult.ok
                  ? 'bg-emerald-50 text-emerald-800'
                  : 'bg-amber-50 text-amber-900'
              }`}
            >
              {healthResult.message}
            </p>
          )}

          {!whoConfigured && (
            <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
              <div className="rounded-lg border border-slate-200/80 bg-white/85 px-3 py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">
                    One-command full stack (workbench + WHO API)
                  </span>
                  <button
                    type="button"
                    onClick={() => copyCommand('compose', dockerComposeCmd)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:text-indigo-900 cursor-pointer whitespace-nowrap"
                  >
                    {copiedCmd === 'compose' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedCmd === 'compose' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="font-mono text-xs text-slate-800 break-all">{dockerComposeCmd}</p>
              </div>

              <div className="rounded-lg border border-slate-200/80 bg-white/85 px-3 py-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">
                    Standalone WHO ICD-API container
                  </span>
                  <button
                    type="button"
                    onClick={() => copyCommand('run', dockerRunCmd)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:text-indigo-900 cursor-pointer whitespace-nowrap"
                  >
                    {copiedCmd === 'run' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedCmd === 'run' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="font-mono text-xs text-slate-800 break-all">{dockerRunCmd}</p>
              </div>
            </div>
          )}
        </section>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {system === 'US' || whoMode === 'search' ? (
          <label className="relative flex-1 max-w-xl">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                system === 'US'
                  ? 'Search by code (e.g. E11.65, I50.2) or clinical description…'
                  : 'Search WHO ICD-11 MMS (e.g. diabetes mellitus, pneumonia)…'
              }
              className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
            />
          </label>
        ) : whoMode === 'autocode' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runWhoAutocode();
            }}
            className="flex flex-1 max-w-xl gap-2"
          >
            <input
              type="text"
              value={whoAutocodeInput}
              onChange={(e) => setWhoAutocodeInput(e.target.value)}
              placeholder="Enter clinical phrase (e.g. acute myocardial infarction)…"
              className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-700/15"
            />
            <button
              type="submit"
              disabled={loading}
              className="rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-xs font-medium text-white hover:opacity-95 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              {loading ? 'Coding…' : 'Autocode'}
            </button>
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runWhoCodeInfo();
            }}
            className="flex flex-1 max-w-xl gap-2"
          >
            <input
              type="text"
              value={whoCodeInput}
              onChange={(e) => setWhoCodeInput(e.target.value)}
              placeholder="ICD-11 or postcoordinated code (e.g. 5A11, 1A00&XN62R)…"
              className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2.5 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-700/15"
            />
            <button
              type="submit"
              disabled={loading}
              className="rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-xs font-medium text-white hover:opacity-95 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              {loading ? 'Checking…' : 'Inspect'}
            </button>
          </form>
        )}

        {system === 'US' ? (
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 shrink-0">
            {(['billable', 'all', 'headers'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  filterMode === mode
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {mode === 'billable' ? 'Billable Only' : mode === 'headers' ? 'Headers Only' : 'All Codes'}
              </button>
            ))}
          </div>
        ) : (
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 shrink-0">
            {([
              ['search', 'Search'],
              ['autocode', 'Autocode'],
              ['codeinfo', 'Code Info'],
            ] as const).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  setWhoMode(mode);
                  setError('');
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  whoMode === mode
                    ? 'bg-white text-indigo-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {system === 'US' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          <div className="lg:col-span-7 overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 whitespace-nowrap">Code</th>
                    <th className="px-4 py-2.5">Official Description</th>
                    <th className="px-4 py-2.5 whitespace-nowrap text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading && (
                    <tr>
                      <td colSpan={3} className="px-4 py-8 text-center text-sm text-slate-500">
                        Searching FY2027 order file…
                      </td>
                    </tr>
                  )}
                  {!loading && error && (
                    <tr>
                      <td colSpan={3} className="px-4 py-8 text-center text-sm text-red-700">
                        {error}
                      </td>
                    </tr>
                  )}
                  {!loading && !error && results.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-4 py-8 text-center text-sm text-slate-500">
                        No matching FY2027 ICD-10-CM entries found.
                      </td>
                    </tr>
                  )}
                  {!loading &&
                    !error &&
                    results.map((item) => {
                      const active = selectedCode === item.code;
                      return (
                        <tr
                          key={item.rawCode}
                          onClick={() => inspectCode(item.code)}
                          className={`cursor-pointer transition-colors ${
                            active ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="px-4 py-2.5 font-mono text-xs font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                            {item.code}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">{item.longDesc}</td>
                          <td className="px-4 py-2.5 text-right text-xs whitespace-nowrap">
                            <span
                              className={
                                item.billable ? 'font-medium text-emerald-700' : 'text-slate-500'
                              }
                            >
                              {item.billable ? 'Billable' : 'Header'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5">
            {!selectedCode && (
              <div className="py-10 text-center">
                <p className="text-sm font-medium text-slate-900">Select a code to inspect hierarchy</p>
                <p className="mt-1 text-xs text-slate-500">
                  View parent categories, billable validity, and child specificity options from the CDC FY2027 order file.
                </p>
              </div>
            )}
            {selectedCode && detailLoading && (
              <p className="py-10 text-center text-sm text-slate-500">Loading {selectedCode}…</p>
            )}
            {selectedCode && !detailLoading && detail && (
              <div className="space-y-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xl font-semibold tabular-nums text-slate-900">
                      {detail.code}
                    </span>
                    <span
                      className={`text-xs font-medium ${
                        detail.billable ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {detail.billable ? 'Valid billable code' : 'Non-billable header'}
                    </span>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-slate-800">{detail.longDesc}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Short label: {detail.shortDesc} · Order key: <span className="font-mono">{detail.rawCode}</span>
                  </p>
                </div>

                {detail.parent && (
                  <div className="border-t border-slate-100 pt-4">
                    <p className="text-xs font-medium text-slate-500">Parent category</p>
                    <button
                      type="button"
                      onClick={() => inspectCode(detail.parent!.code)}
                      className="mt-1.5 flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-sm hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <span className="truncate">
                        <span className="font-mono text-xs font-semibold text-slate-900 mr-2">
                          {detail.parent.code}
                        </span>
                        <span className="text-slate-700">{detail.parent.longDesc}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    </button>
                  </div>
                )}

                {detail.children.length > 0 && (
                  <div className="border-t border-slate-100 pt-4">
                    <p className="text-xs font-medium text-slate-500">
                      More specific child codes ({detail.children.length})
                    </p>
                    <div className="mt-2 max-h-56 overflow-y-auto divide-y divide-slate-100">
                      {detail.children.map((child) => (
                        <button
                          key={child.code}
                          type="button"
                          onClick={() => inspectCode(child.code)}
                          className="flex w-full items-start justify-between gap-3 py-2 text-left text-xs hover:bg-slate-50 px-1.5 rounded cursor-pointer transition-colors"
                        >
                          <div>
                            <span className="font-mono font-semibold text-slate-900 mr-2 tabular-nums">
                              {child.code}
                            </span>
                            <span className="text-slate-700">{child.longDesc}</span>
                          </div>
                          <span
                            className={`shrink-0 ${
                              child.billable ? 'text-emerald-700 font-medium' : 'text-slate-400'
                            }`}
                          >
                            {child.billable ? 'Billable' : 'Header'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {detail.rules && (
                  <div className="border-t border-slate-100 pt-4 space-y-3">
                    <p className="text-xs font-medium text-slate-500">
                      Official CDC FY2027 Instructional Notes
                    </p>
                    {(
                      [
                        ['Excludes1', detail.rules.excludes1, 'text-red-800'],
                        ['Code First', detail.rules.codeFirst, 'text-amber-800'],
                        ['Use Additional Code', detail.rules.useAdditionalCode, 'text-teal-800'],
                        ['Code Also', detail.rules.codeAlso, 'text-slate-800'],
                        ['Excludes2', detail.rules.excludes2, 'text-slate-700'],
                        ['Includes', detail.rules.includes, 'text-slate-700'],
                        ['7th Character Extensions', detail.rules.seventhChar, 'text-slate-800'],
                      ] as const
                    )
                      .filter(([, list]) => list.length > 0)
                      .map(([label, list, labelClass]) => (
                        <div key={label} className="space-y-1">
                          <p className={`text-xs font-semibold ${labelClass}`}>{label}</p>
                          <ul className="space-y-1 text-xs leading-relaxed text-slate-600">
                            {list.slice(0, 8).map((note, idx) => (
                              <li key={`${label}-${idx}`}>
                                {note.text}{' '}
                                <span className="font-mono text-[11px] text-slate-400">
                                  ({note.sourceCode})
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    {detail.rules.excludes1.length === 0 &&
                      detail.rules.excludes2.length === 0 &&
                      detail.rules.codeFirst.length === 0 &&
                      detail.rules.useAdditionalCode.length === 0 &&
                      detail.rules.codeAlso.length === 0 &&
                      detail.rules.includes.length === 0 &&
                      detail.rules.seventhChar.length === 0 && (
                        <p className="text-xs text-slate-500">
                          No tabular instructional notes recorded on this code or its parent categories.
                        </p>
                      )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : whoMode === 'search' ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 whitespace-nowrap">ICD-11 Code</th>
                  <th className="px-4 py-2.5">WHO MMS Entity Title</th>
                  <th className="px-4 py-2.5 whitespace-nowrap">Chapter</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-sm text-slate-500">
                      Querying WHO ICD-11 MMS API v2…
                    </td>
                  </tr>
                )}
                {!loading && error && (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-sm text-red-700">
                      {error}
                    </td>
                  </tr>
                )}
                {!loading && !error && !whoConfigured && (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-xs text-slate-500">
                      Set WHO_ICD_BASE_URL to your running whoicd/icd-api Docker server (or add WHO_ICD_CLIENT_ID and WHO_ICD_CLIENT_SECRET) in Settings -&gt; Secrets to query live India ICD-11 MMS codes.
                    </td>
                  </tr>
                )}
                {!loading && !error && whoConfigured && whoResults.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-4 py-8 text-center text-sm text-slate-500">
                      No matching WHO ICD-11 MMS entries found.
                    </td>
                  </tr>
                )}
                {!loading &&
                  !error &&
                  whoResults.map((hit) => (
                    <tr
                      key={`${hit.code}-${hit.uri}`}
                      onClick={() => openCodeInfo(hit.code)}
                      className="cursor-pointer hover:bg-indigo-50/50 transition-colors"
                    >
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold tabular-nums text-indigo-800 whitespace-nowrap">
                        {hit.code}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{hit.title}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap">
                        {hit.chapter ?? '—'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : whoMode === 'autocode' ? (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}
          {!error && !whoAutocodeResult && !loading && (
            <p className="text-xs text-slate-500">
              Submit a clinical diagnostic phrase to call WHO <span className="font-mono">/icd/release/11/…/mms/autocode</span> and retrieve the single best matching ICD-11 code.
            </p>
          )}
          {whoAutocodeResult && (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-3">
                <div>
                  <p className="text-xs text-slate-500">Best match for “{whoAutocodeResult.searchText}”</p>
                  <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-indigo-900">
                    {whoAutocodeResult.theCode ?? 'No code matched'}
                  </p>
                </div>
                {whoAutocodeResult.theCode && (
                  <button
                    type="button"
                    onClick={() => openCodeInfo(whoAutocodeResult.theCode!)}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Inspect Code Info
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
                <div>
                  <dt className="text-slate-500">Matching Term</dt>
                  <dd className="mt-0.5 font-medium text-slate-900">{whoAutocodeResult.matchingText ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Match Level</dt>
                  <dd className="mt-0.5 font-mono text-slate-800">{whoAutocodeResult.matchLevel ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Score</dt>
                  <dd className="mt-0.5 font-mono tabular-nums text-slate-800">
                    {whoAutocodeResult.score !== null ? whoAutocodeResult.score : '—'}
                  </dd>
                </div>
              </dl>
              {(whoAutocodeResult.linearizationUri || whoAutocodeResult.foundationUri) && (
                <div className="border-t border-slate-100 pt-3 space-y-1 text-[11px] text-slate-600">
                  {whoAutocodeResult.linearizationUri && (
                    <p className="truncate font-mono">MMS URI: {whoAutocodeResult.linearizationUri}</p>
                  )}
                  {whoAutocodeResult.foundationUri && (
                    <p className="truncate font-mono">Foundation URI: {whoAutocodeResult.foundationUri}</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}
          {!error && !whoCodeInfo && !loading && (
            <p className="text-xs text-slate-500">
              Enter a simple ICD-11 code (e.g. <span className="font-mono">5A11</span>) or postcoordinated combination (e.g. <span className="font-mono">1A00&amp;XN62R</span>) to validate via WHO <span className="font-mono">/codeinfo/&#123;code&#125;</span>.
            </p>
          )}
          {whoCodeInfo && (
            <div className="space-y-3">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-3">
                <div>
                  <p className="font-mono text-2xl font-semibold tabular-nums text-indigo-900">{whoCodeInfo.code}</p>
                  <p className="text-xs text-slate-500">WHO ICD-11 MMS release {whoCodeInfo.releaseId}</p>
                </div>
                <span className={`text-xs font-medium ${whoCodeInfo.errorMessage ? 'text-amber-800' : 'text-emerald-700'}`}>
                  {whoCodeInfo.errorMessage
                    ? 'Validation notice'
                    : whoCodeInfo.isPostcoordinated
                      ? 'Postcoordinated combination'
                      : 'Single stem code'}
                </span>
              </div>
              {whoCodeInfo.errorMessage && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{whoCodeInfo.errorMessage}</p>
              )}
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
                <div>
                  <dt className="text-slate-500">Simplified Code</dt>
                  <dd className="mt-0.5 font-mono text-slate-900">{whoCodeInfo.simplifiedCode ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Stem URI</dt>
                  <dd className="mt-0.5 truncate font-mono text-slate-800">{whoCodeInfo.stemId ?? '—'}</dd>
                </div>
              </dl>
              {whoCodeInfo.rawSummary.length > 0 && (
                <div className="border-t border-slate-100 pt-3">
                  <p className="mb-2 text-xs font-medium text-slate-500">Additional code metadata</p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                    {whoCodeInfo.rawSummary.map((entry) => (
                      <div key={entry.label} className="rounded-lg bg-slate-50 px-3 py-2">
                        <span className="font-mono text-[11px] text-slate-500">{entry.label}</span>
                        <p className="mt-0.5 text-slate-800 break-words">{entry.value}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
