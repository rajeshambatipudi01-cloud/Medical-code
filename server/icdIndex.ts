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

export class Icd10CmIndex extends Icd10CmIndexCore {
  constructor(dataDir: string) {
    const manifestPath = path.join(dataDir, 'icd10cm-fy2027-manifest.json');
    const tsvPath = path.join(dataDir, 'icd10cm-fy2027.tsv');
    const rulesPath = path.join(dataDir, 'icd10cm-fy2027-rules.json');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as IcdManifest;
    let parsedRules: Record<string, RawRuleEntry> | null = null;
    if (fs.existsSync(rulesPath)) {
      parsedRules = JSON.parse(fs.readFileSync(rulesPath, 'utf-8')) as Record<string, RawRuleEntry>;
    }
    const raw = fs.readFileSync(tsvPath, 'utf-8');
    super(manifest, raw, parsedRules);
  }
}
