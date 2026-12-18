import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/env.js';
import type { UserSession } from '../src/security/auth.js';
import { canUseLearningCenter, renderAuthLayout, renderLayout } from '../src/ui/layout.js';

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    CLASSIFIER_ENABLED: false,
    CLASSIFIER_LEARNING_ENABLED: false,
    CLASSIFIER_LEARNING_EDITORS: '',
    ...overrides,
  } as AppConfig;
}

const user: UserSession = { id: 'u1', displayName: 'Test Person', isAdmin: false };

function page(options: Partial<Parameters<typeof renderLayout>[0]> = {}): string {
  return renderLayout({
    title: 'Aktenplansuche',
    content: '<h1>Aktenplansuche</h1>',
    user,
    config: config(),
    ...options,
  });
}

describe('gemeinsame Oberfläche', () => {
  it('zeigt die Sidebar mit den festen Bereichen und dem aktiven Eintrag', () => {
    const html = page({ active: 'stichwoerter' });
    expect(html).toContain('<aside class="app-sidebar"');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/aktenplan"');
    expect(html).toContain('href="/stichwoerter"');
    expect(html).toContain('href="/exporte"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('<link rel="stylesheet" href="/app.css">');
  });

  it('blendet optionale Bereiche nur bei entsprechender Freigabe ein', () => {
    expect(page({ config: config({ CLASSIFIER_ENABLED: true }) })).toContain(
      'href="/klassifikations-playground"',
    );
    expect(page()).not.toContain('href="/klassifikations-playground"');
    expect(
      page({
        config: config({
          CLASSIFIER_LEARNING_ENABLED: true,
          CLASSIFIER_LEARNING_EDITORS: 'u1',
        }),
      }),
    ).toContain('href="/lernzentrum"');
    expect(page({ config: config({ CLASSIFIER_LEARNING_ENABLED: true }) })).not.toContain(
      'href="/lernzentrum"',
    );
    expect(
      canUseLearningCenter(config({ CLASSIFIER_LEARNING_ENABLED: true }), {
        ...user,
        isAdmin: true,
      }),
    ).toBe(true);
  });

  it('zeigt die Postfach-Verwaltung nur bei aktivierter Ablage', () => {
    expect(page({ config: config({ ABLAGE_ENABLED: true }) })).toContain('href="/postfaecher"');
    expect(page()).not.toContain('href="/postfaecher"');
    expect(page({ active: 'postfaecher', config: config({ ABLAGE_ENABLED: true }) })).toContain(
      'aria-current="page"',
    );
  });

  it('verlinkt die ASN-Etiketten als Werkzeug', () => {
    const html = page({ active: 'asn' });
    expect(html).toContain('href="/asn"');
    expect(html).toContain('ASN-Etiketten');
  });

  it('stellt Topbar-Aktionen und das Benutzermenü bereit', () => {
    const html = page({ actions: '<button type="button" data-print>Drucken</button>' });
    expect(html).toContain(
      '<div class="app-actions"><button type="button" data-print>Drucken</button></div>',
    );
    expect(html).toContain('class="app-user-menu"');
    expect(html).toContain('<summary class="app-user-button">');
    expect(html).toContain('data-logout');
    expect(html).toContain('Test Person');
    expect(html).toContain('Konto verwalten');
  });

  it('enthält keinen Umschalter für Darstellung oder gespeichertes Theme', () => {
    const html = page();
    expect(html).not.toContain('data-dark-mode');
    expect(html).not.toContain('Darstellung umschalten');
    expect(html).not.toContain('aktenplan-theme');
  });

  it('maskiert den Anzeigenamen im Benutzermenü', () => {
    const html = page({ user: { ...user, displayName: '<script>alert(1)</script>' } });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('verwendet für Anmeldung und Freigabe eine Hülle ohne Navigation', () => {
    const html = renderAuthLayout('Anmelden', '<h1>Anmeldung</h1>');
    expect(html).toContain('<h1>Anmeldung</h1>');
    expect(html).not.toContain('app-sidebar');
    expect(html).not.toContain('app-user-menu');
    expect(html).not.toContain('data-logout');
  });
});
