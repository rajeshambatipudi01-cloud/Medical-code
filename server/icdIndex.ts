import fs from 'node:fs';
import path from 'node:path';

export interface IcdRecord {
  rawCode: string;
  code: string;
  billable: boolean;
  shortDesc: string;
  longDesc: string;
  parentCode: string | null;
  normalizedLong: string;
  normalizedShort: string;
  tokens: string[];
}

export interface IcdManifest {
  jurisdiction: string;
  code_system: string;
  release: string;
  publisher: string;
  effective_from: string;
  effective_to: string;
  source_artifact: string;
  source_zip_sha256: string;
  order_file_sha256: string;
  tabular_xml_file?: string;
  tabular_xml_sha256?: string;
  codes_with_rules?: number;
  total_records: number;
  billable_records: number;
  header_records: number;
  note: string;
}

export interface RawRuleEntry {
  includes?: string[];
  excludes1?: string[];
  excludes2?: string[];
  codeFirst?: string[];
  useAdditionalCode?: string[];
  codeAlso?: string[];
  notes?: string[];
  seventhChar?: string[];
}

export interface RuleNoteItem {
  sourceCode: string;
  text: string;
}

export interface EffectiveRules {
  includes: RuleNoteItem[];
  excludes1: RuleNoteItem[];
  excludes2: RuleNoteItem[];
  codeFirst: RuleNoteItem[];
  useAdditionalCode: RuleNoteItem[];
  codeAlso: RuleNoteItem[];
  notes: RuleNoteItem[];
  seventhChar: RuleNoteItem[];
}

export interface ValidationIssue {
  severity: 'error' | 'warning' | 'info';
  ruleType:
    | 'excludes1_conflict'
    | 'non_billable'
    | 'duplicate_code'
    | 'code_first_primary'
    | 'code_first'
    | 'use_additional_code'
    | 'code_also'
    | 'seventh_char_required';
  code: string;
  relatedCode?: string;
  sourceRuleCode?: string;
  message: string;
}

export interface CodeMatch {
  code: string;
  rawCode: string;
  title: string;
  shortDesc: string;
  billable: boolean;
  score: number;
  matchMethod: 'approved_exact_alias' | 'token_assisted' | 'code_selected';
  parentCode: string | null;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'without', 'due', 'from', 'into', 'other',
  'unspecified', 'not', 'elsewhere', 'classified', 'type', 'of', 'in', 'to',
  'on', 'at', 'by', 'or', 'as', 'is', 'an', 'a', 'no', 'has', 'had', 'have',
]);

// Common clinical shorthand -> expanded CDC ICD-10-CM phrasing for token-assisted matching
const CLINICAL_SYNONYMS: Record<string, string[]> = {
  dm2: ['type 2', 'diabetes', 'mellitus'],
  t2dm: ['type 2', 'diabetes', 'mellitus'],
  t1dm: ['type 1', 'diabetes', 'mellitus'],
  dm: ['diabetes', 'mellitus'],
  htn: ['essential', 'primary', 'hypertension'],
  chf: ['heart', 'failure'],
  hfref: ['systolic', 'heart', 'failure'],
  hfpef: ['diastolic', 'heart', 'failure'],
  copd: ['chronic', 'obstructive', 'pulmonary', 'disease'],
  ckd: ['chronic', 'kidney', 'disease'],
  uti: ['urinary', 'tract', 'infection'],
  cva: ['cerebral', 'infarction', 'stroke'],
  dvt: ['deep', 'vein', 'thrombosis', 'embolism'],
  afib: ['atrial', 'fibrillation'],
  sob: ['shortness', 'breath', 'dyspnea'],
  cad: ['atherosclerotic', 'heart', 'disease'],
  pad: ['peripheral', 'vascular', 'disease'],
  gerd: ['gastro', 'esophageal', 'reflux'],
  bph: ['benign', 'prostatic', 'hyperplasia'],
  oa: ['osteoarthritis'],
  ra: ['rheumatoid', 'arthritis'],
  bedsore: ['pressure', 'ulcer'],
  decubitus: ['pressure', 'ulcer'],
};

export function formatIcdCode(rawCode: string): string {
  const clean = rawCode.trim().toUpperCase().replace(/\./g, '');
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)}.${clean.slice(3)}`;
}

export function normalizePhrase(value: string): string {
  return (value.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(' ');
}

export function tokenize(value: string): string[] {
  const raw = value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of raw) {
    if (tok.length <= 1 && !/^\d$/.test(tok)) continue;
    if (STOP_WORDS.has(tok)) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

function expandClinicalTokens(phrase: string): string[] {
  const base = phrase.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const expanded: string[] = [];
  const seen = new Set<string>();
  const push = (t: string) => {
    if (t.length <= 1 && !/^\d$/.test(t)) return;
    if (STOP_WORDS.has(t)) return;
    if (!seen.has(t)) {
      seen.add(t);
      expanded.push(t);
    }
  };
  for (const tok of base) {
    const syn = CLINICAL_SYNONYMS[tok];
    if (syn) {
      for (const s of syn) {
        for (const sub of s.split(' ')) push(sub);
      }
    } else {
      push(tok);
    }
  }
  return expanded;
}

export class Icd10CmIndex {
  public readonly manifest: IcdManifest;
  public readonly records: IcdRecord[] = [];
  private readonly byRawCode = new Map<string, IcdRecord>();
  private readonly exactIndex = new Map<string, IcdRecord[]>();
  private readonly tokenPostings = new Map<string, number[]>();
  private readonly childrenByParent = new Map<string, IcdRecord[]>();
  private readonly rulesByCode = new Map<string, RawRuleEntry>();

  constructor(dataDir: string) {
    const manifestPath = path.join(dataDir, 'icd10cm-fy2027-manifest.json');
    const tsvPath = path.join(dataDir, 'icd10cm-fy2027.tsv');
    const rulesPath = path.join(dataDir, 'icd10cm-fy2027-rules.json');

    this.manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as IcdManifest;
    if (fs.existsSync(rulesPath)) {
      const parsedRules = JSON.parse(fs.readFileSync(rulesPath, 'utf-8')) as Record<string, RawRuleEntry>;
      for (const [key, val] of Object.entries(parsedRules)) {
        this.rulesByCode.set(key.toUpperCase(), val);
      }
    }
    const raw = fs.readFileSync(tsvPath, 'utf-8');
    const lines = raw.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length < 4) continue;
      const rawCode = parts[0].trim().toUpperCase();
      const billable = parts[1].trim() === '1';
      const shortDesc = parts[2].trim();
      const longDesc = parts[3].trim();
      if (!rawCode || !longDesc) continue;

      const code = formatIcdCode(rawCode);
      const normalizedLong = normalizePhrase(longDesc);
      const normalizedShort = normalizePhrase(shortDesc);
      const tokens = Array.from(new Set([...tokenize(longDesc), ...tokenize(shortDesc)]));

      const rec: IcdRecord = {
        rawCode,
        code,
        billable,
        shortDesc,
        longDesc,
        parentCode: null,
        normalizedLong,
        normalizedShort,
        tokens,
      };
      const idx = this.records.length;
      this.records.push(rec);
      this.byRawCode.set(rawCode, rec);

      const existingLong = this.exactIndex.get(normalizedLong);
      if (existingLong) existingLong.push(rec);
      else this.exactIndex.set(normalizedLong, [rec]);

      if (normalizedShort && normalizedShort !== normalizedLong) {
        const existingShort = this.exactIndex.get(normalizedShort);
        if (existingShort) existingShort.push(rec);
        else this.exactIndex.set(normalizedShort, [rec]);
      }

      for (const tok of tokens) {
        const list = this.tokenPostings.get(tok);
        if (list) list.push(idx);
        else this.tokenPostings.set(tok, [idx]);
      }
    }

    // Populate parent/child hierarchy using code prefixes
    for (const rec of this.records) {
      let parent: IcdRecord | undefined;
      for (let len = rec.rawCode.length - 1; len >= 3; len--) {
        const prefix = rec.rawCode.slice(0, len);
        const candidate = this.byRawCode.get(prefix);
        if (candidate) {
          parent = candidate;
          break;
        }
      }
      if (parent) {
        rec.parentCode = parent.code;
        const list = this.childrenByParent.get(parent.rawCode);
        if (list) list.push(rec);
        else this.childrenByParent.set(parent.rawCode, [rec]);
      }
    }
  }

  public getEffectiveRules(input: string): EffectiveRules {
    const formatted = formatIcdCode(input);
    const clean = formatted.replace(/\./g, '');
    const out: EffectiveRules = {
      includes: [],
      excludes1: [],
      excludes2: [],
      codeFirst: [],
      useAdditionalCode: [],
      codeAlso: [],
      notes: [],
      seventhChar: [],
    };
    const seen = new Set<string>();
    const chain: string[] = [];
    // Walk exact code -> parent prefixes down to 3-char category
    for (let len = clean.length; len >= 3; len--) {
      chain.push(formatIcdCode(clean.slice(0, len)));
    }
    for (const key of chain) {
      const entry = this.rulesByCode.get(key);
      if (!entry) continue;
      for (const field of [
        'includes',
        'excludes1',
        'excludes2',
        'codeFirst',
        'useAdditionalCode',
        'codeAlso',
        'notes',
        'seventhChar',
      ] as const) {
        const list = entry[field];
        if (!list) continue;
        for (const text of list) {
          const dedupeKey = `${field}|${text}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          out[field].push({ sourceCode: key, text });
        }
      }
    }
    return out;
  }

  public validateCodeSet(codes: string[]): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const seenRaw = new Set<string>();
    const normalizedCodes: Array<{ raw: string; formatted: string; rec: IcdRecord | undefined; index: number }> = [];

    for (let i = 0; i < codes.length; i++) {
      const raw = codes[i].trim().toUpperCase().replace(/\./g, '');
      if (!raw) continue;
      const formatted = formatIcdCode(raw);
      const rec = this.byRawCode.get(raw);
      normalizedCodes.push({ raw, formatted, rec, index: i });

      if (seenRaw.has(raw)) {
        issues.push({
          severity: 'warning',
          ruleType: 'duplicate_code',
          code: formatted,
          message: `Duplicate diagnosis code ${formatted} appears more than once in the sequence.`,
        });
      }
      seenRaw.add(raw);

      if (!rec) {
        issues.push({
          severity: 'error',
          ruleType: 'non_billable',
          code: formatted,
          message: `${formatted} was not found in the CDC FY2027 ICD-10-CM order file.`,
        });
        continue;
      }

      if (!rec.billable) {
        issues.push({
          severity: 'error',
          ruleType: 'non_billable',
          code: formatted,
          message: `${formatted} is a non-billable header category. Select a more specific billable child code.`,
        });
      }
    }

    // Check official CDC rules for each selected code
    const codePrefixPattern = /\b([A-TV-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?)(?:\.-|-\b)?/g;
    const reportedPairs = new Set<string>();

    for (const item of normalizedCodes) {
      if (!item.rec) continue;
      const rules = this.getEffectiveRules(item.raw);

      // 1. Excludes1 cross-code conflict check
      for (const note of rules.excludes1) {
        const refs = new Set<string>();
        codePrefixPattern.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = codePrefixPattern.exec(note.text)) !== null) {
          const refRaw = m[1].replace(/\./g, '').toUpperCase();
          if (refRaw.length >= 3) refs.add(refRaw);
        }
        for (const other of normalizedCodes) {
          if (other.raw === item.raw) continue;
          // Do not self-conflict inside same 3-char family unless explicitly listed as sibling
          const hit = Array.from(refs).some((prefix) => {
            if (prefix.length === 3 && item.raw.startsWith(prefix) && other.raw.startsWith(prefix)) {
              return false;
            }
            return other.raw === prefix || other.raw.startsWith(prefix);
          });
          if (hit) {
            const pairKey = [item.formatted, other.formatted].sort().join('|');
            if (!reportedPairs.has(pairKey)) {
              reportedPairs.add(pairKey);
              issues.push({
                severity: 'error',
                ruleType: 'excludes1_conflict',
                code: item.formatted,
                relatedCode: other.formatted,
                sourceRuleCode: note.sourceCode,
                message: `Excludes1 conflict between ${item.formatted} and ${other.formatted} (per ${note.sourceCode}): "${note.text}"`,
              });
            }
          }
        }
      }

      // 2. Code First sequencing guidance (especially severe if listed as Primary M1021)
      for (const note of rules.codeFirst) {
        issues.push({
          severity: item.index === 0 ? 'warning' : 'info',
          ruleType: item.index === 0 ? 'code_first_primary' : 'code_first',
          code: item.formatted,
          sourceRuleCode: note.sourceCode,
          message:
            item.index === 0
              ? `Primary diagnosis ${item.formatted} has a Code First rule (from ${note.sourceCode}): ${note.text}`
              : `Code First note on ${item.formatted} (from ${note.sourceCode}): ${note.text}`,
        });
      }

      // 3. Use Additional Code prompts (limit noise to top 2 per code)
      for (const note of rules.useAdditionalCode.slice(0, 2)) {
        issues.push({
          severity: 'info',
          ruleType: 'use_additional_code',
          code: item.formatted,
          sourceRuleCode: note.sourceCode,
          message: `Use additional code (from ${note.sourceCode}): ${note.text}`,
        });
      }

      // 4. 7th character extension reminder if non-billable or category requires extension
      if (rules.seventhChar.length > 0 && !item.rec.billable) {
        issues.push({
          severity: 'warning',
          ruleType: 'seventh_char_required',
          code: item.formatted,
          sourceRuleCode: rules.seventhChar[0].sourceCode,
          message: `${item.formatted} requires a 7th-character extension (${rules.seventhChar[0].sourceCode}).`,
        });
      }
    }

    return issues;
  }

  public getByCode(input: string): {
    record: IcdRecord;
    parent: IcdRecord | null;
    children: IcdRecord[];
    rules: EffectiveRules;
  } | null {
    const clean = input.trim().toUpperCase().replace(/\./g, '');
    const record = this.byRawCode.get(clean);
    if (!record) return null;
    const parent = record.parentCode
      ? this.byRawCode.get(record.parentCode.replace(/\./g, '')) ?? null
      : null;
    const children = (this.childrenByParent.get(clean) ?? []).slice(0, 60);
    const rules = this.getEffectiveRules(clean);
    return { record, parent, children, rules };
  }

  public search(
    query: string,
    options: { billableOnly?: boolean; headersOnly?: boolean; limit?: number } = {},
  ): IcdRecord[] {
    const trimmed = query.trim();
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const { billableOnly = false, headersOnly = false } = options;

    if (!trimmed) {
      const out: IcdRecord[] = [];
      for (const rec of this.records) {
        if (billableOnly && !rec.billable) continue;
        if (headersOnly && rec.billable) continue;
        out.push(rec);
        if (out.length >= limit) break;
      }
      return out;
    }

    const cleanCodeQuery = trimmed.toUpperCase().replace(/\./g, '');
    const looksLikeCode = /^[A-Z][0-9A-Z]{1,6}$/.test(cleanCodeQuery);
    const results: Array<{ rec: IcdRecord; score: number }> = [];

    if (looksLikeCode) {
      for (const rec of this.records) {
        if (billableOnly && !rec.billable) continue;
        if (headersOnly && rec.billable) continue;
        if (rec.rawCode === cleanCodeQuery) {
          results.push({ rec, score: 1000 });
        } else if (rec.rawCode.startsWith(cleanCodeQuery)) {
          results.push({ rec, score: 600 - rec.rawCode.length });
        }
      }
      if (results.length > 0) {
        results.sort((a, b) => b.score - a.score || a.rec.rawCode.localeCompare(b.rec.rawCode));
        return results.slice(0, limit).map((r) => r.rec);
      }
    }

    const normQuery = normalizePhrase(trimmed);
    const queryTokens = expandClinicalTokens(trimmed);
    if (queryTokens.length === 0) return [];

    // Candidate accumulation using postings lists (start with rarest token for speed)
    const postingLists = queryTokens
      .map((tok) => ({ tok, list: this.tokenPostings.get(tok) ?? [] }))
      .sort((a, b) => a.list.length - b.list.length);

    if (postingLists[0].list.length === 0) return [];

    const hitCounts = new Map<number, number>();
    // Seed from up to 3 rarest posting lists
    for (let i = 0; i < postingLists.length; i++) {
      const list = postingLists[i].list;
      if (i === 0 || list.length <= 12000) {
        for (let j = 0; j < list.length; j++) {
          const idx = list[j];
          hitCounts.set(idx, (hitCounts.get(idx) ?? 0) + 1);
        }
      } else {
        for (let j = 0; j < list.length; j++) {
          const idx = list[j];
          const c = hitCounts.get(idx);
          if (c !== undefined) hitCounts.set(idx, c + 1);
        }
      }
    }

    const minHits = queryTokens.length >= 3 ? Math.max(2, queryTokens.length - 1) : 1;
    for (const [idx, hits] of hitCounts) {
      if (hits < minHits) continue;
      const rec = this.records[idx];
      if (billableOnly && !rec.billable) continue;
      if (headersOnly && rec.billable) continue;

      let score = hits * 30;
      if (rec.normalizedLong === normQuery) score += 500;
      else if (rec.normalizedShort === normQuery) score += 450;
      else if (rec.normalizedLong.includes(normQuery)) score += 50;
      else if (rec.normalizedShort.includes(normQuery)) score += 35;

      if (rec.billable) score += 20;
      // Reward high precision so concise codes (e.g. I10 Essential (primary) hypertension)
      // outrank narrower multi-qualifier codes (e.g. O10.x pre-existing in childbirth)
      const precision = rec.tokens.length > 0 ? hits / rec.tokens.length : 0;
      score += precision * 180;
      // Favor concise exact descriptions over overly long obscure variants
      score -= Math.min(rec.longDesc.length / 8, 25);

      if (hits === queryTokens.length) score += 80;
      results.push({ rec, score });
    }

    results.sort((a, b) => b.score - a.score || a.rec.rawCode.localeCompare(b.rec.rawCode));
    return results.slice(0, limit).map((r) => r.rec);
  }

  public matchExactAlias(phrase: string, includeHeaders: boolean): CodeMatch[] {
    const norm = normalizePhrase(phrase);
    if (!norm) return [];
    const hits = this.exactIndex.get(norm) ?? [];
    const filtered = includeHeaders ? hits : hits.filter((r) => r.billable);
    return filtered.map((r) => ({
      code: r.code,
      rawCode: r.rawCode,
      title: r.longDesc,
      shortDesc: r.shortDesc,
      billable: r.billable,
      score: 100,
      matchMethod: 'approved_exact_alias',
      parentCode: r.parentCode,
    }));
  }

  public matchTokenAssisted(phrase: string, includeHeaders: boolean, limit = 8): CodeMatch[] {
    // Direct exact hit first
    const exact = this.matchExactAlias(phrase, includeHeaders);
    if (exact.length > 0) return exact.slice(0, limit);

    const norm = normalizePhrase(phrase);
    const matches = this.search(phrase, { billableOnly: !includeHeaders, limit: limit * 2 });
    const expandedTokens = expandClinicalTokens(phrase);

    return matches.slice(0, limit).map((r) => {
      const overlap = expandedTokens.filter((t) => r.tokens.includes(t)).length;
      const ratio = expandedTokens.length > 0 ? overlap / expandedTokens.length : 0;
      const containsBonus = r.normalizedLong.includes(norm) ? 0.15 : 0;
      const rawScore = Math.min(0.96, ratio * 0.8 + containsBonus);
      return {
        code: r.code,
        rawCode: r.rawCode,
        title: r.longDesc,
        shortDesc: r.shortDesc,
        billable: r.billable,
        score: Math.round(rawScore * 100),
        matchMethod: 'token_assisted',
        parentCode: r.parentCode,
      };
    });
  }
}
