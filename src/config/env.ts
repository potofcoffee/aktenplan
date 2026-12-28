import path from 'node:path';
import { z } from 'zod';
import { FILING_STRATEGIES } from '../orchestration/types.js';

/** Wirksamer KI-Schlüssel: neuer Name hat Vorrang, alter Name ist ein Übergangsfallback. */
export function effectiveAiKey(value: {
  readonly KI_API_KEY: string;
  readonly MISTRAL_API_KEY: string;
}): string {
  return value.KI_API_KEY || value.MISTRAL_API_KEY;
}

/** Wandelt ein kompaktes Intervall (z. B. 24h) in Sekunden um; 0 bei ungültigem Wert. */
export function learningIntervalSeconds(value: string): number {
  const match = /^(\d+)([smhd])$/u.exec(value);
  if (!match) return 0;
  const amount = Number(match[1]);
  const factor = { s: 1, m: 60, h: 3600, d: 86400 }[match[2] as 's' | 'm' | 'h' | 'd'];
  return amount * factor;
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_URL: z.string().url().default('http://localhost:8080'),
    APP_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    AKTENPLAN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(2000).default(120),
    APP_SECRET: z.string().min(32).default('development-only-secret-change-this-value'),
    DATA_DIR: z.string().default('/var/lib/aktenplan'),
    AKTENPLAN_REPOSITORY: z
      .union([z.literal(''), z.string().regex(/^git@github\.com:[^/]+\/[^/]+(?:\.git)?$/)])
      .default(''),
    AKTENPLAN_REPOSITORY_ID: z
      .union([z.literal(''), z.string().regex(/^[^/]+\/[^/]+$/)])
      .default(''),
    AKTENPLAN_BRANCH: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
      .refine(
        (branch) => !branch.includes('..') && !branch.includes('//') && !branch.endsWith('.'),
        'Ungültiger Git-Branch',
      )
      .default('main'),
    AKTENPLAN_SYNC_INTERVAL: z.coerce.number().int().min(0).default(0),
    AKTENPLAN_WEBHOOK_ENABLED: z.stringbool().default(false),
    AKTENPLAN_WEBHOOK_SECRET: z.string().default(''),
    AKTENPLAN_SSH_KEY_FILE: z.string().default('/run/secrets/git_deploy_key'),
    AKTENPLAN_KNOWN_HOSTS_FILE: z.string().default('/run/secrets/known_hosts'),
    AKTENPLAN_BACKUP_RECIPIENT: z.string().default(''),
    AKTENPLAN_BACKUP_IDENTITY_FILE: z.string().default('/run/secrets/backup_identity'),
    WEBAUTHN_RP_NAME: z.string().min(1).default('Aktenplan'),
    WEBAUTHN_RP_ID: z.string().min(1).default('localhost'),
    WEBAUTHN_ORIGIN: z.string().url().default('http://localhost:8080'),
    PAPERLESS_FORMAT_EXPORT_TOKEN: z
      .union([z.literal(''), z.string().regex(/^[A-Za-z0-9_-]{43,128}$/u)])
      .default(''),
    CLASSIFIER_ENABLED: z.stringbool().default(false),
    CLASSIFIER_TOKEN: z.string().default(''),
    /** OpenAI-kompatible Basis-URL des KI-Anbieters; `/chat/completions` wird angehängt. */
    KI_BASE_URL: z.string().url().default('https://api.mistral.ai/v1'),
    KI_API_KEY: z.string().default(''),
    /** Veralteter Name; wird nur als Fallback verwendet, wenn KI_API_KEY leer ist. */
    MISTRAL_API_KEY: z.string().default(''),
    CLASSIFIER_MODEL: z.string().min(1).max(100).default('mistral-small-latest'),
    CLASSIFIER_MAX_CANDIDATES: z.coerce.number().int().min(1).max(30).default(12),
    CLASSIFIER_ARCHIVE_MEMBERS: z.string().default('[]'),
    CLASSIFIER_ALIASES: z.string().default('{}'),
    CLASSIFIER_ARCHIVE_FAMILY: z.string().max(80).default(''),
    CLASSIFIER_PERSONS: z.string().default('[]'),
    CLASSIFIER_FAMILY_TAG: z.string().max(80).default('Person-Familie'),
    CLASSIFIER_TEMPERATURE: z.coerce.number().min(0).max(2).default(0),
    /** Best-Effort für die automatische Ablage; streng für Diagnostik und Vertragstests. */
    CLASSIFIER_MODE: z.enum(['best-effort', 'strict']).default('best-effort'),
    /** Optionaler, im Snapshot zu validierender Auffang für fachliche Rückfälle. */
    CLASSIFIER_FALLBACK_CODE: z
      .string()
      .trim()
      .max(40)
      .regex(/^[A-Za-z0-9._-]*$/u, 'Ungültiges Aktenzeichen für die Auffangposition')
      .default(''),
    CLASSIFIER_LEARNING_ENABLED: z.stringbool().default(false),
    CLASSIFIER_LEARNING_AUTO_COMMIT: z.stringbool().default(false),
    CLASSIFIER_LEARNING_MIN_EVIDENCE: z.coerce.number().int().min(1).max(20).default(3),
    CLASSIFIER_LEARNING_COMMIT_INTERVAL: z
      .string()
      .regex(/^\d+[smhd]$/u)
      .default('24h'),
    CLASSIFIER_LEARNING_HMAC_SECRET: z.string().default(''),
    CLASSIFIER_LEARNING_EDITORS: z.string().default(''),
    CLASSIFIER_LEARNING_WRITE_KEY_FILE: z.string().default('/run/secrets/learning_deploy_key'),
    CLASSIFIER_LEARNING_KNOWN_HOSTS_FILE: z.string().default(''),
    ABLAGE_ENABLED: z.stringbool().default(false),
    ABLAGE_STRATEGIE: z.enum(FILING_STRATEGIES).default('nur-klassifizieren'),
    ABLAGE_MAX_PARALLEL: z.coerce.number().int().min(1).max(8).default(1),
    ABLAGE_DATEI_QUELLE: z.string().default(''),
    ABLAGE_DATEI_ZIEL: z.string().default(''),
    ABLAGE_DATEI_QUEUELLKENNUNG: z.string().max(64).default('lokal'),
    ABLAGE_BATCH_GROESSE: z.coerce.number().int().min(1).max(100).default(10),
    ABLAGE_TOKENLIMIT_PRO_AUFTRAG: z.coerce.number().int().min(0).max(200_000).default(0),
    ABLAGE_KOSTENLIMIT_EURO: z.coerce.number().min(0).max(1000).default(0),
    ABLAGE_SCHEDULER_INTERVALL: z.coerce.number().int().min(0).max(86_400).default(0),
    ABLAGE_MCP_SCHREIBEN: z.stringbool().default(false),
    ABLAGE_CREDENTIAL_SECRET: z.string().default(''),
    ABLAGE_PAPERLESS_URL: z.string().default(''),
    ABLAGE_PAPERLESS_TOKEN: z.string().default(''),
    ABLAGE_PAPERLESS_STATUS_LABELS: z.string().default(''),
    ABLAGE_GMAIL_CLIENT_ID: z.string().default(''),
    ABLAGE_GMAIL_CLIENT_SECRET: z.string().default(''),
    ABLAGE_GMAIL_REDIRECT_URI: z.string().default(''),
    ABLAGE_GMAIL_LABELS: z.string().default(''),
    ABLAGE_GMAIL_MODUS: z.enum(['archiviert', 'labels']).default('archiviert'),
    ABLAGE_GMAIL_QUELLEKENNUNG: z.string().max(64).default('gmail'),
    ABLAGE_IMAP_HOST: z.string().default(''),
    ABLAGE_IMAP_QUELLEKENNUNG: z.string().max(64).default('imap'),
    ABLAGE_IMAP_PORT: z.coerce.number().int().min(1).max(65535).default(993),
    ABLAGE_IMAP_USER: z.string().default(''),
    ABLAGE_IMAP_PASSWORD: z.string().default(''),
    ABLAGE_IMAP_ARCHIV_ORDNER: z.string().default('Archiv'),
    ABLAGE_IMAP_EINGANG_ORDNER: z.string().default('INBOX'),
    ABLAGE_PDF_TEXT: z.stringbool().default(true),
    ABLAGE_INDEX_ENABLED: z.stringbool().default(false),
    AUTOARCHIVE_ENABLED: z.stringbool().default(false),
    AUTOARCHIVE_PAPERLESS_URL: z.string().default(''),
    AUTOARCHIVE_PAPERLESS_TOKEN: z.string().default(''),
    AUTOARCHIVE_TRIGGER_TAG: z.string().min(1).max(80).default('Inbox'),
    AUTOARCHIVE_SUCCESS_TAG: z.string().min(1).max(80).default('AI-Verarbeitet'),
    AUTOARCHIVE_TEST_TAG: z.string().min(1).max(80).default('AI-Test'),
    AUTOARCHIVE_REVIEW_TAG: z.string().min(1).max(80).default('Zuordnung prüfen'),
    AUTOARCHIVE_ACL_PRUEFEN_TAG: z.string().min(1).max(80).default('ACL-Prüfen'),
    AUTOARCHIVE_ACL_FREIGABE_TAG: z.string().min(1).max(80).default('ACL-Freigabe'),
    AUTOARCHIVE_INTERVALL_SEKUNDEN: z.coerce.number().int().min(0).max(86_400).default(300),
    AUTOARCHIVE_MAX_PARALLEL: z.coerce.number().int().min(1).max(4).default(1),
    AUTOARCHIVE_MAX_VERSUCHE: z.coerce.number().int().min(1).max(8).default(3),
    AUTOARCHIVE_BACKOFF_SEKUNDEN: z.coerce.number().int().min(1).max(3600).default(60),
    AUTOARCHIVE_BATCH_GROESSE: z.coerce.number().int().min(1).max(100).default(10),
    AUTOARCHIVE_TROCKENLAUF: z.stringbool().default(true),
    AUTOARCHIVE_SELBST_KLASSIFIZIEREN: z.stringbool().default(false),
    AUTOARCHIVE_ACL_ZUORDNUNG: z.string().default('{}'),
    AUTOARCHIVE_TEST_GRUPPE: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
    AUTOARCHIVE_AKTENZEICHEN_FELD: z.string().min(1).max(80).default('Aktenzeichen'),
  })
  .superRefine((value, context) => {
    for (const key of ['ABLAGE_DATEI_QUELLE', 'ABLAGE_DATEI_ZIEL'] as const) {
      if (value[key] && !path.isAbsolute(value[key]))
        context.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} muss ein absoluter Pfad sein.`,
        });
    }
    if (value.ABLAGE_PAPERLESS_URL) {
      let parsed: URL | null = null;
      try {
        parsed = new URL(value.ABLAGE_PAPERLESS_URL);
      } catch {
        parsed = null;
      }
      if (!parsed || (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost'))
        context.addIssue({
          code: 'custom',
          path: ['ABLAGE_PAPERLESS_URL'],
          message: 'ABLAGE_PAPERLESS_URL muss HTTPS oder http://localhost verwenden.',
        });
    }
    const needsSecrets =
      Boolean(value.ABLAGE_PAPERLESS_URL) ||
      Boolean(value.ABLAGE_GMAIL_CLIENT_ID) ||
      Boolean(value.ABLAGE_IMAP_HOST);
    if (needsSecrets && value.ABLAGE_CREDENTIAL_SECRET.length < 32)
      context.addIssue({
        code: 'custom',
        path: ['ABLAGE_CREDENTIAL_SECRET'],
        message:
          'Für externe Quellen und Ziele ist ein Geheimnis mit mindestens 32 Zeichen erforderlich.',
      });
    if (
      value.ABLAGE_GMAIL_CLIENT_ID &&
      (!value.ABLAGE_GMAIL_CLIENT_SECRET ||
        !value.ABLAGE_GMAIL_REDIRECT_URI ||
        !value.ABLAGE_CREDENTIAL_SECRET)
    )
      context.addIssue({
        code: 'custom',
        path: ['ABLAGE_GMAIL_CLIENT_ID'],
        message:
          'Für Gmail werden Client-Secret, Redirect-URI und ABLAGE_CREDENTIAL_SECRET benötigt.',
      });
    if (value.ABLAGE_GMAIL_MODUS === 'labels' && !value.ABLAGE_GMAIL_LABELS)
      context.addIssue({
        code: 'custom',
        path: ['ABLAGE_GMAIL_LABELS'],
        message: 'Im Labelmodus muss mindestens ein Eingangslabel konfiguriert sein.',
      });
    if (value.ABLAGE_SCHEDULER_INTERVALL > 0 && value.ABLAGE_SCHEDULER_INTERVALL < 60)
      context.addIssue({
        code: 'custom',
        path: ['ABLAGE_SCHEDULER_INTERVALL'],
        message: 'Der Ablage-Scheduler läuft mindestens alle 60 Sekunden.',
      });
    if (value.KI_BASE_URL) {
      let parsed: URL | null = null;
      try {
        parsed = new URL(value.KI_BASE_URL);
      } catch {
        parsed = null;
      }
      if (!parsed || (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost'))
        context.addIssue({
          code: 'custom',
          path: ['KI_BASE_URL'],
          message: 'KI_BASE_URL muss HTTPS oder http://localhost verwenden.',
        });
    }
    if (value.ABLAGE_ENABLED) {
      if (!effectiveAiKey(value))
        context.addIssue({
          code: 'custom',
          path: ['KI_API_KEY'],
          message: 'Für die Ablage-Orchestrierung muss KI_API_KEY gesetzt sein.',
        });
      if (
        (value.ABLAGE_STRATEGIE === 'beides' || value.ABLAGE_STRATEGIE === 'nur-dateiablage') &&
        (!value.ABLAGE_DATEI_QUELLE || !value.ABLAGE_DATEI_ZIEL)
      )
        context.addIssue({
          code: 'custom',
          path: ['ABLAGE_STRATEGIE'],
          message: 'Für die Dateiablage müssen Quell- und Zielverzeichnis konfiguriert sein.',
        });
    }
    if (value.CLASSIFIER_LEARNING_AUTO_COMMIT && !value.CLASSIFIER_LEARNING_ENABLED)
      context.addIssue({
        code: 'custom',
        path: ['CLASSIFIER_LEARNING_AUTO_COMMIT'],
        message: 'Automatische Übernahme setzt CLASSIFIER_LEARNING_ENABLED voraus.',
      });
    if (
      value.CLASSIFIER_LEARNING_ENABLED &&
      learningIntervalSeconds(value.CLASSIFIER_LEARNING_COMMIT_INTERVAL) < 60
    )
      context.addIssue({
        code: 'custom',
        path: ['CLASSIFIER_LEARNING_COMMIT_INTERVAL'],
        message: 'Das Sammelintervall muss mindestens 60 Sekunden betragen.',
      });
    if (value.CLASSIFIER_LEARNING_ENABLED && value.CLASSIFIER_LEARNING_HMAC_SECRET.length < 32)
      context.addIssue({
        code: 'custom',
        path: ['CLASSIFIER_LEARNING_HMAC_SECRET'],
        message:
          'Für das Lernzentrum ist ein separater CLASSIFIER_LEARNING_HMAC_SECRET mit mindestens 32 Zeichen erforderlich.',
      });
    if (value.CLASSIFIER_LEARNING_AUTO_COMMIT && value.CLASSIFIER_LEARNING_MIN_EVIDENCE < 3)
      context.addIssue({
        code: 'custom',
        path: ['CLASSIFIER_LEARNING_MIN_EVIDENCE'],
        message: 'Für die automatische Übernahme sind mindestens drei Belege erforderlich.',
      });
    if (value.AUTOARCHIVE_ENABLED) {
      if (!value.AUTOARCHIVE_PAPERLESS_URL || !value.AUTOARCHIVE_PAPERLESS_TOKEN)
        context.addIssue({
          code: 'custom',
          path: ['AUTOARCHIVE_PAPERLESS_URL'],
          message:
            'Für die Autoarchivierung müssen AUTOARCHIVE_PAPERLESS_URL und AUTOARCHIVE_PAPERLESS_TOKEN gesetzt sein.',
        });
      if (value.AUTOARCHIVE_PAPERLESS_URL) {
        let parsed: URL | null = null;
        try {
          parsed = new URL(value.AUTOARCHIVE_PAPERLESS_URL);
        } catch {
          parsed = null;
        }
        if (!parsed || (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost'))
          context.addIssue({
            code: 'custom',
            path: ['AUTOARCHIVE_PAPERLESS_URL'],
            message: 'AUTOARCHIVE_PAPERLESS_URL muss HTTPS oder http://localhost verwenden.',
          });
      }
      if (value.AUTOARCHIVE_SELBST_KLASSIFIZIEREN && !effectiveAiKey(value))
        context.addIssue({
          code: 'custom',
          path: ['KI_API_KEY'],
          message: 'Für die Klassifikation durch Aktenplan muss KI_API_KEY gesetzt sein.',
        });
      if (value.AUTOARCHIVE_INTERVALL_SEKUNDEN > 0 && value.AUTOARCHIVE_INTERVALL_SEKUNDEN < 60)
        context.addIssue({
          code: 'custom',
          path: ['AUTOARCHIVE_INTERVALL_SEKUNDEN'],
          message: 'Der Autoarchivierungs-Intervall muss mindestens 60 Sekunden betragen.',
        });
      const steuerTags = [
        value.AUTOARCHIVE_TRIGGER_TAG,
        value.AUTOARCHIVE_SUCCESS_TAG,
        value.AUTOARCHIVE_TEST_TAG,
        value.AUTOARCHIVE_REVIEW_TAG,
        value.AUTOARCHIVE_ACL_PRUEFEN_TAG,
        value.AUTOARCHIVE_ACL_FREIGABE_TAG,
      ];
      const normalized = (tag: string): string =>
        tag
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/gu, '')
          .toLocaleLowerCase('de')
          .replace(/[^\p{L}\p{N}]/gu, '');
      if (new Set(steuerTags.map(normalized)).size !== steuerTags.length)
        context.addIssue({
          code: 'custom',
          path: ['AUTOARCHIVE_SUCCESS_TAG'],
          message: 'Die Steuerungs-Tags müssen eindeutig sein.',
        });
      if (steuerTags.slice(0, 5).some((tag) => normalized(tag).includes('freigabe')))
        context.addIssue({
          code: 'custom',
          path: ['AUTOARCHIVE_ACL_FREIGABE_TAG'],
          message: 'ACL-Freigabe darf kein Steuerungs-Tag der Autoarchivierung sein.',
        });
      try {
        const zuordnung: unknown = JSON.parse(value.AUTOARCHIVE_ACL_ZUORDNUNG);
        if (
          typeof zuordnung !== 'object' ||
          zuordnung === null ||
          Array.isArray(zuordnung) ||
          Object.entries(zuordnung).some(([tag, ziel]) => {
            if (!/^ACL-[A-Za-z0-9_-]{1,60}$/u.test(tag)) return true;
            if (normalized(tag) === normalized(value.AUTOARCHIVE_ACL_FREIGABE_TAG)) return true;
            if (typeof ziel !== 'object' || ziel === null || Array.isArray(ziel)) return true;
            const entry = ziel as Record<string, unknown>;
            return ['users', 'groups'].some((key) => {
              const side = entry[key];
              if (side === undefined) return false;
              if (!Array.isArray(side)) return true;
              return side.some((item: unknown) => {
                if (typeof item !== 'object' || item === null || Array.isArray(item)) return true;
                const candidate = item as Record<string, unknown>;
                const idKey = key === 'users' ? 'userId' : 'groupId';
                return (
                  typeof candidate[idKey] !== 'number' ||
                  !Number.isSafeInteger(candidate[idKey]) ||
                  typeof candidate['permission'] !== 'number'
                );
              });
            });
          })
        )
          throw new Error('Ungültiges Format');
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['AUTOARCHIVE_ACL_ZUORDNUNG'],
          message:
            'AUTOARCHIVE_ACL_ZUORDNUNG muss ein gültiges JSON-Objekt mit ACL-Zielen enthalten.',
        });
      }
    }
    if (!value.CLASSIFIER_ENABLED) return;
    if (value.CLASSIFIER_TOKEN.length < 32)
      context.addIssue({
        code: 'custom',
        path: ['CLASSIFIER_TOKEN'],
        message: 'CLASSIFIER_TOKEN muss mindestens 32 Zeichen lang sein.',
      });
    if (!effectiveAiKey(value))
      context.addIssue({
        code: 'custom',
        path: ['KI_API_KEY'],
        message: 'KI_API_KEY muss gesetzt sein.',
      });
    try {
      const persons: unknown = JSON.parse(value.CLASSIFIER_PERSONS);
      if (
        !Array.isArray(persons) ||
        persons.some((entry) => {
          if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return true;
          const person = entry as Record<string, unknown>;
          return (
            typeof person['id'] !== 'string' ||
            !person['id'] ||
            typeof person['tag'] !== 'string' ||
            !person['tag'] ||
            typeof person['display'] !== 'string' ||
            !person['display'] ||
            !Array.isArray(person['names']) ||
            person['names'].some((name: unknown) => typeof name !== 'string' || !name)
          );
        })
      )
        throw new Error('Ungültiges Format');
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['CLASSIFIER_PERSONS'],
        message: 'CLASSIFIER_PERSONS muss gültiges JSON mit Identitäten enthalten.',
      });
    }
    for (const [key, expected] of [
      ['CLASSIFIER_ARCHIVE_MEMBERS', 'array'],
      ['CLASSIFIER_ALIASES', 'object'],
    ] as const) {
      try {
        const parsed: unknown = JSON.parse(value[key]);
        if (
          expected === 'array' &&
          (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string'))
        )
          throw new Error('Ungültiges Format');
        if (
          expected === 'object' &&
          (typeof parsed !== 'object' ||
            parsed === null ||
            Array.isArray(parsed) ||
            Object.entries(parsed).some(([a, b]) => !a || typeof b !== 'string'))
        )
          throw new Error('Ungültiges Format');
      } catch {
        context.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} muss gültiges JSON im erwarteten Format enthalten.`,
        });
      }
    }
  });

const parsedConfig = envSchema.parse(process.env);
export const config = {
  ...parsedConfig,
  KI_API_KEY: effectiveAiKey(parsedConfig),
};
export type AppConfig = typeof config;
