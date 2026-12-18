import { describe, expect, it } from 'vitest';
import { oauthDcrDiagnose } from '../../src/security/oauth-diagnostics.js';

describe('datensparsame OAuth-DCR-Diagnose', () => {
  it('klassifiziert Fehler und bekannte Metadatenwerte ohne Rohwerte zu übernehmen', () => {
    expect(
      oauthDcrDiagnose("grant_types can only contain 'implicit' or 'authorization_code'", {
        grant_types: ['authorization_code', 'refresh_token', 'attacker-secret'],
        response_types: ['code', 'custom-response'],
        token_endpoint_auth_method: 'none',
        scope: 'openid aktenplan.read private-scope',
        redirect_uris: [
          'https://chatgpt.com/connector_platform_oauth_redirect',
          'http://localhost:3000/callback?token=secret',
          'data:text/plain,private',
          'invalid uri',
        ],
        client_name: 'private client name',
      }),
    ).toEqual({
      reason: 'unsupported_metadata_value',
      field: 'grant_types',
      grantTypes: { known: ['authorization_code', 'refresh_token'], unknownCount: 1 },
      responseTypes: { known: ['code'], unknownCount: 1 },
      tokenEndpointAuthMethods: { known: ['none'], unknownCount: 0 },
      scopes: { known: ['aktenplan.read', 'openid'], unknownCount: 1 },
      redirectUris: {
        count: 4,
        https: 1,
        httpLocalhost: 1,
        httpOther: 0,
        otherScheme: 1,
        invalid: 1,
      },
    });
  });

  it('gibt unbekannte Fehlertexte oder Metadaten niemals zurück', () => {
    const result = oauthDcrDiagnose('private secret value', {
      redirect_uris: ['https://private.example/callback?token=secret'],
      client_name: 'private client name',
    });

    expect(result.reason).toBe('invalid_client_metadata');
    expect(result.field).toBe('unknown');
    expect(JSON.stringify(result)).not.toMatch(/private|secret|callback/iu);
    expect(result.redirectUris).toEqual({
      count: 1,
      https: 1,
      httpLocalhost: 0,
      httpOther: 0,
      otherScheme: 0,
      invalid: 0,
    });
  });

  it('begrenzt auch fehlerhafte und übergroße Eingaben auf feste Zähler', () => {
    const result = oauthDcrDiagnose(undefined, {
      grant_types: ['x'.repeat(5000), null, 12],
      redirect_uris: ['file:///private/path'],
    });

    expect(result.reason).toBe('invalid_client_metadata');
    expect(result.grantTypes).toEqual({ known: [], unknownCount: 3 });
    expect(result.redirectUris).toEqual({
      count: 1,
      https: 0,
      httpLocalhost: 0,
      httpOther: 0,
      otherScheme: 1,
      invalid: 0,
    });
    expect(JSON.stringify(result)).not.toContain('x'.repeat(20));
  });
});
