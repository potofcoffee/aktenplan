import { createHmac, timingSafeEqual } from 'node:crypto';
import { stringify } from 'yaml';
import type { PlanSnapshot } from '../data/types.js';

const EXPORT_PATH = '/aktenplan.yaml';

export function createSignedExportSignature(secret: string): string {
  return createHmac('sha256', secret)
    .update(`aktenplan-signed-export:v1:${EXPORT_PATH}`)
    .digest('hex');
}

export function verifySignedExportSignature(signature: unknown, secret: string): boolean {
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const actual = Buffer.from(signature, 'hex');
  const expected = Buffer.from(createSignedExportSignature(secret), 'hex');
  return timingSafeEqual(actual, expected);
}

export function serializeYamlExport(snapshot: PlanSnapshot): string {
  const aktenplaene: Record<string, Readonly<Record<string, unknown>>> = {};
  const register: Record<string, Readonly<Record<string, unknown>>> = {};
  for (const file of snapshot.sourceFiles) {
    const [directory, ...remainingPath] = file.path.split('/');
    const name = remainingPath.join('/');
    if (directory === 'aktenplaene') aktenplaene[name] = file.document;
    else if (directory === 'register') register[name] = file.document;
  }
  return stringify({
    datenstand: snapshot.commit,
    aktenplaene,
    register,
  });
}
