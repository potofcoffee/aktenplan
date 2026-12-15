import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_URL: z.string().url().default('http://localhost:8080'),
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  APP_SECRET: z.string().min(32).default('development-only-secret-change-this-value'),
  DATA_DIR: z.string().default('/var/lib/aktenplan'),
  AKTENPLAN_REPOSITORY: z
    .union([z.literal(''), z.string().regex(/^git@github\.com:[^/]+\/[^/]+(?:\.git)?$/)])
    .default(''),
  AKTENPLAN_REPOSITORY_ID: z.union([z.literal(''), z.string().regex(/^[^/]+\/[^/]+$/)]).default(''),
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
});

export const config = envSchema.parse(process.env);
export type AppConfig = typeof config;
