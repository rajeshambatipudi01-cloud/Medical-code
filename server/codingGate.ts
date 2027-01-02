export interface RequestedGateConfig {
  codingEnabled?: boolean;
  validationMode?: 'strict_exact' | 'token_assisted';
  enforceEffectiveDate?: boolean;
  includeHeaders?: boolean;
  indiaProfileValidated?: boolean;
  allowUnreviewed?: boolean;
}

export interface ServerGateConfig {
  codingEnabled: false;
  validationMode: 'strict_exact' | 'token_assisted';
  enforceEffectiveDate: true;
  includeHeaders: false;
  indiaProfileValidated: false;
  allowUnreviewed: false;
}

/**
 * Resolve coding safety gates on the server.
 *
 * The request may choose a matching strategy, but it cannot enable coding,
 * bypass the effective-date check, validate an India profile, include
 * non-billable headers, or approve unreviewed evidence.
 *
 * Keep coding disabled until the reference artifact has passed the project's
 * independent provenance and clinical-validation workflow.
 */
export function resolveServerGateConfig(
  requested?: RequestedGateConfig,
): ServerGateConfig {
  return {
    codingEnabled: false,
    validationMode: requested?.validationMode === 'strict_exact' ? 'strict_exact' : 'token_assisted',
    enforceEffectiveDate: true,
    includeHeaders: false,
    indiaProfileValidated: false,
    allowUnreviewed: false,
  };
}
