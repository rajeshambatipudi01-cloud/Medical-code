import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Icd10CmIndex } from './icdIndex.ts';
import { recheckEditedCodeSet } from './pipeline.ts';

const index = new Icd10CmIndex(path.resolve(process.cwd(), 'data'));

test('recheck fails the audit when a manually submitted code is unknown', () => {
  const result = recheckEditedCodeSet(index, {
    codes: [{ code: 'ZZZ999', origin: 'coder_selected' }],
    noteText: 'Synthetic test note: coder selected an unknown code.',
    serviceDate: '2027-01-02',
  });

  assert.equal(result.codes.length, 0);
  assert.ok(result.validationIssues.some((issue) => issue.severity === 'error'));
  assert.equal(result.auditorStatus, 'FAIL_REQUIRES_FIX');
  assert.equal(
    result.auditorChecks.find((check) => check.id === 'selected-code-validation')?.status,
    'fail',
  );
});

test('recheck fails the audit when a manually submitted code is a non-billable header', () => {
  const result = recheckEditedCodeSet(index, {
    codes: [{ code: 'E11', origin: 'coder_selected' }],
    noteText: 'Synthetic test note: coder selected a category header.',
    serviceDate: '2027-01-02',
  });

  assert.equal(result.codes.length, 1);
  assert.equal(result.codes[0].billable, false);
  assert.ok(result.validationIssues.some((issue) => issue.severity === 'error'));
  assert.equal(result.auditorStatus, 'FAIL_REQUIRES_FIX');
});
