import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeClinicalDocumentWithAi } from './clinicalAi.ts';

test('cloud AI is optional and reports local-only mode when no API key is configured', async () => {
  const previous = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const result = await analyzeClinicalDocumentWithAi('Synthetic test note.');
    assert.equal(result.status, 'unconfigured');
    assert.deepEqual(result.findings, []);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previous;
  }
});
