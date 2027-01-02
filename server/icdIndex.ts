import fs from 'node:fs';
import path from 'node:path';
import {
  Icd10CmIndexCore,
  type IcdManifestInfo,
  type TabularRuleEntry,
} from './icdIndexCore.ts';

export {
  Icd10CmIndexCore,
  formatIcdCode,
  normalizePhrase,
  tokenize,
  detectChapter,
} from './icdIndexCore.ts';
export type {
  IcdRecord,
  CodeMatch,
  IcdChapterMeta,
  TabularRuleEntry,
  EffectiveTabularRules,
  TabularValidationIssue,
  IcdManifestInfo,
} from './icdIndexCore.ts';

export class Icd10CmIndex extends Icd10CmIndexCore {
  public readonly sourcePath: string;
  public readonly manifest: IcdManifestInfo;

  constructor(dataDir: string) {
    const tsvPath = path.join(dataDir, 'icd10cm-fy2027.tsv');
    const rulesPath = path.join(dataDir, 'icd10cm-fy2027-rules.json');
    const manifestPath = path.join(dataDir, 'icd10cm-fy2027-manifest.json');

    const raw = fs.readFileSync(tsvPath, 'utf-8');
    let rulesMap: Record<string, TabularRuleEntry> = {};
    if (fs.existsSync(rulesPath)) {
      rulesMap = JSON.parse(fs.readFileSync(rulesPath, 'utf-8')) as Record<string, TabularRuleEntry>;
    }
    super(raw, rulesMap);
    this.sourcePath = tsvPath;

    if (fs.existsSync(manifestPath)) {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
      this.manifest = {
        release: String(m.release ?? 'FY2027'),
        publisher: String(m.publisher ?? 'CDC/NCHS'),
        effectiveFrom: String(m.effective_from ?? '2026-10-01'),
        effectiveTo: String(m.effective_to ?? '2027-09-30'),
        orderFileSha256: String(m.order_file_sha256 ?? ''),
        tabularXmlSha256: String(m.tabular_xml_sha256 ?? ''),
        codesWithRules: Number(m.codes_with_rules ?? this.rulesCount),
      };
    } else {
      this.manifest = {
        release: 'FY2027',
        publisher: 'CDC/NCHS',
        effectiveFrom: '2026-10-01',
        effectiveTo: '2027-09-30',
        orderFileSha256: '',
        tabularXmlSha256: '',
        codesWithRules: this.rulesCount,
      };
    }
  }
}
