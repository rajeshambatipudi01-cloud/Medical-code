import fs from 'node:fs';
import path from 'node:path';
import { Icd10CmIndexCore } from './icdIndexCore.ts';
import type { IcdManifest, RawRuleEntry } from './icdIndexCore.ts';

export {
  Icd10CmIndexCore,
  formatIcdCode,
  normalizePhrase,
  tokenize,
} from './icdIndexCore.ts';
export type {
  IcdRecord,
  IcdManifest,
  RawRuleEntry,
  RuleNoteItem,
  EffectiveRules,
  ValidationIssue,
  CodeMatch,
} from './icdIndexCore.ts';

function assertFy2027Manifest(manifest: IcdManifest): void {
  const required: Array<[keyof IcdManifest, string]> = [
    ['jurisdiction', 'US'],
    ['code_system', 'ICD-10-CM'],
    ['release', 'FY2027'],
    ['publisher', 'CDC/NCHS'],
    ['effective_from', '2026-10-01'],
    ['effective_to', '2027-09-30'],
  ];

  for (const [field, expected] of required) {
    if (manifest[field] !== expected) {
      throw new Error(
        `Invalid FY2027 ICD-10-CM manifest: ${String(field)} must be "${expected}".`,
      );
    }
  }

  for (const field of ['source_zip_sha256', 'order_file_sha256'] as const) {
    if (!/^[a-f0-9]{64}$/i.test(manifest[field] ?? '')) {
      throw new Error(
        `Invalid FY2027 ICD-10-CM manifest: ${field} must be a 64-character SHA-256 digest.`,
      );
    }
  }

  const counts = [
    manifest.total_records,
    manifest.billable_records,
    manifest.header_records,
  ];
  if (
    counts.some((value) => !Number.isSafeInteger(value) || value < 0) ||
    manifest.total_records !== manifest.billable_records + manifest.header_records
  ) {
    throw new Error(
      'Invalid FY2027 ICD-10-CM manifest: record counts must be non-negative integers and total_records must equal billable_records plus header_records.',
    );
  }
}

export class Icd10CmIndex extends Icd10CmIndexCore {
  constructor(dataDir: string) {
    const manifestPath = path.join(dataDir, 'icd10cm-fy2027-manifest.json');
    const tsvPath = path.join(dataDir, 'icd10cm-fy2027.tsv');
    const rulesPath = path.join(dataDir, 'icd10cm-fy2027-rules.json');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as IcdManifest;
    assertFy2027Manifest(manifest);

    let parsedRules: Record<string, RawRuleEntry> | null = null;
    if (fs.existsSync(rulesPath)) {
      parsedRules = JSON.parse(fs.readFileSync(rulesPath, 'utf-8')) as Record<string, RawRuleEntry>;
    }
    const raw = fs.readFileSync(tsvPath, 'utf-8');
    if (!raw.trim()) {
      throw new Error('FY2027 ICD-10-CM order file is empty.');
    }

    super(manifest, raw, parsedRules);

    const actualBillable = this.records.filter((record) => record.billable).length;
    const actualHeaders = this.records.length - actualBillable;
    if (
      this.records.length !== manifest.total_records ||
      actualBillable !== manifest.billable_records ||
      actualHeaders !== manifest.header_records
    ) {
      throw new Error(
        [
          'FY2027 ICD-10-CM reference integrity check failed.',
          `Manifest records: total=${manifest.total_records}, billable=${manifest.billable_records}, headers=${manifest.header_records}.`,
          `Loaded records: total=${this.records.length}, billable=${actualBillable}, headers=${actualHeaders}.`,
        ].join(' '),
      );
    }
  }
}
