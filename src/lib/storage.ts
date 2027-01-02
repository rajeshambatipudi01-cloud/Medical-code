import type { PlaybookEntry, SignedReview } from '../types.ts';

const PLAYBOOK_KEY = 'hc_playbook_v2';
const HISTORY_KEY = 'hc_signed_reviews_v2';
const THEME_KEY = 'hc_theme_v1';

export function loadPlaybook(): PlaybookEntry[] {
  try {
    const raw = localStorage.getItem(PLAYBOOK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePlaybook(items: PlaybookEntry[]) {
  try {
    localStorage.setItem(PLAYBOOK_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSignedReviews(): SignedReview[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSignedReviews(items: SignedReview[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export function loadInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function saveTheme(theme: 'light' | 'dark') {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}
