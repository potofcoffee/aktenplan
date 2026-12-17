import { createHash } from 'node:crypto';
import type { AttachmentProvider, FilingAction, InformationObject } from './types.js';

export type HttpFetch = (url: string, init?: RequestInit) => Promise<Response>;

interface Identified {
  readonly id: number;
}

/**
 * Paperless-Zieladapter über die offizielle REST-API. Es gibt keine direkten
 * Schreibzugriffe auf originals oder archive; Paperless verwaltet beides selbst.
 */
export class PaperlessZiel {
  public readonly kind = 'paperless' as const;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly statusLabels: readonly string[];
  private readonly fetchImpl: HttpFetch;
  private readonly hasHash: (hash: string) => boolean;
  private readonly markHash: (hash: string) => void;

  public constructor(
    baseUrl: string,
    token: string,
    statusLabels: readonly string[],
    fetchImpl: HttpFetch = (url, init) => fetch(url, init),
    hasHash: (hash: string) => boolean = () => false,
    markHash: (hash: string) => void = () => undefined,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token;
    this.statusLabels = statusLabels;
    this.fetchImpl = fetchImpl;
    this.hasHash = hasHash;
    this.markHash = markHash;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(init.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
        ...(init.headers ?? {}),
      },
    });
    if (!response.ok) throw new Error(`Paperless-Antwort ${response.status} für ${path}.`);
    return (await response.json()) as T;
  }

  private async findOrCreate(
    path: string,
    name: string,
    body: Record<string, unknown>,
  ): Promise<number> {
    const list = await this.request<readonly (Identified & { readonly name: string })[]>(
      `${path}/?name=${encodeURIComponent(name)}`,
    );
    const existing = list.find((entry) => entry.name === name);
    if (existing) return existing.id;
    const created = await this.request<Identified>(`${path}/`, {
      method: 'POST',
      body: JSON.stringify({ name, ...body }),
    });
    return created.id;
  }

  private async storagePath(path: readonly string[]): Promise<number> {
    const name = `AZ ${path.join('/')}`;
    return this.findOrCreate('/api/storage_paths', name, { path: path.join('/') });
  }

  private async customField(name: string): Promise<number> {
    return this.findOrCreate('/api/custom_fields', name, { data_type: 'string' });
  }

  public async apply(
    action: FilingAction,
    object: InformationObject,
    attachments?: AttachmentProvider,
  ): Promise<string> {
    if (action.type === 'paperless.assign') {
      const id = Number(object.metadata['paperlessId'] ?? object.reference.objectId);
      if (!Number.isSafeInteger(id)) throw new Error('Ungültige Paperless-Dokumentkennung.');
      const document = await this.request<{
        readonly id: number;
        readonly tags: readonly number[];
        readonly custom_fields: Readonly<Record<string, unknown>>;
      }>(`/api/documents/${id}/`);
      if (this.statusLabels.length > 0) {
        const tags = await this.request<readonly { readonly id: number; readonly name: string }[]>(
          '/api/tags/?page_size=1000',
        );
        const statusIds = new Set(
          tags.filter((tag) => this.statusLabels.includes(tag.name)).map((tag) => tag.id),
        );
        if (document.tags.some((tag) => statusIds.has(tag)))
          return `Übersprungen: Statuslabel vorhanden (Dokument ${id}).`;
      }
      const [pathId, codeField, dateField] = await Promise.all([
        this.storagePath(action.path),
        this.customField('aktenzeichen'),
        this.customField('dokumentdatum'),
      ]);
      const customFields: Record<string, string> = Object.fromEntries(
        Object.entries(document.custom_fields ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      );
      customFields[String(codeField)] = action.code;
      if (action.documentDate) customFields[String(dateField)] = action.documentDate;
      await this.request(`/api/documents/${id}/`, {
        method: 'PATCH',
        body: JSON.stringify({ custom_fields: customFields, storage_path: pathId }),
      });
      const verified = await this.request<{
        readonly custom_fields: Readonly<Record<string, unknown>>;
      }>(`/api/documents/${id}/`);
      if (verified.custom_fields?.[String(codeField)] !== action.code)
        throw new Error('Die Paperless-Zuordnung konnte nicht verifiziert werden.');
      return `Dokument ${id}`;
    }
    if (action.type === 'paperless.import') {
      if (this.hasHash(action.hash)) return 'Übersprungen: identischer Import vorhanden.';
      if (!attachments) throw new Error('Für den Anhangsimport ist keine Quelle verfügbar.');
      const attachment = await attachments.fetch(object.reference, action.attachmentId);
      if (!attachment) throw new Error('Der Anhang konnte nicht geladen werden.');
      const form = new FormData();
      form.set(
        'document',
        new Blob([new Uint8Array(attachment.bytes).buffer], {
          type: attachment.mimeType,
        }),
        attachment.name,
      );
      form.set('title', `${action.code} - ${object.title}`.slice(0, 128));
      const response = await this.fetchImpl(`${this.baseUrl}/api/documents/post_document/`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}` },
        body: form,
      });
      if (!response.ok) throw new Error(`Paperless-Import ${response.status} fehlgeschlagen.`);
      const imported: unknown = await response.json();
      const id =
        typeof imported === 'number'
          ? imported
          : typeof imported === 'object' && imported !== null && 'document' in imported
            ? Number(imported.document)
            : Number.NaN;
      if (!Number.isSafeInteger(id)) throw new Error('Die importierte Dokumentkennung fehlt.');
      await this.assignImported(id, action.code, action.path);
      this.markHash(action.hash || createHash('sha256').update(attachment.bytes).digest('hex'));
      return `Dokument ${id}`;
    }
    throw new Error('Dieses Ziel unterstützt die Aktion nicht.');
  }

  private async assignImported(id: number, code: string, path: readonly string[]): Promise<void> {
    const [pathId, codeField] = await Promise.all([
      this.storagePath(path),
      this.customField('aktenzeichen'),
    ]);
    await this.request(`/api/documents/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify({
        custom_fields: { [String(codeField)]: code },
        storage_path: pathId,
      }),
    });
    const verified = await this.request<{
      readonly custom_fields: Readonly<Record<string, unknown>>;
    }>(`/api/documents/${id}/`);
    if (verified.custom_fields?.[String(codeField)] !== code)
      throw new Error('Die Paperless-Zuordnung konnte nicht verifiziert werden.');
  }
}
