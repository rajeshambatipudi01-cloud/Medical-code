import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSupportedClinicalCodes } from './clinicalRules.ts';
import { analyzePdgmAndOasis } from './pdgmEngine.ts';
import type { Icd10CmIndex } from './icdIndex.ts';

const fakeIndex = {
  getByCode(code: string) {
    return {
      record: { code, billable: true, longDesc: `Description ${code}`, parentCode: null },
      rules: { excludes1: [], codeFirst: [], useAdditionalCode: [] },
    };
  },
} as unknown as Icd10CmIndex;

test('specific clinical rules preserve CKD stage and sacral ulcer stage', () => {
  const note = [
    'Assessment: Type 2 diabetes mellitus with hyperglycemia; chronic systolic (congestive) heart failure; chronic kidney disease stage 3b.',
    'Wound assessment: Pressure ulcer of the sacral region, stage 2.',
  ].join('\n');
  const codes = resolveSupportedClinicalCodes(fakeIndex, note).map((item) => item.code);
  assert.deepEqual(codes.sort(), ['E11.65', 'I50.22', 'L89.152', 'N18.32'].sort());
});

test('negative or historical wound mention does not create a wound code', () => {
  const note = 'Clinician documentation: No history of stroke, urinary tract infection, wound myiasis, or other infection is documented.';
  const codes = resolveSupportedClinicalCodes(fakeIndex, note).map((item) => item.code);
  assert.deepEqual(codes, []);
});

test('OASIS readiness recognizes homebound, plan-of-care, and functional evidence', () => {
  const note = 'Patient requires a walker and assistance from another person to leave the home. Leaving home requires considerable and taxing effort. Unsteady gait and fall risk assessed as elevated. Physician plan of care and orders are on file.';
  const result = analyzePdgmAndOasis(fakeIndex, [], note);
  const byId = new Map(result.oasisReadiness.map((item) => [item.id, item.found]));
  assert.equal(byId.get('homebound'), true);
  assert.equal(byId.get('plan-of-care'), true);
  assert.equal(byId.get('functional'), true);
});

test('documented CKD stage 3 without a/b maps to N18.30', () => {
  const codes = resolveSupportedClinicalCodes(fakeIndex, 'Assessment: chronic kidney disease stage 3.').map((item) => item.code);
  assert.deepEqual(codes, ['N18.30']);
});

test('preserves CKD stage 3b when PDF extraction splits the substage across lines', () => {
  const note = 'Assessment: chronic kidney disease stage 3\nb.';
  const codes = resolveSupportedClinicalCodes(fakeIndex, note).map((item) => item.code);
  assert.deepEqual(codes, ['N18.32']);
});


test('family history does not generate an active patient code', () => {
  const codes = resolveSupportedClinicalCodes(fakeIndex, 'Family history of type 2 diabetes mellitus with hyperglycemia.').map((item) => item.code);
  assert.deepEqual(codes, []);
});

test('unrelated history on a prior line does not suppress an active CKD diagnosis', () => {
  const codes = resolveSupportedClinicalCodes(fakeIndex, 'Past medical history: stroke.\\nAssessment: chronic kidney disease stage 3b.').map((item) => item.code);
  assert.deepEqual(codes, ['N18.32']);
});
