export type PlaybookSystem = 'ICD-10-CM' | 'ICD-11 MMS' | 'Custom';

export interface PersonalRule {
  id: string;
  triggers: string[];
  primaryCode: string;
  secondaryCodes: string[];
  system: PlaybookSystem;
  category: string;
  note: string;
  updatedAt: string;
}

export interface PlaybookMatch {
  rule: PersonalRule;
  matchedPhrase: string;
  cautions: string[];
}

export const PLAYBOOK_STORAGE_KEY = 'hc_personal_playbook_v1';

export function makePlaybookRuleId(): string {
  return `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function checkPlaybookContextCaution(textLower: string, matchIdx: number): string[] {
  const prefix = textLower.slice(Math.max(0, matchIdx - 32), matchIdx);
  const flags: string[] = [];
  if (/\b(no|denies|negative for|without|ruled out|absent)\s+$/.test(prefix)) {
    flags.push('possible negated');
  }
  if (/\b(history of|hx of|past|resolved|prior)\s+$/.test(prefix)) {
    flags.push('possible history');
  }
  if (/\b(possible|probable|suspected|rule out|questionable)\s+$/.test(prefix)) {
    flags.push('uncertain');
  }
  return flags;
}

export function loadPlaybookRules(): PersonalRule[] {
  try {
    const raw = localStorage.getItem(PLAYBOOK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PersonalRule[]) : [];
  } catch {
    return [];
  }
}

export function saveRuleToPlaybook(input: {
  trigger: string;
  primaryCode: string;
  secondaryCodes?: string[];
  system: PlaybookSystem;
  category?: string;
  note?: string;
}): { saved: boolean; duplicate: boolean } {
  const trigger = input.trigger.trim().toLowerCase();
  const primaryCode = input.primaryCode.trim().toUpperCase();
  if (!trigger || !primaryCode) return { saved: false, duplicate: false };

  const existing = loadPlaybookRules();
  const isDup = existing.some(
    (r) =>
      r.primaryCode.toUpperCase() === primaryCode &&
      r.triggers.some((t) => t.toLowerCase() === trigger),
  );
  if (isDup) return { saved: false, duplicate: true };

  const next: PersonalRule[] = [
    {
      id: makePlaybookRuleId(),
      triggers: [trigger],
      primaryCode,
      secondaryCodes: (input.secondaryCodes ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean),
      system: input.system,
      category: input.category?.trim() || 'General',
      note: input.note?.trim() || '',
      updatedAt: new Date().toISOString().slice(0, 10),
    },
    ...existing,
  ];
  try {
    localStorage.setItem(PLAYBOOK_STORAGE_KEY, JSON.stringify(next));
    return { saved: true, duplicate: false };
  } catch {
    return { saved: false, duplicate: false };
  }
}

export function matchNoteAgainstPlaybook(noteText: string, rules: PersonalRule[]): PlaybookMatch[] {
  const text = noteText.trim();
  if (!text || rules.length === 0) return [];
  const lower = text.toLowerCase();
  const matches: PlaybookMatch[] = [];
  for (const rule of rules) {
    for (const trigger of rule.triggers) {
      const cleaned = trigger.trim();
      if (!cleaned) continue;
      const idx = lower.indexOf(cleaned.toLowerCase());
      if (idx !== -1) {
        matches.push({
          rule,
          matchedPhrase: text.slice(idx, idx + cleaned.length),
          cautions: checkPlaybookContextCaution(lower, idx),
        });
        break;
      }
    }
  }
  return matches;
}
