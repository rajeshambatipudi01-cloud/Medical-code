import type { Jurisdiction, PipelineResponse } from '../types';

export interface SavedReviewRecord {
  id: string;
  signedAt: string;
  patientRef: string;
  serviceDate: string;
  jurisdiction: Jurisdiction;
  codeSystem: string;
  release: string;
  auditorStatus: PipelineResponse['auditorStatus'];
  primaryCode: string;
  codes: string[];
  pdgmGroup: string | null;
  comorbidityTier: string | null;
  oasisReady: string | null;
  queryCount: number;
  noteSummary: string;
}

const HISTORY_STORAGE_KEY = 'hc_signed_reviews_v1';
const MAX_REVIEWS = 50;

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function loadSavedReviews(): SavedReviewRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedReviewRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveReviewSnapshot(input: {
  patientRef: string;
  serviceDate: string;
  result: PipelineResponse;
}): SavedReviewRecord[] {
  const { patientRef, serviceDate, result } = input;
  const pdgm = result.pdgmAnalysis;

  const entry: SavedReviewRecord = {
    id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    signedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
    patientRef: patientRef.trim() || 'SYN-CASE',
    serviceDate,
    jurisdiction: result.jurisdiction,
    codeSystem: result.codeSystem,
    release: result.release,
    auditorStatus: result.auditorStatus,
    primaryCode: result.codes[0]?.code ?? '—',
    codes: result.codes.map((c) => c.code),
    pdgmGroup: pdgm?.clinicalGroupShort ?? null,
    comorbidityTier: pdgm?.comorbidityAdjustment ?? null,
    oasisReady: pdgm ? `${pdgm.readinessFoundCount}/${pdgm.readinessTotalCount}` : null,
    queryCount: result.clinicianQueries?.length ?? 0,
    noteSummary: result.auditorSummary,
  };

  const next = [entry, ...loadSavedReviews()].slice(0, MAX_REVIEWS);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function deleteSavedReview(id: string): SavedReviewRecord[] {
  const next = loadSavedReviews().filter((r) => r.id !== id);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function clearSavedReviews(): void {
  try {
    localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function buildShiftCsv(records: SavedReviewRecord[]): string {
  const header = [
    'Signed At (UTC)',
    'Patient Ref',
    'Service Date',
    'Jurisdiction',
    'Code System',
    'Release',
    'Auditor Status',
    'M1021 Primary',
    'Full Code Set',
    'PDGM Group',
    'Comorbidity Tier',
    'OASIS Ready',
    'Open Queries',
  ].join(',');

  const rows = records.map((r) =>
    [
      escapeCsvCell(r.signedAt),
      escapeCsvCell(r.patientRef),
      escapeCsvCell(r.serviceDate),
      escapeCsvCell(r.jurisdiction),
      escapeCsvCell(r.codeSystem),
      escapeCsvCell(r.release),
      escapeCsvCell(r.auditorStatus),
      escapeCsvCell(r.primaryCode),
      escapeCsvCell(r.codes.join('; ')),
      escapeCsvCell(r.pdgmGroup ?? ''),
      escapeCsvCell(r.comorbidityTier ?? ''),
      escapeCsvCell(r.oasisReady ?? ''),
      String(r.queryCount),
    ].join(','),
  );

  return [header, ...rows].join('\n');
}
