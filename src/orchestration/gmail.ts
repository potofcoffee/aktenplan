import { createHash, randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import { decryptSecret, encryptSecret } from './crypto.js';
import { deleteCredential, loadMailState, loadCredential, storeCredential } from './store.js';
import type { SourceAdapter } from './adapters.js';
import type { Attachment, FilingAction, InformationObject, SourceReference } from './types.js';
import type { HttpFetch } from './paperless.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

interface StoredToken {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expiry_date: number;
}

function decode(value: string): string {
  return Buffer.from(value.replace(/-/gu, '+').replace(/_/gu, '/'), 'base64').toString('utf8');
}

function header(headers: readonly { name?: string; value?: string }[], name: string): string {
  return headers.find((entry) => entry.name?.toLowerCase() === name.toLowerCase())?.value ?? '';
}

interface GmailPart {
  readonly partId?: string;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly body?: {
    readonly data?: string;
    readonly attachmentId?: string;
    readonly size?: number;
  };
  readonly parts?: readonly GmailPart[];
}

interface GmailMessage {
  readonly id: string;
  readonly internalDate?: string;
  readonly labelIds?: readonly string[];
  readonly payload?: {
    readonly headers?: readonly { readonly name?: string; readonly value?: string }[];
    readonly parts?: readonly GmailPart[];
    readonly body?: { readonly data?: string };
  };
}

export interface GmailConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly sourceId: string;
  readonly labels: readonly string[];
  readonly statusLabels: readonly string[];
  readonly archivedOnly: boolean;
}

/** OAuth-Autorisierung für ein Postfach; Tokens werden verschlüsselt in SQLite gehalten. */
export class GmailOAuth {
  public constructor(
    private readonly database: Database.Database,
    private readonly secret: string,
    private readonly config: GmailConfig,
    private readonly fetchImpl: HttpFetch = (url, init) => fetch(url, init),
  ) {}

  public authorizationUrl(userId: string, email?: string): { url: string; state: string } {
    const state = `${this.config.sourceId}.${randomBytes(32).toString('base64url')}`;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    storeCredential(
      this.database,
      `gmail-state:${this.config.sourceId}:${state}`,
      encryptSecret(
        this.secret,
        JSON.stringify({ userId, email: email ?? null, verifier, expiresAt: Date.now() + 600_000 }),
      ),
    );
    const url = new URL(AUTH);
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', this.config.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', SCOPE);
    url.searchParams.set('state', state);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    if (email) url.searchParams.set('login_hint', email);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return { url: url.toString(), state };
  }

  public async complete(state: string, code: string): Promise<boolean> {
    if (!state.startsWith(`${this.config.sourceId}.`)) return false;
    const id = `gmail-state:${this.config.sourceId}:${state}`;
    const raw = loadCredential(this.database, id);
    if (!raw) return false;
    const stored = decryptSecret(this.secret, raw);
    this.database.prepare('DELETE FROM orchestration_credentials WHERE id=?').run(id);
    if (!stored) return false;
    let meta: { userId?: string; email?: string | null; verifier?: string; expiresAt?: number };
    try {
      meta = JSON.parse(stored) as typeof meta;
    } catch {
      return false;
    }
    if (!meta.userId || !meta.verifier || (meta.expiresAt ?? 0) < Date.now()) return false;
    const response = await this.fetchImpl(TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        redirect_uri: this.config.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: meta.verifier,
      }).toString(),
    });
    if (!response.ok) return false;
    const tokens = (await response.json()) as Partial<StoredToken>;
    if (!tokens.access_token || !tokens.refresh_token) return false;
    storeCredential(
      this.database,
      `gmail:${this.config.sourceId}`,
      encryptSecret(
        this.secret,
        JSON.stringify({
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          expiry_date: Date.now() + (tokens.expiry_date ?? 3600_000),
          email: meta.email ?? null,
        }),
      ),
    );
    return true;
  }

  public accountEmail(): string | null {
    const raw = loadCredential(this.database, `gmail:${this.config.sourceId}`);
    if (!raw) return null;
    const decrypted = decryptSecret(this.secret, raw);
    if (!decrypted) return null;
    try {
      const value = JSON.parse(decrypted) as { email?: unknown };
      return typeof value.email === 'string' ? value.email : null;
    } catch {
      return null;
    }
  }

  public revoke(): void {
    deleteCredential(this.database, `gmail:${this.config.sourceId}`);
  }
}

export class GmailQuelle implements SourceAdapter {
  public constructor(
    private readonly database: Database.Database,
    private readonly secret: string,
    private readonly config: GmailConfig,
    private readonly fetchImpl: HttpFetch = (url, init) => fetch(url, init),
  ) {}

  public async accessToken(): Promise<string> {
    const raw = loadCredential(this.database, `gmail:${this.config.sourceId}`);
    if (!raw) throw new Error('Für dieses Postfach ist keine Gmail-Freigabe vorhanden.');
    const stored = decryptSecret(this.secret, raw);
    if (!stored) throw new Error('Die Gmail-Freigabe konnte nicht entschlüsselt werden.');
    let token: StoredToken;
    try {
      token = JSON.parse(stored) as StoredToken;
    } catch {
      throw new Error('Die Gmail-Freigabe ist ungültig.');
    }
    if (token.expiry_date > Date.now() + 60_000) return token.access_token;
    const response = await this.fetchImpl(TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        refresh_token: token.refresh_token,
        grant_type: 'refresh_token',
      }).toString(),
    });
    if (!response.ok) throw new Error('Die Gmail-Freigabe konnte nicht erneuert werden.');
    const refreshed = (await response.json()) as Partial<StoredToken>;
    const next: StoredToken = {
      access_token: refreshed.access_token ?? token.access_token,
      refresh_token: token.refresh_token,
      expiry_date: Date.now() + (refreshed.expiry_date ?? 3600_000),
    };
    storeCredential(
      this.database,
      `gmail:${this.config.sourceId}`,
      encryptSecret(this.secret, JSON.stringify(next)),
    );
    return next.access_token;
  }

  private async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.accessToken();
    const response = await this.fetchImpl(`${API}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
    if (!response.ok) throw new Error(`Gmail-Antwort ${response.status}.`);
    return (await response.json()) as T;
  }

  /** Die beim Verbinden angegebene Gmail-Adresse, datensparsam aus dem Token gespeichert. */
  public accountEmail(): string | null {
    const raw = loadCredential(this.database, `gmail:${this.config.sourceId}`);
    if (!raw) return null;
    const decrypted = decryptSecret(this.secret, raw);
    if (!decrypted) return null;
    try {
      const value = JSON.parse(decrypted) as { email?: unknown };
      return typeof value.email === 'string' ? value.email : null;
    } catch {
      return null;
    }
  }

  /** Liste aller Gmail-Labels für die Auswahl im Verbindungsablauf. */
  public async listLabels(): Promise<readonly { readonly id: string; readonly name: string }[]> {
    const data = await this.api<{ labels?: Array<{ id?: unknown; name?: unknown }> }>('/labels');
    return (data.labels ?? [])
      .filter(
        (label): label is { id: string; name: string } =>
          typeof label.id === 'string' && typeof label.name === 'string' && label.id.length > 0,
      )
      .map((label) => ({ id: label.id, name: label.name }));
  }

  private parts(part: GmailPart | undefined, result: GmailPart[]): GmailPart[] {
    if (!part) return result;
    if (part.filename || part.body?.attachmentId || part.body?.data) result.push(part);
    for (const child of part.parts ?? []) this.parts(child, result);
    return result;
  }

  public async fetch(reference: SourceReference): Promise<InformationObject | null> {
    if (reference.kind !== 'gmail' || reference.sourceId !== this.config.sourceId) return null;
    try {
      const message = await this.api<GmailMessage>(
        `/messages/${encodeURIComponent(reference.objectId)}?format=full`,
      );
      const payload = message.payload;
      const subject = header(payload?.headers ?? [], 'Subject');
      const from = header(payload?.headers ?? [], 'From');
      const date = header(payload?.headers ?? [], 'Date');
      const textParts = this.parts(payload, []).filter((part) =>
        ['text/plain', 'text/html'].includes(part.mimeType ?? ''),
      );
      const content = textParts
        .map((part) => decode(part.body?.data ?? ''))
        .join('\n')
        .slice(0, 700_000);
      const attachment = this.parts(payload, []).find(
        (part) => (part.mimeType ?? '').startsWith('application/') && part.body?.attachmentId,
      );
      const attachmentId = attachment?.body?.attachmentId;
      const metadata: Record<string, string> = { Von: from, Datum: date };
      if (attachmentId) {
        const bytes = await this.attachmentBytes(reference, attachmentId);
        metadata['attachmentId'] = attachmentId;
        metadata['hash'] = createHash('sha256')
          .update(bytes?.bytes ?? new Uint8Array())
          .digest('hex');
      }
      metadata['link'] = `https://mail.google.com/mail/u/0/#all/${message.id}`;
      const state = loadMailState(this.database, this.config.sourceId, message.id);
      let hasStatusLabel = false;
      if (this.config.statusLabels.length > 0 && message.labelIds?.length) {
        const labels = await this.api<{ labels?: readonly { id: string; name: string }[] }>(
          '/labels',
        );
        const statusIds = new Set(
          labels.labels
            ?.filter((label) => this.config.statusLabels.includes(label.name))
            .map((label) => label.id) ?? [],
        );
        hasStatusLabel = message.labelIds.some((label) => statusIds.has(label));
      }
      return {
        reference,
        profile: 'email',
        title: subject.slice(0, 500) || `(Ohne Betreff: ${message.id})`,
        content,
        metadata,
        receivedAt: date
          ? new Date(date).toISOString()
          : new Date(Number(message.internalDate ?? 0)).toISOString(),
        alreadyClassified: state?.zustand === 'klassifiziert' || hasStatusLabel,
        restricted: false,
      };
    } catch {
      return null;
    }
  }

  public async fetchAttachment(
    reference: SourceReference,
    attachmentId: string,
  ): Promise<Attachment | null> {
    return this.attachmentBytes(reference, attachmentId);
  }

  private async attachmentBytes(
    reference: SourceReference,
    attachmentId: string,
  ): Promise<Attachment | null> {
    try {
      const part = await this.api<{ data?: string; size?: number }>(
        `/messages/${encodeURIComponent(reference.objectId)}/attachments/${encodeURIComponent(attachmentId)}`,
      );
      return {
        name: 'anhang',
        bytes: Buffer.from((part.data ?? '').replace(/-/gu, '+').replace(/_/gu, '/'), 'base64'),
        mimeType: 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  public async listPending(limit: number): Promise<readonly SourceReference[]> {
    const exclusions = '-in:spam -in:trash -in:drafts';
    const query = this.config.archivedOnly
      ? `${exclusions} -in:inbox`
      : `${exclusions} (${this.config.labels.map((label) => `label:${label}`).join(' OR ')})`;
    if (!this.config.archivedOnly && this.config.labels.length === 0) return [];
    try {
      const result = await this.api<{ messages?: readonly { readonly id: string }[] }>(
        `/messages?q=${encodeURIComponent(query)}&maxResults=${Math.min(100, Math.max(1, limit + 10))}`,
      );
      return (result.messages ?? [])
        .map((message) => ({
          kind: 'gmail' as const,
          sourceId: this.config.sourceId,
          objectId: message.id,
        }))
        .filter(
          (reference) =>
            loadMailState(this.database, reference.sourceId, reference.objectId) === null,
        )
        .slice(0, Math.max(1, limit));
    } catch {
      return [];
    }
  }
}

/** Gmail-Ziel: hierarchische Labels anlegen und zuordnen, niemals löschen oder aus INBOX entfernen. */
export class GmailZiel {
  public readonly kind = 'gmail' as const;

  public constructor(
    private readonly tokenProvider: () => Promise<string>,
    private readonly fetchImpl: HttpFetch = (url, init) => fetch(url, init),
  ) {}

  private async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.tokenProvider();
    const response = await this.fetchImpl(`${API}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
    if (!response.ok) throw new Error(`Gmail-Antwort ${response.status}.`);
    return (await response.json()) as T;
  }

  public async apply(action: FilingAction, object: InformationObject): Promise<string> {
    if (action.type !== 'gmail.label') throw new Error('Dieses Ziel unterstützt nur Labels.');
    void object;
    const existing = await this.api<{ labels?: readonly { id: string; name: string }[] }>(
      '/labels',
    );
    const ids: string[] = [];
    for (const name of action.labelNames) {
      const found = existing.labels?.find((label) => label.name === name);
      if (found) {
        ids.push(found.id);
        continue;
      }
      const created = await this.api<{ id: string }>('/labels', {
        method: 'POST',
        body: JSON.stringify({
          name,
          labelListVisibility: 'labelShow',
          messageListVisibility: 'show',
        }),
      });
      ids.push(created.id);
    }
    await this.api(`/messages/${encodeURIComponent(action.messageId)}/modify`, {
      method: 'POST',
      body: JSON.stringify({ addLabelIds: ids }),
    });
    return `Labels ${ids.length}`;
  }
}
