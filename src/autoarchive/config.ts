import type { AppConfig } from '../config/env.js';
import type { AclZiel, AutoArchiveConfig } from './types.js';

function jsonRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function aclZiel(value: unknown): AclZiel | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  const readUsers = (): readonly { readonly userId: number; readonly permission: number }[] => {
    if (!Array.isArray(entry['users'])) return [];
    const result: { readonly userId: number; readonly permission: number }[] = [];
    for (const item of entry['users'] as unknown[]) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const candidate = item as Record<string, unknown>;
      const id = candidate['userId'];
      const permission = candidate['permission'];
      if (
        typeof id === 'number' &&
        Number.isSafeInteger(id) &&
        id > 0 &&
        typeof permission === 'number' &&
        Number.isSafeInteger(permission) &&
        permission > 0
      )
        result.push({ userId: id, permission });
    }
    return result;
  };
  const readGroups = (): readonly { readonly groupId: number; readonly permission: number }[] => {
    if (!Array.isArray(entry['groups'])) return [];
    const result: { readonly groupId: number; readonly permission: number }[] = [];
    for (const item of entry['groups'] as unknown[]) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const candidate = item as Record<string, unknown>;
      const id = candidate['groupId'];
      const permission = candidate['permission'];
      if (
        typeof id === 'number' &&
        Number.isSafeInteger(id) &&
        id > 0 &&
        typeof permission === 'number' &&
        Number.isSafeInteger(permission) &&
        permission > 0
      )
        result.push({ groupId: id, permission });
    }
    return result;
  };
  const owner =
    typeof entry['owner'] === 'number' && Number.isSafeInteger(entry['owner'])
      ? entry['owner']
      : undefined;
  return {
    ...(owner && owner > 0 ? { owner } : {}),
    users: readUsers(),
    groups: readGroups(),
  };
}

/**
 * Übersetzt die geschützte Umgebungskonfiguration in ein striktes Modell.
 * Eine leere ACL-Zuordnung bedeutet ausdrücklich: keine automatische Freigabe.
 */
export function autoArchiveConfig(config: AppConfig): AutoArchiveConfig {
  const mapping = jsonRecord(config.AUTOARCHIVE_ACL_ZUORDNUNG);
  const aclZuordnung: Record<string, AclZiel> = {};
  for (const [tag, value] of Object.entries(mapping)) {
    if (!/^ACL-[A-Za-z0-9_-]{1,60}$/u.test(tag)) continue;
    const ziel = aclZiel(value);
    if (ziel) aclZuordnung[tag] = ziel;
  }
  return {
    paperlessUrl: config.AUTOARCHIVE_PAPERLESS_URL,
    paperlessToken: config.AUTOARCHIVE_PAPERLESS_TOKEN,
    triggerTag: config.AUTOARCHIVE_TRIGGER_TAG,
    successTag: config.AUTOARCHIVE_SUCCESS_TAG,
    testTag: config.AUTOARCHIVE_TEST_TAG,
    reviewTag: config.AUTOARCHIVE_REVIEW_TAG,
    aclPruefenTag: config.AUTOARCHIVE_ACL_PRUEFEN_TAG,
    aclFreigabeTag: config.AUTOARCHIVE_ACL_FREIGABE_TAG,
    intervallSekunden: config.AUTOARCHIVE_INTERVALL_SEKUNDEN,
    maxParallel: config.AUTOARCHIVE_MAX_PARALLEL,
    maxVersuche: config.AUTOARCHIVE_MAX_VERSUCHE,
    backoffSekunden: config.AUTOARCHIVE_BACKOFF_SEKUNDEN,
    batchGroesse: config.AUTOARCHIVE_BATCH_GROESSE,
    trockenlauf: config.AUTOARCHIVE_TROCKENLAUF,
    selbstKlassifizieren: config.AUTOARCHIVE_SELBST_KLASSIFIZIEREN,
    aclZuordnung,
    testGruppe: config.AUTOARCHIVE_TEST_GRUPPE,
    aktenzeichenFeld: config.AUTOARCHIVE_AKTENZEICHEN_FELD,
  };
}
