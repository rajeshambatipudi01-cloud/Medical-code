export interface IcdRecord {
  code: string;
  rawCode: string;
  billable: boolean;
  shortDesc: string;
  longDesc: string;
  chapter: string;
  parentCode: string | null;
}

export interface CodeMatch {
  record: IcdRecord;
  score: number;
  method: 'exact_code' | 'exact_phrase' | 'token_assisted';
}

export interface IcdChapterMeta {
  id: string;
  label: string;
  range: string;
  count: number;
  billableCount: number;
}

export interface TabularRuleEntry {
  excludes1?: string[];
  excludes2?: string[];
  codeFirst?: string[];
  useAdditionalCode?: string[];
  codeAlso?: string[];
  includes?: string[];
}

export interface EffectiveTabularRules {
  code: string;
  inheritedFrom: string[];
  excludes1: string[];
  excludes2: string[];
  codeFirst: string[];
  useAdditionalCode: string[];
  codeAlso: string[];
  includes: string[];
}

export interface TabularValidationIssue {
  id: string;
  code: string;
  relatedCode?: string;
  severity: 'error' | 'warning' | 'info';
  ruleType: 'Excludes1' | 'CodeFirst' | 'UseAdditionalCode' | 'CodeAlso';
  message: string;
}

export interface IcdManifestInfo {
  release: string;
  publisher: string;
  effectiveFrom: string;
  effectiveTo: string;
  orderFileSha256: string;
  tabularXmlSha256: string;
  codesWithRules: number;
}

const CHAPTER_RANGES: Array<{ id: string; label: string; range: string; matches: (code: string) => boolean }> = [
  { id: 'A00-B99', label: 'Infectious & Parasitic', range: 'A00–B99', matches: (c) => /^[AB]/.test(c) },
  { id: 'C00-D49', label: 'Neoplasms', range: 'C00–D49', matches: (c) => /^C|^D[0-4]/.test(c) },
  { id: 'D50-D89', label: 'Blood & Immune', range: 'D50–D89', matches: (c) => /^D[5-8]/.test(c) },
  { id: 'E00-E89', label: 'Endocrine & Metabolic', range: 'E00–E89', matches: (c) => /^E/.test(c) },
  { id: 'F01-F99', label: 'Mental & Behavioral', range: 'F01–F99', matches: (c) => /^F/.test(c) },
  { id: 'G00-G99', label: 'Nervous System', range: 'G00–G99', matches: (c) => /^G/.test(c) },
  { id: 'H00-H59', label: 'Eye & Adnexa', range: 'H00–H59', matches: (c) => /^H[0-5]/.test(c) },
  { id: 'H60-H95', label: 'Ear & Mastoid', range: 'H60–H95', matches: (c) => /^H[6-9]/.test(c) },
  { id: 'I00-I99', label: 'Circulatory System', range: 'I00–I99', matches: (c) => /^I/.test(c) },
  { id: 'J00-J99', label: 'Respiratory System', range: 'J00–J99', matches: (c) => /^J/.test(c) },
  { id: 'K00-K95', label: 'Digestive System', range: 'K00–K95', matches: (c) => /^K/.test(c) },
  { id: 'L00-L99', label: 'Skin & Subcutaneous', range: 'L00–L99', matches: (c) => /^L/.test(c) },
  { id: 'M00-M99', label: 'Musculoskeletal', range: 'M00–M99', matches: (c) => /^M/.test(c) },
  { id: 'N00-N99', label: 'Genitourinary System', range: 'N00–N99', matches: (c) => /^N/.test(c) },
  { id: 'R00-R99', label: 'Symptoms & Signs', range: 'R00–R99', matches: (c) => /^R/.test(c) },
  { id: 'S00-T88', label: 'Injury & Poisoning', range: 'S00–T88', matches: (c) => /^[ST]/.test(c) },
  { id: 'Z00-Z99', label: 'Health Status & Aftercare', range: 'Z00–Z99', matches: (c) => /^Z/.test(c) },
];

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'from', 'that', 'this', 'into', 'onto', 'due',
  'caused', 'other', 'unspecified', 'not', 'elsewhere', 'classified', 'nec', 'nos',
]);

export function formatIcdCode(rawCode: string): string {
  const clean = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)}.${clean.slice(3)}`;
}

export function normalizePhrase(text: string): string {
  return text.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9.\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function tokenize(text: string): string[] {
  return normalizePhrase(text)
    .replace(/-/g, ' ')
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export function detectChapter(formattedCode: string): string {
  for (const ch of CHAPTER_RANGES) {
    if (ch.matches(formattedCode)) return ch.id;
  }
  return 'OTHER';
}

function extractRuleCodeRefs(note: string): string[] {
  const matches = note.match(/\b[A-TV-Z][0-9]{2}(?:\.[0-9A-Z]{1,4})?(?:-|\.\-)?/g) ?? [];
  return matches.map((m) => m.replace(/\.?-$/, '').toUpperCase());
}

function matchesCodePrefix(targetCode: string, refPrefix: string): boolean {
  const cleanTarget = targetCode.replace(/\./g, '').toUpperCase();
  const cleanRef = refPrefix.replace(/\./g, '').toUpperCase();
  return cleanRef.length >= 3 && cleanTarget.startsWith(cleanRef);
}

export class Icd10CmIndexCore {
  public readonly records: IcdRecord[] = [];
  public readonly byCode = new Map<string, IcdRecord>();
  public readonly byRawCode = new Map<string, IcdRecord>();
  public readonly byPhrase = new Map<string, IcdRecord[]>();
  public readonly childrenByCode = new Map<string, IcdRecord[]>();
  public readonly tokenIndex = new Map<string, number[]>();
  public readonly rulesByCode: Record<string, TabularRuleEntry>;
  public readonly release = 'FY2027';
  public readonly codeSystem = 'ICD-10-CM';
  public readonly totalRecords: number;
  public readonly billableRecords: number;
  public readonly headerRecords: number;
  public readonly rulesCount: number;
  public readonly chapters: IcdChapterMeta[] = [];

  constructor(rawTsv: string, rulesMap: Record<string, TabularRuleEntry> = {}) {
    this.rulesByCode = rulesMap;
    this.rulesCount = Object.keys(rulesMap).length;

    const lines = rawTsv.split(/\r?\n/);
    const chapterStats = new Map<string, { count: number; billable: number }>();
    let billableCount = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length < 4) continue;
      const rawCode = parts[0].trim().toUpperCase();
      const billable = parts[1].trim() === '1';
      const shortDesc = parts[2].trim();
      const longDesc = parts[3].trim();
      const code = formatIcdCode(rawCode);
      const chapter = detectChapter(code);

      const rec: IcdRecord = {
        code,
        rawCode,
        billable,
        shortDesc,
        longDesc,
        chapter,
        parentCode: null,
      };
      const idx = this.records.length;
      this.records.push(rec);
      this.byCode.set(code, rec);
      this.byRawCode.set(rawCode, rec);
      if (billable) billableCount += 1;

      const st = chapterStats.get(chapter) ?? { count: 0, billable: 0 };
      st.count += 1;
      if (billable) st.billable += 1;
      chapterStats.set(chapter, st);

      const normLong = normalizePhrase(longDesc);
      const normShort = normalizePhrase(shortDesc);
      if (normLong) {
        const list = this.byPhrase.get(normLong) ?? [];
        list.push(rec);
        this.byPhrase.set(normLong, list);
      }
      if (normShort && normShort !== normLong) {
        const list = this.byPhrase.get(normShort) ?? [];
        list.push(rec);
        this.byPhrase.set(normShort, list);
      }

      const uniqueTokens = new Set(tokenize(`${longDesc} ${shortDesc}`));
      for (const tok of uniqueTokens) {
        const arr = this.tokenIndex.get(tok);
        if (arr) arr.push(idx);
        else this.tokenIndex.set(tok, [idx]);
      }
    }

    for (const rec of this.records) {
      let cur = rec.rawCode;
      while (cur.length > 3) {
        cur = cur.slice(0, cur.length - 1);
        const parentFormatted = formatIcdCode(cur);
        if (this.byCode.has(parentFormatted)) {
          rec.parentCode = parentFormatted;
          const children = this.childrenByCode.get(parentFormatted) ?? [];
          children.push(rec);
          this.childrenByCode.set(parentFormatted, children);
          break;
        }
      }
    }

    this.totalRecords = this.records.length;
    this.billableRecords = billableCount;
    this.headerRecords = this.totalRecords - billableCount;
    this.chapters = CHAPTER_RANGES.map((ch) => {
      const st = chapterStats.get(ch.id) ?? { count: 0, billable: 0 };
      return {
        id: ch.id,
        label: ch.label,
        range: ch.range,
        count: st.count,
        billableCount: st.billable,
      };
    }).filter((c) => c.count > 0);
  }

  public getByCode(code: string): IcdRecord | undefined {
    const clean = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    return this.byRawCode.get(clean);
  }

  public getChildren(code: string): IcdRecord[] {
    const rec = this.getByCode(code);
    if (!rec) return [];
    return this.childrenByCode.get(rec.code) ?? [];
  }

  public getAncestors(code: string): IcdRecord[] {
    const rec = this.getByCode(code);
    if (!rec) return [];
    const ancestors: IcdRecord[] = [];
    let cur = rec.parentCode;
    while (cur) {
      const p = this.byCode.get(cur);
      if (!p) break;
      ancestors.unshift(p);
      cur = p.parentCode;
    }
    return ancestors;
  }

  public getMoreSpecificSiblings(code: string): IcdRecord[] {
    const rec = this.getByCode(code);
    if (!rec || !rec.parentCode) return [];
    const isUnspecified = /\bunspecified\b|\bnot otherwise specified\b/i.test(rec.longDesc);
    if (!isUnspecified) return [];
    return (this.childrenByCode.get(rec.parentCode) ?? []).filter(
      (sib) => sib.billable && sib.code !== rec.code && !/\bunspecified\b/i.test(sib.longDesc),
    );
  }

  public getEffectiveRules(code: string): EffectiveTabularRules {
    const rec = this.getByCode(code);
    const out: EffectiveTabularRules = {
      code: rec?.code ?? code.toUpperCase(),
      inheritedFrom: [],
      excludes1: [],
      excludes2: [],
      codeFirst: [],
      useAdditionalCode: [],
      codeAlso: [],
      includes: [],
    };
    if (!rec) return out;

    const chain = [...this.getAncestors(rec.code), rec];
    const pushUnique = (target: string[], items: string[] | undefined) => {
      if (!items) return;
      for (const item of items) {
        if (item && !target.includes(item)) target.push(item);
      }
    };

    for (const node of chain) {
      const entry = this.rulesByCode[node.code] ?? this.rulesByCode[node.rawCode];
      if (!entry) continue;
      if (node.code !== rec.code) out.inheritedFrom.push(node.code);
      pushUnique(out.excludes1, entry.excludes1);
      pushUnique(out.excludes2, entry.excludes2);
      pushUnique(out.codeFirst, entry.codeFirst);
      pushUnique(out.useAdditionalCode, entry.useAdditionalCode);
      pushUnique(out.codeAlso, entry.codeAlso);
      pushUnique(out.includes, entry.includes);
    }

    return out;
  }

  /**
   * Checks a final code list against official CDC FY2027 Tabular XML rules
   * (Excludes1 conflicts, CodeFirst reminders, UseAdditionalCode reminders).
   */
  public validateCodeSet(codes: string[]): TabularValidationIssue[] {
    const issues: TabularValidationIssue[] = [];
    const seen = new Set<string>();
    const uniqueCodes = [...new Set(codes.map((c) => c.toUpperCase()))];

    for (const code of uniqueCodes) {
      const rules = this.getEffectiveRules(code);

      // Check Excludes1 pairs against other codes in the same chart
      for (const note of rules.excludes1) {
        const refs = extractRuleCodeRefs(note);
        for (const other of uniqueCodes) {
          if (other === code) continue;
          if (refs.some((ref) => matchesCodePrefix(other, ref))) {
            const pairKey = `ex1:${[code, other].sort().join('|')}`;
            if (!seen.has(pairKey)) {
              seen.add(pairKey);
              issues.push({
                id: pairKey,
                code,
                relatedCode: other,
                severity: 'error',
                ruleType: 'Excludes1',
                message: `${code} and ${other} may not be coded together — ${note}`,
              });
            }
          }
        }
      }

      // Surface concise UseAdditionalCode reminder when referenced code group is absent
      if (rules.useAdditionalCode.length > 0) {
        const joined = rules.useAdditionalCode.join(' ');
        const refs = extractRuleCodeRefs(joined);
        const satisfied = refs.some((ref) => uniqueCodes.some((other) => other !== code && matchesCodePrefix(other, ref)));
        if (!satisfied && refs.length > 0) {
          const key = `uac:${code}`;
          if (!seen.has(key)) {
            seen.add(key);
            issues.push({
              id: key,
              code,
              severity: 'info',
              ruleType: 'UseAdditionalCode',
              message: `If documented, consider adding secondary code per CDC guidance: ${rules.useAdditionalCode.slice(0, 3).join('; ')}`,
            });
          }
        }
      }

      // Surface concise CodeFirst note if applicable
      if (rules.codeFirst.length > 0) {
        const key = `cf:${code}`;
        if (!seen.has(key)) {
          seen.add(key);
          issues.push({
            id: key,
            code,
            severity: 'warning',
            ruleType: 'CodeFirst',
            message: `Check underlying condition sequencing: ${rules.codeFirst.slice(0, 2).join('; ')}`,
          });
        }
      }
    }

    return issues;
  }

  /**
   * Validates a coder-supplied ICD-10-CM code list for unknown codes,
   * non-billable header codes, and official FY2027 Tabular XML conflicts.
   */
  public validateManualCodeSet(codes: string[]): {
    allValid: boolean;
    checkedCodes: Array<{
      input: string;
      code: string;
      status: 'valid_billable' | 'header_only' | 'unknown';
      description?: string;
      billable: boolean;
    }>;
    unknownCodes: string[];
    headerCodes: string[];
    issues: TabularValidationIssue[];
    errorCount: number;
    warningCount: number;
  } {
    const seen = new Set<string>();
    const checkedCodes: Array<{
      input: string;
      code: string;
      status: 'valid_billable' | 'header_only' | 'unknown';
      description?: string;
      billable: boolean;
    }> = [];
    const unknownCodes: string[] = [];
    const headerCodes: string[] = [];
    const resolvedCodes: string[] = [];

    for (const raw of codes) {
      const input = String(raw ?? '').trim();
      if (!input) continue;
      const normalized = input.toUpperCase().replace(/[^A-Z0-9.]/g, '');
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);

      const rec = this.getByCode(normalized);
      if (!rec) {
        unknownCodes.push(normalized);
        checkedCodes.push({
          input,
          code: normalized,
          status: 'unknown',
          billable: false,
        });
      } else if (!rec.billable) {
        headerCodes.push(rec.code);
        resolvedCodes.push(rec.code);
        checkedCodes.push({
          input,
          code: rec.code,
          status: 'header_only',
          description: rec.longDesc,
          billable: false,
        });
      } else {
        resolvedCodes.push(rec.code);
        checkedCodes.push({
          input,
          code: rec.code,
          status: 'valid_billable',
          description: rec.longDesc,
          billable: true,
        });
      }
    }

    const issues = this.validateCodeSet(resolvedCodes);
    const errorCount =
      unknownCodes.length +
      headerCodes.length +
      issues.filter((i) => i.severity === 'error').length;
    const warningCount = issues.filter((i) => i.severity === 'warning').length;

    return {
      allValid: errorCount === 0,
      checkedCodes,
      unknownCodes,
      headerCodes,
      issues,
      errorCount,
      warningCount,
    };
  }

  public search(
    query: string,
    options: { billableOnly?: boolean; chapter?: string; limit?: number } = {},
  ): IcdRecord[] {
    const { billableOnly = false, chapter = 'ALL', limit = 60 } = options;
    const trimmed = query.trim();
    if (!trimmed) {
      const out: IcdRecord[] = [];
      for (const rec of this.records) {
        if (billableOnly && !rec.billable) continue;
        if (chapter !== 'ALL' && rec.chapter !== chapter) continue;
        out.push(rec);
        if (out.length >= limit) break;
      }
      return out;
    }

    const upperClean = trimmed.toUpperCase().replace(/[^A-Z0-9.]/g, '');
    if (/^[A-Z][0-9]/.test(upperClean)) {
      const prefix = upperClean.replace(/\./g, '');
      const exact: IcdRecord[] = [];
      const prefixMatches: IcdRecord[] = [];
      for (const rec of this.records) {
        if (billableOnly && !rec.billable) continue;
        if (chapter !== 'ALL' && rec.chapter !== chapter) continue;
        if (rec.rawCode === prefix) exact.push(rec);
        else if (rec.rawCode.startsWith(prefix)) prefixMatches.push(rec);
        if (prefixMatches.length >= limit * 2) break;
      }
      return [...exact, ...prefixMatches].slice(0, limit);
    }

    const queryTokens = tokenize(trimmed);
    if (queryTokens.length === 0) return [];

    const counts = new Map<number, number>();
    const sortedTokens = [...new Set(queryTokens)].sort(
      (a, b) => (this.tokenIndex.get(a)?.length ?? 0) - (this.tokenIndex.get(b)?.length ?? 0),
    );
    const primaryCap = 6000;
    for (const tok of sortedTokens) {
      const postings = this.tokenIndex.get(tok);
      if (!postings) continue;
      const limitPostings = postings.length > primaryCap ? postings.slice(0, primaryCap) : postings;
      for (let i = 0; i < limitPostings.length; i += 1) {
        const docIdx = limitPostings[i];
        counts.set(docIdx, (counts.get(docIdx) ?? 0) + 1);
      }
    }

    const normQuery = normalizePhrase(trimmed);
    const minHits = queryTokens.length >= 3 ? Math.max(2, queryTokens.length - 1) : 1;
    const scored: Array<{ rec: IcdRecord; score: number }> = [];

    for (const [docIdx, hits] of counts.entries()) {
      if (hits < minHits) continue;
      const rec = this.records[docIdx];
      if (billableOnly && !rec.billable) continue;
      if (chapter !== 'ALL' && rec.chapter !== chapter) continue;

      const normLong = normalizePhrase(rec.longDesc);
      let score = hits * 30;
      if (normLong === normQuery) score += 120;
      else if (normLong.includes(normQuery)) score += 45;
      if (rec.billable) score += 8;
      if (/\bunspecified\b/i.test(rec.longDesc)) score -= 6;
      score -= Math.min(20, Math.abs(rec.longDesc.length - trimmed.length) * 0.15);

      scored.push({ rec, score });
    }

    scored.sort((a, b) => b.score - a.score || a.rec.code.localeCompare(b.rec.code));
    return scored.slice(0, limit).map((s) => s.rec);
  }

  public matchBestBillable(phrase: string): CodeMatch | null {
    const trimmed = phrase.trim();
    if (!trimmed) return null;
    const upperClean = trimmed.toUpperCase().replace(/[^A-Z0-9.]/g, '');
    if (/^[A-Z][0-9][0-9A-Z.]{0,6}$/.test(upperClean)) {
      const rec = this.getByCode(upperClean);
      if (rec && rec.billable) return { record: rec, score: 100, method: 'exact_code' };
    }
    const norm = normalizePhrase(trimmed);
    const exactList = this.byPhrase.get(norm);
    if (exactList && exactList.length > 0) {
      const billable = exactList.find((r) => r.billable);
      if (billable) return { record: billable, score: 98, method: 'exact_phrase' };
    }
    const results = this.search(trimmed, { billableOnly: true, limit: 5 });
    if (results.length === 0) return null;
    const queryTokens = new Set(tokenize(trimmed));
    const top = results[0];
    const descTokens = new Set(tokenize(top.longDesc));
    let overlap = 0;
    for (const t of queryTokens) if (descTokens.has(t)) overlap += 1;
    const coverage = queryTokens.size > 0 ? overlap / queryTokens.size : 0;
    if (coverage < 0.6) return null;
    return { record: top, score: Math.round(68 + coverage * 24), method: 'token_assisted' };
  }
}
