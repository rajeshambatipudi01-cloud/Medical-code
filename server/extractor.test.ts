import test from 'node:test';
import assert from 'node:assert/strict';
import { extractEvidenceFromText } from './extractor.ts';

test('extracts CKD stage 3b as a specific diagnosis candidate', () => {
  const note = [
    'Relevant medical history',
    'Chronic kidney disease stage 3b. Active diagnosis.',
  ].join('\n');
  const evidence = extractEvidenceFromText(note).filter((item) => item.category === 'condition_candidate');
  assert.ok(evidence.some((item) => item.candidate_text.toLowerCase() === 'chronic kidney disease stage 3b'));
  assert.ok(!evidence.some((item) => item.candidate_text.toLowerCase() === 'chronic kidney disease stage 3'));
});

test('extracts CKD stage 3a as a specific diagnosis candidate', () => {
  const evidence = extractEvidenceFromText('Chronic kidney disease stage 3a.').filter((item) => item.category === 'condition_candidate');
  assert.ok(evidence.some((item) => item.candidate_text.toLowerCase() === 'chronic kidney disease stage 3a'));
});


test('marks family-history evidence as historical rather than active patient diagnosis', () => {
  const evidence = extractEvidenceFromText('Family history of diabetes. Patient has hypertension.');
  const diabetes = evidence.find((item) => item.candidate_text.toLowerCase() === 'diabetes');
  const hypertension = evidence.find((item) => item.candidate_text.toLowerCase() === 'hypertension');
  assert.ok(diabetes?.context_flags.includes('possible_historical'));
  assert.ok(!hypertension?.context_flags.includes('possible_historical'));
});

test('scopes negation before but to the first condition only', () => {
  const evidence = extractEvidenceFromText('No diabetes, but hypertension is active.');
  const diabetes = evidence.find((item) => item.candidate_text.toLowerCase() === 'diabetes');
  const hypertension = evidence.find((item) => item.candidate_text.toLowerCase() === 'hypertension');
  assert.ok(diabetes?.context_flags.includes('possible_negated'));
  assert.ok(!hypertension?.context_flags.includes('possible_negated'));
});
