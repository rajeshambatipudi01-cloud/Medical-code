import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveServerGateConfig } from './codingGate.ts';

test('client request cannot enable coding or bypass server safety gates', () => {
  const gates = resolveServerGateConfig({
    codingEnabled: true,
    validationMode: 'strict_exact',
    enforceEffectiveDate: false,
    includeHeaders: true,
    indiaProfileValidated: true,
    allowUnreviewed: true,
  } as never);

  assert.equal(gates.codingEnabled, false);
  assert.equal(gates.enforceEffectiveDate, true);
  assert.equal(gates.includeHeaders, false);
  assert.equal(gates.indiaProfileValidated, false);
  assert.equal(gates.allowUnreviewed, false);
  assert.equal(gates.validationMode, 'strict_exact');
});

test('token-assisted matching remains a presentation choice, not a safety override', () => {
  const gates = resolveServerGateConfig({ validationMode: 'token_assisted' });
  assert.equal(gates.validationMode, 'token_assisted');
  assert.equal(gates.codingEnabled, false);
  assert.equal(gates.allowUnreviewed, false);
});
