import { authFetch } from '../lib/authFetch';
import { useState } from 'react';
import type { FormEvent } from 'react';

interface EmResult {
  code: string;
  family: string;
  patient_status: 'new' | 'established';
  selection_method: 'medical_decision_making' | 'total_time';
  mdm_level: string | null;
  total_time_minutes: number | null;
  typical_time_range_minutes: string;
  rationale: string;
  disclaimer: string;
}

export function EmCalculatorView() {
  const [patientStatus, setPatientStatus] = useState<'new' | 'established'>('established');
  const [method, setMethod] = useState<'mdm' | 'time'>('mdm');
  const [problems, setProblems] = useState<'minimal' | 'low' | 'moderate' | 'high'>('moderate');
  const [data, setData] = useState<'minimal' | 'limited' | 'moderate' | 'extensive'>('moderate');
  const [risk, setRisk] = useState<'minimal' | 'low' | 'moderate' | 'high'>('moderate');
  const [minutes, setMinutes] = useState('35');
  const [result, setResult] = useState<EmResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleCalculate = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload =
        method === 'mdm'
          ? { patient_status: patientStatus, selection_method: 'mdm', problems, data, risk }
          : {
              patient_status: patientStatus,
              selection_method: 'time',
              total_time_minutes: Number(minutes),
            };
      const res = await authFetch('/api/em/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as EmResult & { error?: string };
      if (!res.ok) throw new Error(json.error ?? 'Could not calculate E/M code.');
      setResult(json);
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : 'Calculation failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          US Office / Outpatient E/M Calculator
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          2-of-3 Medical Decision Making or total time estimator for CPT 99202–99205 and 99212–99215, ported from{' '}
          <span className="font-mono text-xs text-slate-800">backend/app/services/em_calculator.py</span>.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <form
          onSubmit={handleCalculate}
          className="lg:col-span-6 space-y-5 rounded-xl border border-slate-200 bg-white p-6"
        >
          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-600">Patient status</label>
            <div className="inline-flex w-full rounded-lg bg-slate-100 p-1">
              {(['established', 'new'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setPatientStatus(status)}
                  className={`flex-1 rounded-md py-2 text-xs font-medium cursor-pointer transition-colors ${
                    patientStatus === status
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {status === 'established' ? 'Established Patient' : 'New Patient'}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-600">Selection method</label>
            <div className="inline-flex w-full rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setMethod('mdm')}
                className={`flex-1 rounded-md py-2 text-xs font-medium cursor-pointer transition-colors ${
                  method === 'mdm'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Medical Decision Making (2 of 3)
              </button>
              <button
                type="button"
                onClick={() => setMethod('time')}
                className={`flex-1 rounded-md py-2 text-xs font-medium cursor-pointer transition-colors ${
                  method === 'time'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Total Time on Date of Service
              </button>
            </div>
          </div>

          {method === 'mdm' ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">Problems</label>
                <select
                  value={problems}
                  onChange={(e) => setProblems(e.target.value as typeof problems)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="minimal">Minimal</option>
                  <option value="low">Low</option>
                  <option value="moderate">Moderate</option>
                  <option value="high">High</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">Data</label>
                <select
                  value={data}
                  onChange={(e) => setData(e.target.value as typeof data)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="minimal">Minimal</option>
                  <option value="limited">Limited</option>
                  <option value="moderate">Moderate</option>
                  <option value="extensive">Extensive</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">Risk</label>
                <select
                  value={risk}
                  onChange={(e) => setRisk(e.target.value as typeof risk)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="minimal">Minimal</option>
                  <option value="low">Low</option>
                  <option value="moderate">Moderate</option>
                  <option value="high">High</option>
                </select>
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                Total minutes on date of service
              </label>
              <input
                type="number"
                min={0}
                max={300}
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
                className="w-full max-w-xs rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
          )}

          {error && <p className="text-xs font-medium text-red-700">{error}</p>}

          <button
            type="submit"
            disabled={busy}
            className="hc-btn-primary rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Calculating…' : 'Calculate E/M Code'}
          </button>
        </form>

        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6">
          {!result ? (
            <div className="py-12 text-center">
              <p className="text-sm font-medium text-slate-900">Ready to estimate E/M level</p>
              <p className="mt-1 text-xs text-slate-500">
                Choose patient status and either 2-of-3 MDM elements or total minutes to compute the suggested code and rationale.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-baseline justify-between border-b border-slate-100 pb-4">
                <div>
                  <p className="text-xs text-slate-500">{result.family}</p>
                  <p className="mt-1 font-mono text-4xl font-semibold tabular-nums text-slate-900">
                    {result.code}
                  </p>
                </div>
                <div className="text-right text-xs text-slate-600">
                  <p className="capitalize font-medium text-slate-900">
                    {result.patient_status} patient
                  </p>
                  <p className="font-mono tabular-nums mt-0.5">
                    Typical time: {result.typical_time_range_minutes} min
                  </p>
                </div>
              </div>
              <p className="text-sm leading-relaxed text-slate-800">{result.rationale}</p>
              <p className="text-xs leading-relaxed text-slate-500">{result.disclaimer}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
