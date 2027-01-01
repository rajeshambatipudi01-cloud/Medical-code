import { useEffect, useState } from 'react';
import { Search, ChevronRight } from 'lucide-react';
import type { IcdDetailResult, IcdSearchResult, ManifestResponse } from '../types';

interface CodeBrowserViewProps {
  manifest: ManifestResponse | null;
}

export function CodeBrowserView({ manifest }: CodeBrowserViewProps) {
  const [query, setQuery] = useState('type 2 diabetes hyperglycemia');
  const [filterMode, setFilterMode] = useState<'all' | 'billable' | 'headers'>('billable');
  const [results, setResults] = useState<IcdSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [detail, setDetail] = useState<IcdDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({
          q: query,
          limit: '50',
          billableOnly: filterMode === 'billable' ? 'true' : 'false',
          headersOnly: filterMode === 'headers' ? 'true' : 'false',
        });
        const res = await fetch(`/api/codes/search?${params.toString()}`);
        if (!res.ok) throw new Error('Search request failed.');
        const data = (await res.json()) as { results: IcdSearchResult[] };
        setResults(data.results);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not search FY2027 codes.');
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, filterMode]);

  const inspectCode = async (code: string) => {
    setSelectedCode(code);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/codes/${encodeURIComponent(code)}`);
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
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            FY2027 ICD-10-CM Reference Index
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {manifest
              ? `${manifest.us.total_records.toLocaleString()} official CDC codes · ${manifest.us.billable_records.toLocaleString()} billable · ${manifest.us.header_records.toLocaleString()} header categories · Effective ${manifest.us.effective_from} to ${manifest.us.effective_to}`
              : 'Loading official CDC FY2027 order file manifest…'}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative flex-1 max-w-xl">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by code (e.g. E11.65, I50.2) or clinical description…"
            className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
          />
        </label>

        <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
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
      </div>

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
    </div>
  );
}
