/**
 * Normalizes WHO ICD API JSON-LD entities without converting them into
 * another jurisdiction's coding system.
 *
 * WHO responses use compact JSON property names whose meanings are declared
 * in the response @context. This adapter accepts either those compact names
 * or their full schema/SKOS URI keys.
 */
export const WHO_ICD_SCHEMA = 'http://id.who.int/icd/schema/';
export const SKOS = 'http://www.w3.org/2004/02/skos/core#';

export interface WhoIcdConcept {
  entityUri: string | null;
  code: string | null;
  title: string | null;
  fullySpecifiedName: string | null;
  definition: string | null;
  longDefinition: string | null;
  parents: string[];
  children: string[];
  sourceUri: string | null;
  browserUrl: string | null;
  releaseId: string | null;
  releaseDate: string | null;
  classKind: string | null;
  synonyms: string[];
  inclusionTerms: string[];
  exclusionTerms: string[];
  indexTerms: string[];
  codingNotes: string[];
  notes: string[];
  codingHints: string[];
  postcoordinationScale: unknown[];
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function contextMap(raw: unknown): Map<string, string> {
  const map = new Map<string, string>();
  const contexts = Array.isArray(raw) ? raw : [raw];
  for (const context of contexts) {
    if (!isObject(context)) continue;
    for (const [key, value] of Object.entries(context)) {
      if (typeof value === 'string') map.set(key, value);
      else if (isObject(value) && typeof value['@id'] === 'string') {
        map.set(key, value['@id'] as string);
      }
    }
  }
  return map;
}

function valuesFor(data: JsonObject, alias: string, context: Map<string, string>): unknown[] {
  const uri = context.get(alias);
  const rawCandidates = [
    alias,
    uri,
    uri?.replace(/^https?:\/\//i, 'http://'),
    uri?.replace(/^https?:\/\//i, 'https://'),
    `${WHO_ICD_SCHEMA}${alias}`,
    `${WHO_ICD_SCHEMA}${alias}`.replace(/^http:\/\//i, 'https://'),
    `${SKOS}${alias}`,
    `${SKOS}${alias}`.replace(/^http:\/\//i, 'https://'),
  ];
  const candidates = rawCandidates.filter((value): value is string => Boolean(value));
  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      const value = data[key];
      return Array.isArray(value) ? value : [value];
    }
  }
  return [];
}

function scalar(value: unknown): string | null {
  if (typeof value === 'string' || typeof value === 'number') {
    const text = String(value).trim();
    return text || null;
  }
  if (isObject(value)) {
    if (typeof value['@value'] === 'string' || typeof value['@value'] === 'number') {
      return String(value['@value']).trim() || null;
    }
    if (typeof value['@id'] === 'string') return value['@id'];
  }
  return null;
}

function firstText(data: JsonObject, alias: string, context: Map<string, string>): string | null {
  for (const value of valuesFor(data, alias, context)) {
    const text = scalar(value);
    if (text) return text;
  }
  return null;
}

function textList(data: JsonObject, alias: string, context: Map<string, string>): string[] {
  return valuesFor(data, alias, context)
    .map(scalar)
    .filter((value): value is string => value !== null);
}

function uriList(data: JsonObject, alias: string, context: Map<string, string>): string[] {
  return textList(data, alias, context).filter((value) => /^https?:\/\//i.test(value));
}

export function parseWhoIcdConcept(input: unknown): WhoIcdConcept {
  if (!isObject(input)) throw new TypeError('WHO ICD entity must be a JSON object.');
  const context = contextMap(input['@context']);
  const title = firstText(input, 'title', context) ?? firstText(input, 'prefLabel', context);

  return {
    entityUri: firstText(input, '@id', context),
    code: firstText(input, 'code', context),
    title,
    fullySpecifiedName: firstText(input, 'fullySpecifiedName', context),
    definition: firstText(input, 'definition', context),
    longDefinition: firstText(input, 'longDefinition', context),
    parents: uriList(input, 'parent', context).length
      ? uriList(input, 'parent', context)
      : uriList(input, 'broaderTransitive', context),
    children: uriList(input, 'child', context).length
      ? uriList(input, 'child', context)
      : uriList(input, 'narrowerTransitive', context),
    sourceUri: firstText(input, 'source', context),
    browserUrl: firstText(input, 'browserUrl', context),
    releaseId: firstText(input, 'releaseId', context),
    releaseDate: firstText(input, 'releaseDate', context),
    classKind: firstText(input, 'classKind', context),
    synonyms: textList(input, 'synonym', context).length
      ? textList(input, 'synonym', context)
      : textList(input, 'altLabel', context),
    inclusionTerms: textList(input, 'inclusion', context),
    exclusionTerms: textList(input, 'exclusion', context),
    indexTerms: textList(input, 'indexTerm', context),
    codingNotes: textList(input, 'codingNote', context),
    notes: textList(input, 'note', context),
    codingHints: textList(input, 'codingHint', context),
    postcoordinationScale: valuesFor(input, 'postcoordinationScale', context),
  };
}

/**
 * Only a code-bearing classification entity should be offered as a code
 * candidate. A hierarchy node without a classification code is not codable.
 * This is a structural check, not a clinical or billing validation.
 */
export function isCodeBearingWhoEntity(concept: WhoIcdConcept): boolean {
  return Boolean(concept.code && concept.code.trim());
}
