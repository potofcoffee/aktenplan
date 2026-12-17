import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { PDFParse } from 'pdf-parse';
import { safeSegment } from './aktenzeichen.js';
import type {
  Attachment,
  AttachmentProvider,
  FilingAction,
  InformationObject,
  SourceKind,
  SourceReference,
} from './types.js';

export interface SourceAdapter {
  fetch(reference: SourceReference): Promise<InformationObject | null>;
  /** Optional: neue Objekte aus einem ausdrücklich konfigurierten Eingangsbereich melden. */
  listPending?(limit: number): Promise<readonly SourceReference[]>;
  fetchAttachment?(reference: SourceReference, attachmentId: string): Promise<Attachment | null>;
}

export interface TargetAdapter {
  readonly kind: 'paperless' | 'datei' | 'gmail' | 'imap';
  apply(
    action: FilingAction,
    object: InformationObject,
    attachments?: AttachmentProvider,
  ): Promise<string>;
}

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.text', '.csv', '.eml']);
const MAX_SOURCE_BYTES = 700_000;

/** Löscht eine relative Pfadangabe aus einem konfigurierten Wurzelverzeichnis ohne Ausbruch. */
function resolveWithin(root: string, relative: string): string | null {
  if (!root || path.isAbsolute(relative) || relative.includes('\u0000')) return null;
  if (relative.split(/[\\/]/u).includes('..')) return null;
  const base = path.resolve(root);
  const target = path.resolve(base, relative);
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) return null;
  return target;
}

function sha256(file: string): Promise<string> {
  return readFile(file).then((content) => createHash('sha256').update(content).digest('hex'));
}

/** Liest Text-/E-Mail-Dateien aus einem ausdrücklich konfigurierten Eingangsordner. */
export class DateiQuelle implements SourceAdapter {
  private readonly root: string;
  private readonly sourceId: string;
  private readonly pdfText: boolean;

  public constructor(root: string, sourceId = 'lokal', pdfText = true) {
    this.root = root;
    this.sourceId = sourceId;
    this.pdfText = pdfText;
  }

  public async fetch(reference: SourceReference): Promise<InformationObject | null> {
    if (reference.kind !== 'datei') return null;
    const file = resolveWithin(this.root, reference.objectId);
    if (!file) return null;
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_SOURCE_BYTES) return null;
      const extension = path.extname(file).toLowerCase();
      const isPdf = extension === '.pdf' && this.pdfText;
      if (!TEXT_EXTENSIONS.has(extension) && !isPdf) return null;
      let content: string;
      if (isPdf) {
        const bytes = await readFile(file);
        const parser = new PDFParse({ data: new Uint8Array(bytes) });
        try {
          content = (await parser.getText()).text.slice(0, MAX_SOURCE_BYTES);
        } finally {
          await parser.destroy();
        }
      } else {
        content = await readFile(file, 'utf8');
      }
      const subject = /^Subject:[ \t]*(.+)$/mu.exec(content)?.[1] ?? '';
      return {
        reference,
        profile: extension === '.eml' ? 'email' : 'datei',
        title: path.basename(file),
        content,
        metadata: subject ? { Betreff: subject.slice(0, 500) } : {},
        receivedAt: info.mtime.toISOString(),
        alreadyClassified: false,
        restricted: false,
        sizeBytes: info.size,
      };
    } catch {
      return null;
    }
  }

  public async listPending(limit: number): Promise<readonly SourceReference[]> {
    try {
      const entries = await readdir(this.root, { withFileTypes: true });
      const files = await Promise.all(
        entries
          .filter(
            (entry) =>
              entry.isFile() &&
              (TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase()) ||
                (this.pdfText && path.extname(entry.name).toLowerCase() === '.pdf')),
          )
          .map(async (entry) => ({
            name: entry.name,
            mtime: (await stat(path.join(this.root, entry.name))).mtimeMs,
          })),
      );
      return files
        .sort((left, right) => left.mtime - right.mtime)
        .slice(0, Math.max(1, limit))
        .map((file) => ({ kind: 'datei' as const, sourceId: this.sourceId, objectId: file.name }));
    } catch {
      return [];
    }
  }
}

/** Transiente Quelle für manuell gemeldete Objekte; Inhalte werden nicht persistiert. */
export class ManuelleQuelle implements SourceAdapter {
  private readonly objects = new Map<string, InformationObject>();

  public register(object: InformationObject): void {
    this.objects.set(`${object.reference.sourceId}\u0000${object.reference.objectId}`, object);
  }

  public fetch(reference: SourceReference): Promise<InformationObject | null> {
    return Promise.resolve(
      reference.kind === 'manuell'
        ? (this.objects.get(`${reference.sourceId}\u0000${reference.objectId}`) ?? null)
        : null,
    );
  }
}

/** Ablage in einem konfigurierten Zielordner; die Quelldatei bleibt immer erhalten. */
export class DateiZiel implements TargetAdapter {
  public readonly kind = 'datei' as const;
  private readonly sourceRoot: string;
  private readonly targetRoot: string;

  public constructor(sourceRoot: string, targetRoot: string) {
    this.sourceRoot = sourceRoot;
    this.targetRoot = targetRoot;
  }

  public async apply(action: FilingAction, object: InformationObject): Promise<string> {
    if (action.type !== 'file.file') throw new Error('Dieses Ziel unterstützt nur Dateiablagen.');
    if (object.reference.kind !== 'datei') throw new Error('Die Quellart wird nicht unterstützt.');
    const source = resolveWithin(this.sourceRoot, object.reference.objectId);
    if (!source) throw new Error('Die Quelldatei liegt außerhalb des erlaubten Eingangsbereichs.');
    const segments = [...action.path];
    if (
      segments.length === 0 ||
      segments.some((segment) => !/^[A-Za-z0-9._ -]{1,128}$/u.test(segment))
    )
      throw new Error('Der Ablagepfad ist ungültig.');
    const directory = path.resolve(this.targetRoot, ...segments);
    if (
      directory !== path.resolve(this.targetRoot) &&
      !directory.startsWith(`${path.resolve(this.targetRoot)}${path.sep}`)
    )
      throw new Error('Der Ablagepfad verlässt das Zielverzeichnis.');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const base = safeSegment(path.basename(source)) || 'datei';
    const extension = path.extname(base);
    const stem = (extension ? base.slice(0, -extension.length) : base).slice(0, 180) || 'datei';
    const sourceHash = await sha256(source);
    let candidate = path.join(directory, base);
    for (let suffix = 2; suffix <= 99; suffix += 1) {
      let exists = false;
      try {
        await stat(candidate);
        exists = true;
      } catch {
        exists = false;
      }
      if (!exists) break;
      if ((await sha256(candidate)) === sourceHash)
        return path.relative(this.targetRoot, candidate);
      candidate = path.join(directory, `${stem}-${suffix}${extension}`);
    }
    await copyFile(source, candidate);
    if ((await sha256(candidate)) !== sourceHash)
      throw new Error('Die Ablage konnte nicht integritätsgeprüft werden.');
    return path.relative(this.targetRoot, candidate);
  }
}

export class SourceRegistry {
  private readonly adapters = new Map<string, SourceAdapter>();

  public register(kind: SourceKind, adapter: SourceAdapter): void {
    this.adapters.set(kind, adapter);
  }

  public async fetch(reference: SourceReference): Promise<InformationObject | null> {
    const adapter = this.adapters.get(reference.kind);
    return adapter ? adapter.fetch(reference) : null;
  }

  public async listPending(limit: number): Promise<readonly SourceReference[]> {
    const references: SourceReference[] = [];
    for (const adapter of this.adapters.values()) {
      if (!adapter.listPending) continue;
      references.push(...(await adapter.listPending(limit)));
      if (references.length >= limit) break;
    }
    return references.slice(0, limit);
  }

  public attachment(kind: SourceKind): AttachmentProvider | null {
    const adapter = this.adapters.get(kind);
    return adapter && 'fetchAttachment' in adapter ? (adapter as AttachmentProvider) : null;
  }
}

export class TargetRegistry {
  private readonly adapters = new Map<TargetAdapter['kind'], TargetAdapter>();

  public register(adapter: TargetAdapter): void {
    this.adapters.set(adapter.kind, adapter);
  }

  public has(kind: TargetAdapter['kind']): boolean {
    return this.adapters.has(kind);
  }

  public async apply(
    action: FilingAction,
    object: InformationObject,
    attachments?: AttachmentProvider,
  ): Promise<string> {
    const kind =
      action.type === 'paperless.assign' || action.type === 'paperless.import'
        ? 'paperless'
        : action.type === 'gmail.label'
          ? 'gmail'
          : action.type === 'imap.move'
            ? 'imap'
            : 'datei';
    const adapter = this.adapters.get(kind);
    if (!adapter) throw new Error(`Für ${kind} ist kein Ziel konfiguriert.`);
    return adapter.apply(action, object, attachments);
  }
}
