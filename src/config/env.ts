import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_URL: z.string().url().default('http://localhost:8080'),
    APP_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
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
    CLASSIFIER_ENABLED: z.stringbool().default(false),
    CLASSIFIER_TOKEN: z.string().default(''),
    MISTRAL_API_KEY: z.string().default(''),
    CLASSIFIER_MODEL: z.string().min(1).max(100).default('mistral-small-latest'),
    CLASSIFIER_MAX_CANDIDATES: z.coerce.number().int().min(1).max(30).default(12),
    CLASSIFIER_ARCHIVE_MEMBERS: z.string().default('[]'),
    CLASSIFIER_ALIASES: z.string().default('{}'),
    CLASSIFIER_ARCHIVE_FAMILY: z.string().max(80).default(''),
    CLASSIFIER_PERSONS: z.string().default('[]'),
    CLASSIFIER_FAMILY_TAG: z.string().max(80).default('Person-Familie'),
    CLASSIFIER_TEMPERATURE: z.coerce.number().min(0).max(2).default(0),
  })
  .superRefine((value, context) => {
    if (!value.CLASSIFIER_ENABLED) return;
    if (value.CLASSIFIER_TOKEN.length < 32)
      context.addIssue({
        code: 'custom',
        path: ['CLASSIFIER_TOKEN'],
        message: 'CLASSIFIER_TOKEN muss mindestens 32 Zeichen lang sein.',
      });
    if (value.MISTRAL_API_KEY.length < 1)
      context.addIssue({
        code: 'custom',
        path: ['MISTRAL_API_KEY'],
        message: 'MISTRAL_API_KEY muss gesetzt sein.',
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

export const config = envSchema.parse(process.env);
export type AppConfig = typeof config;
