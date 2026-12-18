import type { DokumentPatch, PaperlessDokument, ReadbackErgebnis } from './types.js';

export type HttpFetch = (url: string, init?: RequestInit) => Promise<Response>;

interface Identified {
  readonly id: number;
  readonly name: string;
}

interface CustomField {
  readonly id: number;
  readonly name: string;
}

interface RawDokument {
  readonly id: number;
  readonly title?: string;
  readonly content?: string | null;
  readonly document_date?: string | null;
  readonly correspondent?: number | null;
  readonly document_type?: number | null;
  readonly tags?: readonly number[];
  readonly custom_fields?: unknown;
  readonly owner?: number | null;
  readonly permissions?: readonly {
    readonly user?: number | null;
    readonly group?: number | null;
    readonly permission: number;
  }[];
  readonly original_file_name?: string | null;
}

interface Vokabular {
  readonly tagById: ReadonlyMap<number, string>;
  readonly tagByName: ReadonlyMap<string, number>;
  readonly fieldById: ReadonlyMap<number, string>;
  readonly fieldByName: ReadonlyMap<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Paperless-REST-Client ausschließlich für den Abschlussmechanismus. Es gibt
 * keine direkten Dateizugriffe; Tokens und Dokumentinhalte erscheinen nie in
 * Fehlermeldungen oder Logs.
 */
export class PaperlessClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: HttpFetch;
  private cache: Vokabular | null = null;
  private cacheAt = 0;

  public constructor(
    baseUrl: string,
    token: string,
    fetchImpl: HttpFetch = (url, init) => fetch(url, init),
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token;
    this.fetchImpl = fetchImpl;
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
    if (!response.ok) throw new Error(`Paperless-Antwort ${response.status}`);
    return (await response.json()) as T;
  }

  private async vocabulary(force = false): Promise<Vokabular> {
    if (!force && this.cache && Date.now() - this.cacheAt < 60_000) return this.cache;
    const [tags, fields] = await Promise.all([
      this.request<readonly Identified[]>('/api/tags/?page_size=1000'),
      this.request<readonly CustomField[]>('/api/custom_fields/?page_size=1000'),
    ]);
    const cache: Vokabular = {
      tagById: new Map(tags.map((tag) => [tag.id, tag.name])),
      tagByName: new Map(tags.map((tag) => [tag.name, tag.id])),
      fieldById: new Map(fields.map((field) => [field.id, field.name])),
      fieldByName: new Map(fields.map((field) => [field.name, field.id])),
    };
    this.cache = cache;
    this.cacheAt = Date.now();
    return cache;
  }

  /** Erzeugt ausschließlich kontrollierte Status-Tags; ACL-Freigabe wird nie angelegt. */
  public async ensureTag(name: string): Promise<number> {
    if (!name || /freigabe/iu.test(name)) throw new Error('Tag nicht zulässig');
    const vocab = await this.vocabulary(true);
    const existing = vocab.tagByName.get(name);
    if (existing !== undefined) return existing;
    const created = await this.request<Identified>('/api/tags/', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    await this.vocabulary(true);
    return created.id;
  }

  public async listDocumentsByTag(tagName: string, limit: number): Promise<readonly number[]> {
    const vocab = await this.vocabulary();
    const tagId = vocab.tagByName.get(tagName);
    if (tagId === undefined) return [];
    const result = await this.request<readonly { readonly id: number }[]>(
      `/api/documents/?tags__id__all=${encodeURIComponent(String(tagId))}&page_size=${encodeURIComponent(String(limit))}`,
    );
    return result
      .map((entry) => entry.id)
      .filter((id) => Number.isSafeInteger(id))
      .slice(0, limit);
  }

  public async getDocument(id: number): Promise<PaperlessDokument> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Ungültige Dokumentkennung');
    const [raw, vocab] = await Promise.all([
      this.request<RawDokument>(`/api/documents/${id}/`),
      this.vocabulary(),
    ]);
    const customFields: Record<string, unknown> = {};
    const rawFields = raw.custom_fields;
    if (Array.isArray(rawFields)) {
      for (const entry of rawFields) {
        if (!isRecord(entry)) continue;
        const field = entry['field'];
        const value = entry['value'];
        if (typeof field === 'number') customFields[String(field)] = value;
      }
    } else if (isRecord(rawFields)) {
      for (const [key, value] of Object.entries(rawFields)) customFields[key] = value;
    }
    const benannt: Record<string, unknown> = {};
    for (const [fieldId, value] of Object.entries(customFields)) {
      const name = vocab.fieldById.get(Number(fieldId));
      if (name) benannt[name] = value;
    }
    return {
      id: raw.id,
      title: typeof raw.title === 'string' ? raw.title : '',
      documentDate: typeof raw.document_date === 'string' ? raw.document_date : null,
      correspondent: typeof raw.correspondent === 'number' ? raw.correspondent : null,
      documentType: typeof raw.document_type === 'number' ? raw.document_type : null,
      tags: Array.isArray(raw.tags)
        ? raw.tags.filter((tag): tag is number => Number.isSafeInteger(tag))
        : [],
      tagNames: Array.isArray(raw.tags)
        ? raw.tags
            .filter((tag): tag is number => Number.isSafeInteger(tag))
            .map((tag: number) => vocab.tagById.get(tag))
            .filter((name): name is string => Boolean(name))
        : [],
      customFields: benannt,
      owner: typeof raw.owner === 'number' ? raw.owner : null,
      permissions: Array.isArray(raw.permissions) ? raw.permissions : [],
      originalFileName: typeof raw.original_file_name === 'string' ? raw.original_file_name : null,
      content: typeof raw.content === 'string' ? raw.content : null,
    };
  }

  /** Holt den OCR-Text; fehlt er, wird ein technischer Fehler gemeldet. */
  public async documentText(id: number): Promise<string> {
    const document = await this.getDocument(id);
    if (document.content !== null) return document.content;
    const response = await this.fetchImpl(`${this.baseUrl}/api/documents/${id}/txt/`, {
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!response.ok) throw new Error('Dokumenttext nicht verfügbar');
    const body = await response.text();
    try {
      const parsed: unknown = JSON.parse(body);
      if (isRecord(parsed) && typeof parsed['content'] === 'string') return parsed['content'];
    } catch {
      // KlartextAntwort ist der erwartete Fall.
    }
    return body;
  }

  /** Übernimmt vorhandene Tags und Felder; entfernt nur ausdrücklich genannte. */
  public async applyPatch(id: number, patch: DokumentPatch): Promise<void> {
    const [document, vocab] = await Promise.all([this.getDocument(id), this.vocabulary()]);
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body['title'] = patch.title;
    if (patch.documentDate !== undefined) body['document_date'] = patch.documentDate;
    if (patch.correspondent !== undefined) body['correspondent'] = patch.correspondent;
    if (patch.documentType !== undefined) body['document_type'] = patch.documentType;
    if (patch.owner !== undefined) body['owner'] = patch.owner;
    if (patch.permissions !== undefined) {
      body['permissions'] = patch.permissions.map((entry) => ({
        ...(entry.user !== undefined ? { user: entry.user, group: null } : {}),
        ...(entry.group !== undefined ? { user: null, group: entry.group } : {}),
        permission: entry.permission,
      }));
    }
    if (patch.tagsAdd?.length || patch.tagsRemove?.length || patch.customFields !== undefined) {
      const remove = new Set(
        (patch.tagsRemove ?? [])
          .map((name) => vocab.tagByName.get(name))
          .filter((value): value is number => value !== undefined),
      );
      const tags = new Set(document.tags.filter((tag) => !remove.has(tag)));
      for (const name of patch.tagsAdd ?? []) {
        const tagId = vocab.tagByName.get(name);
        if (tagId !== undefined) tags.add(tagId);
      }
      body['tags'] = [...tags];
      const fields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(document.customFields)) {
        const fieldId = vocab.fieldByName.get(key);
        if (fieldId !== undefined) fields[String(fieldId)] = value;
      }
      for (const [name, value] of Object.entries(patch.customFields ?? {})) {
        const fieldId = vocab.fieldByName.get(name);
        if (fieldId !== undefined) fields[String(fieldId)] = value;
      }
      body['custom_fields'] = fields;
    } else {
      // Auch beim Rechte-/Titelpatch bleiben vorhandene Tags und Felder erhalten.
      const fields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(document.customFields)) {
        const fieldId = vocab.fieldByName.get(key);
        if (fieldId !== undefined) fields[String(fieldId)] = value;
      }
      body['tags'] = [...document.tags];
      body['custom_fields'] = fields;
    }
    if (Object.keys(body).length > 0) {
      await this.request(`/api/documents/${id}/`, { method: 'PATCH', body: JSON.stringify(body) });
    }
  }

  /** Prüft genau die Felder, die der Abschluss verändert haben muss. */
  public async readback(
    id: number,
    expected: {
      readonly title?: string;
      readonly documentDate?: string | null;
      readonly tagsAdd?: readonly string[];
      readonly tagsRemove?: readonly string[];
      readonly customFields?: Readonly<Record<string, string>>;
      readonly owner?: number;
      readonly permissions?: readonly {
        readonly user?: number;
        readonly group?: number;
        readonly permission: number;
      }[];
    },
  ): Promise<ReadbackErgebnis> {
    const [document, vocab] = await Promise.all([this.getDocument(id), this.vocabulary()]);
    const fehler: string[] = [];
    if (expected.title !== undefined && document.title !== expected.title) fehler.push('titel');
    if (expected.documentDate !== undefined && document.documentDate !== expected.documentDate)
      fehler.push('datum');
    for (const name of expected.tagsAdd ?? []) {
      const tagId = vocab.tagByName.get(name);
      if (tagId === undefined || !document.tags.includes(tagId)) fehler.push('tag_hinzufuegen');
    }
    for (const name of expected.tagsRemove ?? []) {
      const tagId = vocab.tagByName.get(name);
      if (tagId !== undefined && document.tags.includes(tagId)) fehler.push('tag_entfernen');
    }
    for (const [name, value] of Object.entries(expected.customFields ?? {}))
      if (document.customFields[name] !== value) fehler.push('aktenzeichen');
    if (expected.owner !== undefined && document.owner !== expected.owner)
      fehler.push('eigentuemer');
    if (expected.permissions !== undefined) {
      const ist = new Set(
        document.permissions.map(
          (entry) => `${entry.user ?? ''}:${entry.group ?? ''}:${entry.permission}`,
        ),
      );
      for (const entry of expected.permissions) {
        const schluessel = `${entry.user ?? ''}:${entry.group ?? ''}:${entry.permission}`;
        if (!ist.has(schluessel)) fehler.push('berechtigung');
      }
    }
    return { ok: fehler.length === 0, fehler: [...new Set(fehler)] };
  }
}
