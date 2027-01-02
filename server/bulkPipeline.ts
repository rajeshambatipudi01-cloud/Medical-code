import type { Icd10CmIndexCore } from './icdIndexCore.ts';
import { runFullCodingPipeline } from './pipeline.ts';
import type { CodingResponse } from '../src/types.ts';

export const MAX_BULK_CHARTS = 100;
const MAX_NOTE_CHARS = 150_000;

export interface BulkChartInput {
  id: string;
  patientRef: string;
  noteText: string;
  serviceDate?: string;
  sourceType?: 'text' | 'pdf' | 'ocr';
  pageCount?: number;
}

export interface BulkChartResult {
  id: string;
  patientRef: string;
  status: 'done' | 'error';
  result?: CodingResponse;
  error?: string;
}

export interface BulkCodingSummary {
  total: number;
  succeeded: number;
  failed: number;
  totalCodes: number;
  totalQueries: number;
  totalConflicts: number;
  elapsedMs: number;
}

export interface BulkCodingResponse {
  jurisdiction: 'US' | 'IN';
  results: BulkChartResult[];
  summary: BulkCodingSummary;
}

export function runBulkCodingPipeline(
  index: Icd10CmIndexCore,
  items: BulkChartInput[],
  options: { jurisdiction?: 'US' | 'IN'; defaultServiceDate?: string } = {},
): BulkCodingResponse {
  const t0 = Date.now();
  const jurisdiction: 'US' | 'IN' = options.jurisdiction === 'IN' ? 'IN' : 'US';
  const defaultDate =
    options.defaultServiceDate && /^\d{4}-\d{2}-\d{2}$/.test(options.defaultServiceDate)
      ? options.defaultServiceDate
      : new Date().toISOString().slice(0, 10);

  const bounded = items.slice(0, MAX_BULK_CHARTS);
  const results: BulkChartResult[] = [];

  let succeeded = 0;
  let failed = 0;
  let totalCodes = 0;
  let totalQueries = 0;
  let totalConflicts = 0;

  for (let i = 0; i < bounded.length; i += 1) {
    const raw = bounded[i];
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : `bulk-${i + 1}`;
    const patientRef =
      typeof raw.patientRef === 'string' && raw.patientRef.trim()
        ? raw.patientRef.trim().slice(0, 60)
        : `SYN-B${String(i + 1).padStart(3, '0')}`;
    const noteText = typeof raw.noteText === 'string' ? raw.noteText : '';

    if (!noteText.trim()) {
      failed += 1;
      results.push({
        id,
        patientRef,
        status: 'error',
        error: 'Chart note text is empty.',
      });
      continue;
    }

    const serviceDate =
      typeof raw.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.serviceDate)
        ? raw.serviceDate
        : defaultDate;
    const sourceType = raw.sourceType === 'pdf' || raw.sourceType === 'ocr' ? raw.sourceType : 'text';
    const pageCount =
      typeof raw.pageCount === 'number' && Number.isFinite(raw.pageCount)
        ? Math.max(1, Math.min(200, Math.round(raw.pageCount)))
        : 1;

    try {
      const result = runFullCodingPipeline(index, {
        noteText: noteText.slice(0, MAX_NOTE_CHARS),
        jurisdiction,
        serviceDate,
        patientRef,
        sourceType,
        pageCount,
      });
      succeeded += 1;
      totalCodes += result.codes.length;
      totalQueries += result.clinicianQueries.length;
      totalConflicts += (result.tabularValidationIssues ?? []).filter((x) => x.severity === 'error').length;
      results.push({
        id,
        patientRef,
        status: 'done',
        result,
      });
    } catch (err) {
      failed += 1;
      results.push({
        id,
        patientRef,
        status: 'error',
        error: err instanceof Error ? err.message : 'Unable to code chart.',
      });
    }
  }

  return {
    jurisdiction,
    results,
    summary: {
      total: bounded.length,
      succeeded,
      failed,
      totalCodes,
      totalQueries,
      totalConflicts,
      elapsedMs: Date.now() - t0,
    },
  };
}
