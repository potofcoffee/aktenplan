const GRANT_TYPES = [
  'authorization_code',
  'refresh_token',
  'implicit',
  'client_credentials',
  'urn:ietf:params:oauth:grant-type:device_code',
  'urn:openid:params:grant-type:ciba',
] as const;
const RESPONSE_TYPES = ['code', 'token', 'id_token'] as const;
const TOKEN_ENDPOINT_AUTH_METHODS = [
  'none',
  'client_secret_basic',
  'client_secret_post',
  'client_secret_jwt',
  'private_key_jwt',
  'tls_client_auth',
  'self_signed_tls_client_auth',
] as const;
const SCOPES = [
  'openid',
  'offline_access',
  'aktenplan.read',
  'aktenplan.verwalten',
  'aktenplan.lernzentrum',
] as const;
const MAX_VALUES = 100;

type Feld =
  | 'grant_types'
  | 'response_types'
  | 'token_endpoint_auth_method'
  | 'scope'
  | 'redirect_uris'
  | 'application_type'
  | 'unknown';
type Diagnosegrund =
  | 'unsupported_metadata_value'
  | 'invalid_redirect_uri'
  | 'invalid_application_type'
  | 'invalid_client_metadata';

export interface OAuthDcrDiagnose {
  reason: Diagnosegrund;
  field: Feld;
  grantTypes: { known: string[]; unknownCount: number };
  responseTypes: { known: string[]; unknownCount: number };
  tokenEndpointAuthMethods: { known: string[]; unknownCount: number };
  scopes: { known: string[]; unknownCount: number };
  redirectUris: {
    count: number;
    https: number;
    httpLocalhost: number;
    httpOther: number;
    otherScheme: number;
    invalid: number;
  };
}

interface KlassifizierteWerte {
  known: string[];
  unknownCount: number;
}

function objekt(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function werte(value: unknown, splitString = false): unknown[] {
  if (Array.isArray(value)) return value.slice(0, MAX_VALUES);
  if (typeof value === 'string')
    return (splitString ? value.split(/\s+/u).filter(Boolean) : [value]).slice(0, MAX_VALUES);
  return value === undefined ? [] : [value];
}

function klassifiziereWerte(
  value: unknown,
  allowed: readonly string[],
  splitString = false,
): KlassifizierteWerte {
  const raw = werte(value, splitString);
  const allowedSet = new Set(allowed);
  const known = [
    ...new Set(
      raw.filter((entry): entry is string => typeof entry === 'string' && allowedSet.has(entry)),
    ),
  ].sort();
  const unknownCount = Math.min(
    MAX_VALUES,
    raw.filter((entry) => typeof entry !== 'string' || !allowedSet.has(entry)).length +
      (Array.isArray(value) ? Math.max(0, value.length - MAX_VALUES) : 0),
  );
  return { known, unknownCount };
}

function feldAusFehler(description: unknown): Feld {
  if (typeof description !== 'string') return 'unknown';
  const field =
    /^(grant_types|response_types|token_endpoint_auth_method|scope|redirect_uris|application_type)\b/u.exec(
      description,
    )?.[1];
  switch (field) {
    case 'grant_types':
    case 'response_types':
    case 'token_endpoint_auth_method':
    case 'scope':
    case 'redirect_uris':
    case 'application_type':
      return field;
    default:
      return 'unknown';
  }
}

function grundFuerFeld(field: Feld): Diagnosegrund {
  if (field === 'redirect_uris') return 'invalid_redirect_uri';
  if (field === 'application_type') return 'invalid_application_type';
  return field === 'unknown' ? 'invalid_client_metadata' : 'unsupported_metadata_value';
}

function klassifiziereRedirects(value: unknown): OAuthDcrDiagnose['redirectUris'] {
  const raw = Array.isArray(value)
    ? value.slice(0, MAX_VALUES)
    : value === undefined
      ? []
      : [value];
  const result = {
    count: raw.length,
    https: 0,
    httpLocalhost: 0,
    httpOther: 0,
    otherScheme: 0,
    invalid: 0,
  };
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.length > 2048) {
      result.invalid += 1;
      continue;
    }
    try {
      const uri = new URL(entry);
      if (uri.protocol === 'https:') result.https += 1;
      else if (
        uri.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname)
      )
        result.httpLocalhost += 1;
      else if (uri.protocol === 'http:') result.httpOther += 1;
      else result.otherScheme += 1;
    } catch {
      result.invalid += 1;
    }
  }
  return result;
}

/** Reduziert DCR-Metadaten auf feste OAuth-Werte und Zähler; nie Client-Rohtext zurückgeben. */
export function oauthDcrDiagnose(description: unknown, rawMetadata: unknown): OAuthDcrDiagnose {
  const metadata = objekt(rawMetadata);
  const field = feldAusFehler(description);
  return {
    reason: grundFuerFeld(field),
    field,
    grantTypes: klassifiziereWerte(metadata['grant_types'], GRANT_TYPES),
    responseTypes: klassifiziereWerte(metadata['response_types'], RESPONSE_TYPES),
    tokenEndpointAuthMethods: klassifiziereWerte(
      metadata['token_endpoint_auth_method'],
      TOKEN_ENDPOINT_AUTH_METHODS,
    ),
    scopes: klassifiziereWerte(metadata['scope'], SCOPES, true),
    redirectUris: klassifiziereRedirects(metadata['redirect_uris']),
  };
}
