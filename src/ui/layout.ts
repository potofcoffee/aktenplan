import type { AppConfig } from '../config/env.js';
import type { UserSession } from '../security/auth.js';

export type NavKey =
  | 'suche'
  | 'aktenplan'
  | 'detail'
  | 'stichwoerter'
  | 'exporte'
  | 'playground'
  | 'lernzentrum'
  | 'auftraege'
  | 'autoarchivierung'
  | 'postfaecher'
  | 'aktenansicht'
  | 'asn'
  | 'konto'
  | 'druck';

type LayoutConfig = Pick<
  AppConfig,
  | 'CLASSIFIER_ENABLED'
  | 'CLASSIFIER_LEARNING_ENABLED'
  | 'CLASSIFIER_LEARNING_EDITORS'
  | 'ABLAGE_ENABLED'
  | 'ABLAGE_INDEX_ENABLED'
  | 'AUTOARCHIVE_ENABLED'
>;

export interface LayoutOptions {
  readonly title: string;
  readonly content: string;
  readonly user: UserSession;
  readonly config: LayoutConfig;
  readonly active?: NavKey;
  readonly actions?: string;
  readonly headScripts?: string;
}

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character] ?? character,
  );

const ICONS = {
  suche: '<circle cx="10.5" cy="10.5" r="6.5"></circle><path d="m19 19-4.2-4.2"></path>',
  aktenplan:
    '<path d="M4 5.5h16v13H4z"></path><path d="M8 5.5v13"></path><path d="M12 9h5M12 13h5"></path>',
  stichwoerter: '<path d="M4 6h9l7 6-7 6H4z"></path><circle cx="8" cy="12" r="1.3"></circle>',
  exporte:
    '<path d="M12 3v12"></path><path d="m7.5 10.5 4.5 4.5 4.5-4.5"></path><path d="M4 20h16"></path>',
  playground: '<path d="M9 3h6M10 3v6L5 19h14l-5-10V3"></path><path d="M7.5 15h9"></path>',
  lernzentrum:
    '<path d="m3 9 9-5 9 5-9 5-9-5Z"></path><path d="M7 11.5V16c0 1.5 2.3 3 5 3s5-1.5 5-3v-4.5"></path>',
  auftraege: '<path d="M4 6h16M4 12h16M4 18h10"></path><path d="m16 16 2 2 3-3"></path>',
  autoarchivierung:
    '<path d="M4 7h11v10H4z"></path><path d="M15 10h3l2 3v4h-5z"></path><circle cx="7.5" cy="18" r="1.8"></circle><circle cx="17" cy="18" r="1.8"></circle>',
  postfaecher:
    '<rect x="3" y="6" width="18" height="12" rx="2"></rect><path d="m3 8 9 6 9-6"></path>',
  aktenansicht: '<path d="M5 4h14v16H5z"></path><path d="M8 8h8M8 12h8M8 16h5"></path>',
  asn: '<rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect><path d="M14 14h7v7h-7z"></path>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"></path>',
  schliessen: '<path d="m6 6 12 12M18 6 6 18"></path>',
  benutzer:
    '<circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c0-3.2 3.1-5.5 7-5.5s7 2.3 7 5.5"></path>',
  keil: '<path d="m7 10 5 5 5-5"></path>',
} as const;

type IconName = keyof typeof ICONS;

function icon(name: IconName, className: string): string {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
}

const CONTEXT: Record<NavKey, string> = {
  suche: 'Suche',
  aktenplan: 'Aktenplan',
  detail: 'Aktenzeichen',
  stichwoerter: 'Stichwortverzeichnis',
  exporte: 'KI-Exporte',
  playground: 'Klassifikations-Playground',
  lernzentrum: 'Lernzentrum',
  auftraege: 'Ablage-Aufträge',
  autoarchivierung: 'Autoarchivierung',
  postfaecher: 'E-Mail-Postfächer',
  aktenansicht: 'Aktenansicht',
  asn: 'ASN-Etiketten',
  konto: 'Konto',
  druck: 'Druckansicht',
};

type LinkKey =
  | 'suche'
  | 'aktenplan'
  | 'stichwoerter'
  | 'exporte'
  | 'playground'
  | 'lernzentrum'
  | 'auftraege'
  | 'autoarchivierung'
  | 'postfaecher'
  | 'aktenansicht'
  | 'asn';

interface NavItem {
  readonly key: LinkKey;
  readonly label: string;
  readonly href: string;
}

const PLAN_LINKS: readonly NavItem[] = [
  { key: 'suche', label: 'Aktenplansuche', href: '/' },
  { key: 'aktenplan', label: 'Gesamter Aktenplan', href: '/aktenplan' },
  { key: 'stichwoerter', label: 'Stichwortverzeichnis', href: '/stichwoerter' },
];

const TOOL_LINKS: readonly NavItem[] = [
  { key: 'exporte', label: 'KI-Exporte', href: '/exporte' },
  { key: 'playground', label: 'Klassifikations-Playground', href: '/klassifikations-playground' },
  { key: 'lernzentrum', label: 'Lernzentrum', href: '/lernzentrum' },
  { key: 'auftraege', label: 'Ablage-Aufträge', href: '/auftraege' },
  { key: 'autoarchivierung', label: 'Autoarchivierung', href: '/autoarchivierung' },
  { key: 'postfaecher', label: 'E-Mail-Postfächer', href: '/postfaecher' },
  { key: 'aktenansicht', label: 'Aktenansicht', href: '/aktenansicht' },
  { key: 'asn', label: 'ASN-Etiketten', href: '/asn' },
];

export function canUseLearningCenter(config: LayoutConfig, user: UserSession): boolean {
  if (!config.CLASSIFIER_LEARNING_ENABLED) return false;
  const editors = config.CLASSIFIER_LEARNING_EDITORS.split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return user.isAdmin || editors.includes(user.id);
}

function navLink(item: NavItem, active: NavKey): string {
  const current = item.key === active ? ' aria-current="page"' : '';
  return `<a class="app-nav-link" href="${item.href}"${current}>${icon(item.key, 'app-nav-icon')}<span>${item.label}</span></a>`;
}

function userMenu(user: UserSession): string {
  const initials = user.displayName
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase('de-DE') ?? '')
    .join('');
  return `<details class="app-user-menu"><summary class="app-user-button"><span class="app-avatar" aria-hidden="true">${escapeHtml(initials)}</span><span class="app-user-name">${escapeHtml(user.displayName)}</span>${icon('keil', 'app-user-caret')}</summary><ul class="app-user-dropdown"><li class="app-user-info">Angemeldet als <strong>${escapeHtml(user.displayName)}</strong><span class="d-block">${user.isAdmin ? 'Administration' : 'Mitglied'}</span></li><li><a href="/konto">${icon('benutzer', 'app-menu-icon')} Konto verwalten</a></li><li><button type="button" data-logout>Abmelden</button></li></ul></details>`;
}

function sidebar(options: LayoutOptions, active: NavKey): string {
  const tools = TOOL_LINKS.filter(
    (item) =>
      (item.key !== 'playground' || options.config.CLASSIFIER_ENABLED) &&
      (item.key !== 'lernzentrum' || canUseLearningCenter(options.config, options.user)) &&
      (item.key !== 'auftraege' || options.config.ABLAGE_ENABLED) &&
      (item.key !== 'autoarchivierung' ||
        (options.config.AUTOARCHIVE_ENABLED && options.user.isAdmin)) &&
      (item.key !== 'postfaecher' || options.config.ABLAGE_ENABLED) &&
      (item.key !== 'aktenansicht' ||
        (options.config.ABLAGE_ENABLED && options.config.ABLAGE_INDEX_ENABLED)),
  );
  return `<aside class="app-sidebar" id="app-sidebar" data-sidebar><div class="app-sidebar-header"><a class="app-brand" href="/"><span class="app-brand-mark" aria-hidden="true">A</span><span>Aktenplan</span></a><button class="btn btn-sm app-sidebar-close" type="button" data-sidebar-close aria-label="Navigation schließen">${icon('schliessen', 'app-icon')}</button></div><nav class="app-nav" aria-label="Hauptnavigation"><p class="app-nav-label">Aktenplan</p>${PLAN_LINKS.map((item) => navLink(item, active)).join('')}${tools.length ? '<p class="app-nav-label">Werkzeuge</p>' + tools.map((item) => navLink(item, active)).join('') : ''}</nav><p class="app-sidebar-footer">Geschützter Aktenplan<br>Nur für berechtigte Personen</p></aside>`;
}

/** Gemeinsame Seitenhülle für alle angemeldeten Fachansichten. */
export function renderLayout(options: LayoutOptions): string {
  const active = options.active ?? 'suche';
  const sidebarActive = active === 'detail' || active === 'druck' ? 'aktenplan' : active;
  const headScripts = options.headScripts ?? '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(options.title)} – Aktenplan</title><link rel="stylesheet" href="/bootstrap.min.css"><link rel="stylesheet" href="/app.css"><script type="module" src="/passkey.js"></script>${headScripts}</head><body><div class="app-shell">${sidebar(options, sidebarActive)}<div class="app-backdrop" data-sidebar-backdrop aria-hidden="true"></div><div class="app-main"><header class="app-topbar"><button class="btn app-sidebar-toggle" type="button" data-sidebar-toggle aria-controls="app-sidebar" aria-expanded="false" aria-label="Navigation öffnen">${icon('menu', 'app-icon')}</button><div class="app-topbar-heading"><span class="app-topbar-context">Aktenplan</span><span class="app-topbar-title">${CONTEXT[active]}</span></div><div class="app-actions">${options.actions ?? ''}</div><p class="visually-hidden" role="status" aria-live="polite" data-auth-status></p>${userMenu(options.user)}</header><main class="app-content" id="app-inhalt">${options.content}</main><footer class="app-footer"><p class="mb-0">Geschützter Aktenplan · Vertraulich</p></footer></div></div></body></html>`;
}

/** Reduzierte Hülle für Anmeldung, Einladung und Freigabe (ohne Benutzermenü). */
export function renderAuthLayout(title: string, content: string, headScripts = ''): string {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)} – Aktenplan</title><link rel="stylesheet" href="/bootstrap.min.css"><link rel="stylesheet" href="/app.css"><script type="module" src="/passkey.js"></script>${headScripts}</head><body class="app-auth-body"><main class="app-auth-content"><a class="app-auth-brand" href="/"><span class="app-brand-mark" aria-hidden="true">A</span><span>Aktenplan</span></a>${content}<p class="app-auth-footer">Geschützter Aktenplan · Vertraulich</p></main></body></html>`;
}
