import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Icd10CmIndex } from './icdIndex.ts';
import { recheckEditedCodeSet, runFullCodingPipeline } from './pipeline.ts';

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

test('synthetic note runs through evidence extraction, supported coding, validation and FHIR output', () => {
  const result = runFullCodingPipeline(index, {
    jurisdiction: 'US',
    serviceDate: '2027-01-02',
    patientRef: 'SYN-E2E-001',
    noteText: [
      'Assessment: Type 2 diabetes mellitus with hyperglycemia.',
      'Assessment: Chronic systolic (congestive) heart failure.',
      'Assessment: Chronic kidney disease stage 3b.',
      'Home health skilled nursing visit. Synthetic test data only.',
    ].join('\\n'),
  });

  const selected = result.codes.map((row) => row.code);
  assert.ok(selected.includes('E11.65'));
  assert.ok(selected.includes('I50.22'));
  assert.ok(selected.includes('N18.32'));
  assert.ok(result.extractedEvidence.length > 0);
  assert.ok(result.validationIssues.every((issue) => issue.severity !== 'error'));
  assert.equal(result.jurisdiction, 'US');
  assert.equal(result.release, 'FY2027');
  assert.ok(result.fhirBundle);
  assert.equal(result.fhirBundle.resourceType, 'Bundle');
});
