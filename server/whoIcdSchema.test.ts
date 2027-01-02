import test from 'node:test';
import assert from 'node:assert/strict';
import { isCodeBearingWhoEntity, parseWhoIcdConcept } from './whoIcdSchema.ts';

test('parses compact WHO ICD JSON-LD properties and preserves release metadata', () => {
  const concept = parseWhoIcdConcept({
    '@context': {
      code: 'http://id.who.int/icd/schema/code',
      title: 'http://www.w3.org/2004/02/skos/core#prefLabel',
      definition: 'http://www.w3.org/2004/02/skos/core#definition',
      parent: 'http://www.w3.org/2004/02/skos/core#broaderTransitive',
      child: 'http://www.w3.org/2004/02/skos/core#narrowerTransitive',
      releaseId: 'http://id.who.int/icd/schema/releaseId',
      releaseDate: 'http://id.who.int/icd/schema/releaseDate',
      classKind: 'http://id.who.int/icd/schema/classKind',
      synonym: 'http://www.w3.org/2004/02/skos/core#altLabel',
      codingNote: 'http://id.who.int/icd/schema/codingNote',
    },
    '@id': 'http://id.who.int/icd/release/11/2026-01/mms/BA00',
    code: 'BA00',
    title: { '@value': 'Example condition', '@language': 'en' },
    definition: 'A synthetic fixture definition.',
    parent: ['http://id.who.int/icd/release/11/2026-01/mms/BA0Z'],
    child: [{ '@id': 'http://id.who.int/icd/release/11/2026-01/mms/BA001' }],
    releaseId: '2026-01',
    releaseDate: '2026-01-01',
    classKind: 'category',
    synonym: ['Example synonym'],
    codingNote: ['Synthetic coding note'],
  });

  assert.equal(concept.entityUri, 'http://id.who.int/icd/release/11/2026-01/mms/BA00');
  assert.equal(concept.code, 'BA00');
  assert.equal(concept.title, 'Example condition');
  assert.equal(concept.definition, 'A synthetic fixture definition.');
  assert.deepEqual(concept.parents, ['http://id.who.int/icd/release/11/2026-01/mms/BA0Z']);
  assert.deepEqual(concept.children, ['http://id.who.int/icd/release/11/2026-01/mms/BA001']);
  assert.equal(concept.releaseId, '2026-01');
  assert.equal(concept.classKind, 'category');
  assert.deepEqual(concept.synonyms, ['Example synonym']);
  assert.deepEqual(concept.codingNotes, ['Synthetic coding note']);
  assert.equal(isCodeBearingWhoEntity(concept), true);
});

test('parses full URI keys and does not treat an uncoded hierarchy node as a code', () => {
  const concept = parseWhoIcdConcept({
    '@id': 'http://id.who.int/icd/release/11/2026-01/mms/chapter01',
    'http://www.w3.org/2004/02/skos/core#prefLabel': [{ '@value': 'Chapter one' }],
    'http://www.w3.org/2004/02/skos/core#broaderTransitive': [],
    'http://id.who.int/icd/schema/classKind': 'chapter',
  });

  assert.equal(concept.title, 'Chapter one');
  assert.equal(concept.classKind, 'chapter');
  assert.equal(concept.code, null);
  assert.equal(isCodeBearingWhoEntity(concept), false);
});

test('rejects non-object API payloads', () => {
  assert.throws(() => parseWhoIcdConcept(null), /must be a JSON object/);
});
