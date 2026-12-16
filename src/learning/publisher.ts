import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../config/env.js';
import { loadSnapshot } from '../data/loader.js';
import type { PlanSnapshot } from '../data/types.js';
import { isLikelyPersonalName, isSpecificTerm, normalizeTerm } from './normalize.js';
import {
  applyClassificationHint,
  applyKeywordAdditions,
  applyKeywordRemovals,
  applySingleFile,
  applyNewPosition,
  readKeywordRegister,
} from './yaml.js';

const exec = promisify(execFile);

export type LearningChange =
  | { readonly kind: 'stichwort'; readonly term: string; readonly targetCode: string }
  | { readonly kind: 'stichwort-entfernen'; readonly term: string; readonly targetCode: string }
  | { readonly kind: 'hinweis'; readonly targetCode: string; readonly hint: string }
  | { readonly kind: 'einzelakte'; readonly code: string; readonly title: string }
  | {
      readonly kind: 'position';
      readonly parentCode: string;
      readonly code: string;
      readonly title: string;
    };

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function allowedPath(file: string): boolean {
  return (
    file === 'register/stichwoerter.yaml' ||
    file === 'register/einzelakten.yaml' ||
    /^aktenplaene\/[A-Za-z0-9._/-]+\.yaml$/u.test(file)
  );
}

function sourceFile(snapshot: PlanSnapshot, prefix: string): string {
  const found = snapshot.sourceFiles.find(
    (file) => file.path.startsWith('aktenplaene/') && file.document['prefix'] === prefix,
  );
  if (!found || !allowedPath(found.path)) throw new Error('Ziel-Aktenplan-Datei nicht gefunden.');
  return found.path;
}

/**
 * Ändert einen frischen Klon, validiert den gesamten resultierenden Snapshot und
 * pusht ohne Force. Ein konkurrierender Push wird abgelehnt und kann idempotent
 * erneut versucht werden.
 */
export async function publishLearningChange(
  config: AppConfig,
  change: LearningChange | readonly LearningChange[],
  automatic = false,
): Promise<string> {
  const changes: readonly LearningChange[] = Array.isArray(change)
    ? (change as readonly LearningChange[])
    : [change as LearningChange];
  if (changes.length === 0) throw new Error('Keine Änderung zur Übernahme vorhanden.');
  if (automatic && changes.some((item) => item.kind !== 'stichwort'))
    throw new Error('Automatisch sind nur Stichwörter zulässig.');
  const keyFile = config.CLASSIFIER_LEARNING_WRITE_KEY_FILE;
  const knownHosts =
    config.CLASSIFIER_LEARNING_KNOWN_HOSTS_FILE || config.AKTENPLAN_KNOWN_HOSTS_FILE;
  if (!config.AKTENPLAN_REPOSITORY || !config.AKTENPLAN_BRANCH)
    throw new Error('Datenrepository ist nicht für Änderungen konfiguriert.');
  try {
    await access(keyFile, constants.R_OK);
    await access(knownHosts, constants.R_OK);
  } catch {
    throw new Error('Schreibzugang zum Datenrepository ist nicht eingerichtet.');
  }

  const temp = await mkdtemp(path.join(os.tmpdir(), 'aktenplan-lernen-'));
  const sshCommand = `ssh -i ${quote(keyFile)} -o UserKnownHostsFile=${quote(knownHosts)} -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes`;
  const run = async (args: string[], cwd = temp): Promise<string> => {
    const result = await exec('git', args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: sshCommand },
      timeout: 120_000,
      maxBuffer: 2_000_000,
    });
    return result.stdout.trim();
  };
  try {
    await run(
      [
        'clone',
        '--no-tags',
        '--single-branch',
        '--branch',
        config.AKTENPLAN_BRANCH,
        config.AKTENPLAN_REPOSITORY,
        temp,
      ],
      os.tmpdir(),
    );
    const base = (await run(['rev-parse', 'HEAD'])).trim();
    const snapshot = await loadSnapshot(temp, base);
    const changed = new Map<string, string>();
    const original = new Map<string, string>();
    const update = async (file: string, transform: (content: string) => string): Promise<void> => {
      if (!allowedPath(file))
        throw new Error('Änderung außerhalb der erlaubten YAML-Dateien verweigert.');
      const current = changed.get(file) ?? (await readFile(path.join(temp, file), 'utf8'));
      if (!original.has(file)) original.set(file, current);
      changed.set(file, transform(current));
    };
    for (const item of changes) {
      if (item.kind === 'stichwort') {
        if (!snapshot.byCode.has(item.targetCode))
          throw new Error('Ziel-Aktenzeichen ist im aktuellen Datenstand nicht vorhanden.');
        await update('register/stichwoerter.yaml', (content) => {
          const existingTerm = [...readKeywordRegister(content).keys()].find(
            (term) => normalizeTerm(term) === normalizeTerm(item.term),
          );
          return applyKeywordAdditions(content, [
            { term: existingTerm ?? item.term, codes: [item.targetCode] },
          ]);
        });
      } else if (item.kind === 'stichwort-entfernen') {
        if (automatic) throw new Error('Rücknahmen dürfen nicht automatisch ausgeführt werden.');
        await update('register/stichwoerter.yaml', (content) =>
          applyKeywordRemovals(content, [{ term: item.term, code: item.targetCode }]),
        );
      } else if (item.kind === 'hinweis') {
        const node = snapshot.byCode.get(item.targetCode);
        if (!node)
          throw new Error('Ziel-Aktenzeichen ist im aktuellen Datenstand nicht vorhanden.');
        const file =
          node.kind === 'file' ? 'register/einzelakten.yaml' : sourceFile(snapshot, node.prefix);
        await update(file, (content) =>
          applyClassificationHint(content, item.targetCode, item.hint, file),
        );
      } else if (item.kind === 'einzelakte') {
        await update('register/einzelakten.yaml', (content) =>
          applySingleFile(content, item.code, item.title, 'register/einzelakten.yaml'),
        );
      } else {
        const node = snapshot.byCode.get(item.parentCode);
        if (!node || node.kind === 'file')
          throw new Error('Elternposition ist im aktuellen Datenstand nicht vorhanden.');
        const file = sourceFile(snapshot, node.prefix);
        await update(file, (content) =>
          applyNewPosition(content, item.parentCode, item.code, item.title, file),
        );
      }
    }
    const changedFiles = [...changed]
      .filter(([file, content]) => original.get(file) !== content)
      .map(([file]) => file);
    for (const [file, content] of changed)
      await writeFile(path.join(temp, file), content, { mode: 0o600 });

    if (changedFiles.length === 0) return base;
    if (changedFiles.some((file) => !allowedPath(file)))
      throw new Error('Änderung außerhalb der erlaubten YAML-Dateien verweigert.');
    await loadSnapshot(temp, 'Vorschau');
    await run(['add', '--', ...changedFiles]);
    const staged = (await run(['diff', '--cached', '--name-only'])).split('\n').filter(Boolean);
    if (
      staged.length !== changedFiles.length ||
      staged.some((file) => !changedFiles.includes(file))
    )
      throw new Error('Unerwartete Dateien im Git-Index; Commit abgebrochen.');
    const status = await run(['status', '--porcelain', '--untracked-files=no']);
    const outside = status
      .split('\n')
      .filter(Boolean)
      .filter((line) => {
        const file = line.slice(3);
        return !changedFiles.includes(file);
      });
    if (outside.length > 0) throw new Error('Weitere Änderungen im Klon; Commit abgebrochen.');

    await run([
      '-c',
      'user.name=Aktenplan Lernzentrum',
      '-c',
      'user.email=aktenplan-lernzentrum@users.noreply.github.com',
      'commit',
      '-m',
      automatic
        ? 'Stichwortverzeichnis: geprüfte Ergänzungen'
        : 'Lernzentrum: manuell freigegebene Änderung',
      '--',
      ...changedFiles,
    ]);
    const sha = await run(['rev-parse', 'HEAD']);
    await run(['push', 'origin', `HEAD:refs/heads/${config.AKTENPLAN_BRANCH}`]);
    return sha;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/non-fast-forward|rejected/u.test(message))
      throw new Error(
        'Datenrepository wurde parallel geändert; der Vorschlag bleibt offen und kann erneut geprüft werden.',
      );
    throw error;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export function automaticKeywordChanges(
  snapshot: PlanSnapshot,
  proposals: readonly {
    readonly kind: string;
    readonly term: string;
    readonly termLabel?: string;
    readonly targetCode: string;
    readonly qualifiedObservations: number;
    readonly conflictingCodes: readonly string[];
    readonly blocked: boolean;
    readonly status: string;
  }[],
  minimumEvidence: number,
): LearningChange[] {
  const existing = new Set([...snapshot.keywords.keys()].map((term) => normalizeTerm(term)));
  const seen = new Set<string>();
  const changes: LearningChange[] = [];
  for (const proposal of proposals) {
    const term = (proposal.termLabel || proposal.term).trim();
    const normalized = normalizeTerm(term);
    if (
      proposal.kind !== 'stichwort' ||
      proposal.status !== 'offen' ||
      proposal.blocked ||
      proposal.qualifiedObservations < Math.max(3, minimumEvidence) ||
      !isSpecificTerm(normalized) ||
      isLikelyPersonalName(term) ||
      proposal.conflictingCodes.length > 0 ||
      !snapshot.byCode.has(proposal.targetCode) ||
      existing.has(normalized) ||
      seen.has(`${normalized}\0${proposal.targetCode}`)
    )
      continue;
    seen.add(`${normalized}\0${proposal.targetCode}`);
    changes.push({ kind: 'stichwort', term, targetCode: proposal.targetCode });
  }
  return changes;
}
