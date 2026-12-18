import { describe, expect, it } from 'vitest';
import {
  LERNZENTRUM_SCOPE,
  MCP_RESOURCE_SCOPES,
  lernzentrumResource,
  mcpResource,
  mcpResources,
  scopesFuerRessource,
} from '../../src/security/oauth-provider.js';

describe('OAuth-Ressourcen und Scopes', () => {
  const issuer = 'https://aktenplan.example';

  it('veröffentlicht den Lernzentrum-Scope, aber getrennt von den bestehenden Ressourcen', () => {
    expect(MCP_RESOURCE_SCOPES).toContain(LERNZENTRUM_SCOPE);
    expect(scopesFuerRessource(issuer, mcpResource(issuer))).toEqual([
      'aktenplan.read',
      'aktenplan.verwalten',
    ]);
    expect(scopesFuerRessource(issuer, lernzentrumResource(issuer))).toEqual([LERNZENTRUM_SCOPE]);
    expect(scopesFuerRessource(issuer, `${issuer}/unknown`)).toEqual([]);
  });

  it('bildet Ressourcen unabhängig von einem abschließenden Schrägstrich', () => {
    expect(mcpResources(`${issuer}/`)).toEqual([`${issuer}/mcp`, `${issuer}/mcp/lernzentrum`]);
    expect(lernzentrumResource(`${issuer}/`)).toBe(`${issuer}/mcp/lernzentrum`);
  });
});
