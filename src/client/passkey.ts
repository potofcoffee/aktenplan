import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

interface RegistrationCeremony {
  readonly challengeId: string;
  readonly options: PublicKeyCredentialCreationOptionsJSON;
}
interface AuthenticationCeremony {
  readonly challengeId: string;
  readonly options: PublicKeyCredentialRequestOptionsJSON;
}

const statusElements = document.querySelectorAll<HTMLElement>('[data-auth-status]');
const loginReturnTo = new URLSearchParams(window.location.search).get('returnTo');
const safeLoginDestination =
  loginReturnTo?.startsWith('/passkey-interaction/') && !loginReturnTo.startsWith('//')
    ? loginReturnTo
    : '/';
function status(message: string): void {
  statusElements.forEach((element) => {
    element.textContent = message;
  });
}
async function postJson(url: string, value: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(value),
  });
  const result = (await response.json()) as Record<string, unknown>;
  if (!response.ok)
    throw new Error(
      typeof result['fehler'] === 'string' ? result['fehler'] : 'Anfrage fehlgeschlagen',
    );
  return result;
}

const registration = document.querySelector<HTMLFormElement>('[data-passkey-registration]');
registration?.addEventListener('submit', (event: SubmitEvent): void => {
  event.preventDefault();
  void (async (): Promise<void> => {
    const form = new FormData(registration);
    const tokenValue = form.get('token');
    const displayNameValue = form.get('displayName');
    const token = typeof tokenValue === 'string' ? tokenValue : '';
    const displayName = typeof displayNameValue === 'string' ? displayNameValue : '';
    try {
      status('Passkey wird vorbereitet …');
      const begin = await postJson('/api/auth/register/options', { token, displayName });
      const ceremony = begin as unknown as RegistrationCeremony;
      const response = await startRegistration({ optionsJSON: ceremony.options });
      await postJson('/api/auth/register/verify', {
        token,
        displayName,
        challengeId: ceremony.challengeId,
        response,
      });
      window.location.assign('/');
    } catch (error) {
      status(error instanceof Error ? error.message : 'Passkey konnte nicht eingerichtet werden.');
    }
  })();
});

document
  .querySelector<HTMLButtonElement>('[data-passkey-login]')
  ?.addEventListener('click', (): void => {
    void (async (): Promise<void> => {
      try {
        status('Passkey-Anmeldung wird vorbereitet …');
        const begin = await postJson('/api/auth/login/options', {});
        const ceremony = begin as unknown as AuthenticationCeremony;
        const response = await startAuthentication({ optionsJSON: ceremony.options });
        await postJson('/api/auth/login/verify', { challengeId: ceremony.challengeId, response });
        window.location.assign(safeLoginDestination);
      } catch (error) {
        status(error instanceof Error ? error.message : 'Anmeldung fehlgeschlagen.');
      }
    })();
  });

document
  .querySelector<HTMLButtonElement>('[data-copy-code]')
  ?.addEventListener('click', (event): void => {
    void (async (): Promise<void> => {
      const button = event.currentTarget;
      if (!(button instanceof HTMLButtonElement)) return;
      try {
        await navigator.clipboard.writeText(button.dataset['copyCode'] ?? '');
        status('Aktenzeichen kopiert.');
      } catch {
        status('Kopieren nicht möglich. Aktenzeichen bitte markieren und kopieren.');
      }
    })();
  });

document.querySelectorAll<HTMLButtonElement>('[data-copy-url]').forEach((button) => {
  button.addEventListener('click', (): void => {
    void (async (): Promise<void> => {
      try {
        await navigator.clipboard.writeText(button.dataset['copyUrl'] ?? '');
        status('Signierte URL kopiert.');
      } catch {
        const input = button.closest('.card')?.querySelector<HTMLInputElement>('input[type="url"]');
        input?.select();
        status('Kopieren nicht möglich. Die URL ist markiert und kann manuell kopiert werden.');
      }
    })();
  });
});

// Progressive Verbesserung: Ohne JavaScript bleibt die Sidebar im Seitenfluss sichtbar.
document.documentElement.classList.add('js');

const sidebar = document.querySelector<HTMLElement>('[data-sidebar]');
const sidebarToggle = document.querySelector<HTMLButtonElement>('[data-sidebar-toggle]');
const sidebarClose = document.querySelector<HTMLButtonElement>('[data-sidebar-close]');
const sidebarBackdrop = document.querySelector<HTMLElement>('[data-sidebar-backdrop]');
const userMenu = document.querySelector<HTMLDetailsElement>('.app-user-menu');

function openSidebar(): void {
  document.body.classList.add('sidebar-open');
  sidebarToggle?.setAttribute('aria-expanded', 'true');
  sidebarToggle?.setAttribute('aria-label', 'Navigation schließen');
  sidebarClose?.focus();
}

function closeSidebar(): void {
  if (!document.body.classList.contains('sidebar-open')) return;
  const focusInSidebar = sidebar?.contains(document.activeElement) ?? false;
  document.body.classList.remove('sidebar-open');
  sidebarToggle?.setAttribute('aria-expanded', 'false');
  sidebarToggle?.setAttribute('aria-label', 'Navigation öffnen');
  if (focusInSidebar) sidebarToggle?.focus();
}

sidebarToggle?.addEventListener('click', (): void => {
  if (document.body.classList.contains('sidebar-open')) closeSidebar();
  else openSidebar();
});
sidebarClose?.addEventListener('click', closeSidebar);
sidebarBackdrop?.addEventListener('click', closeSidebar);
sidebar?.querySelectorAll<HTMLAnchorElement>('a').forEach((link) => {
  link.addEventListener('click', closeSidebar);
});

document.addEventListener('click', (event): void => {
  if (!userMenu?.open) return;
  if (event.target instanceof Node && !userMenu.contains(event.target)) userMenu.open = false;
});

document.addEventListener('keydown', (event): void => {
  if (event.key !== 'Escape') return;
  if (userMenu?.open) {
    userMenu.open = false;
    userMenu.querySelector<HTMLElement>('.app-user-button')?.focus();
  }
  closeSidebar();
});

document.querySelector<HTMLButtonElement>('[data-logout]')?.addEventListener('click', (): void => {
  void (async (): Promise<void> => {
    try {
      await postJson('/api/auth/logout', {});
      window.location.assign('/login');
    } catch {
      status('Abmeldung fehlgeschlagen.');
    }
  })();
});

document
  .querySelector<HTMLButtonElement>('[data-print]')
  ?.addEventListener('click', () => window.print());

document
  .querySelector<HTMLButtonElement>('[data-add-passkey]')
  ?.addEventListener('click', (): void => {
    void (async (): Promise<void> => {
      try {
        status('Passkey wird vorbereitet …');
        const begin = await postJson('/api/auth/credentials/options', {});
        const ceremony = begin as unknown as RegistrationCeremony;
        const response = await startRegistration({ optionsJSON: ceremony.options });
        await postJson('/api/auth/credentials/verify', {
          challengeId: ceremony.challengeId,
          response,
        });
        window.location.reload();
      } catch (error) {
        status(error instanceof Error ? error.message : 'Passkey konnte nicht hinzugefügt werden.');
      }
    })();
  });

document.querySelectorAll<HTMLButtonElement>('[data-revoke-credential]').forEach((button) => {
  button.addEventListener('click', (): void => {
    void (async (): Promise<void> => {
      const credentialId = button.dataset['revokeCredential'];
      if (!credentialId) return;
      try {
        await postJson('/api/auth/credentials/revoke', { credentialId });
        window.location.reload();
      } catch (error) {
        status(error instanceof Error ? error.message : 'Passkey konnte nicht widerrufen werden.');
      }
    })();
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-revoke-authorization]').forEach((button) => {
  button.addEventListener('click', (): void => {
    void (async (): Promise<void> => {
      const grantId = button.dataset['revokeAuthorization'];
      if (!grantId) return;
      try {
        await postJson('/api/auth/authorizations/revoke', { grantId });
        window.location.reload();
      } catch (error) {
        status(error instanceof Error ? error.message : 'Freigabe konnte nicht widerrufen werden.');
      }
    })();
  });
});
