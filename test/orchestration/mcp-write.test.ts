import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createOrchestrationWriteTools } from '../../src/orchestration/mcp-write.js';
import { getJob } from '../../src/orchestration/store.js';
import { openDatabase } from '../../src/security/database.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function database(): Promise<Database.Database> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-mcp-write-'));
  directories.push(directory);
  const db = await openDatabase(directory);
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)').run(
    'admin',
    'Admin',
    1,
    now,
  );
  db.prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, 0, ?)').run(
    'user',
    'Mitglied',
    now,
  );
  return db;
}

const input = {
  quellart: 'datei' as const,
  quellkennung: 'nas',
  objektkennung: 'eingang/beleg.txt',
  profil: 'datei' as const,
  zweck: 'eingang' as const,
  strategie: 'nur-klassifizieren' as const,
};

describe('Schreibende MCP-Werkzeuge', () => {
  it('legt Aufträge standardmäßig als Trockenlauf an', async () => {
    const db = await database();
    const tools = createOrchestrationWriteTools(db, 'admin');
    const result = tools.auftrag_anlegen(input);
    expect('id' in result).toBe(true);
    if (!('id' in result)) return;
    expect(getJob(db, result.id)?.dryRun).toBe(true);
    expect(getJob(db, result.id)?.approvedBy).toBeNull();
  });

  it('verweigert Freigaben ohne Administratorrecht', async () => {
    const db = await database();
    const tools = createOrchestrationWriteTools(db, 'user');
    const result = tools.auftrag_anlegen({ ...input, freigabe: true, trockenlauf: false });
    expect('fehler' in result && result.fehler).toContain('Administratoren');
  });

  it('erlaubt Freigaben nur mit Administratorrecht', async () => {
    const db = await database();
    const tools = createOrchestrationWriteTools(db, 'admin');
    const result = tools.auftrag_anlegen({ ...input, freigabe: true, trockenlauf: false });
    if (!('id' in result)) throw new Error('Auftrag nicht angelegt');
    expect(getJob(db, result.id)?.approvedBy).toBe('admin');
    expect(tools.auftrag_pausieren(result.id).geaendert).toBe(true);
    expect(tools.auftrag_fortsetzen(result.id).geaendert).toBe(true);
    expect(tools.auftrag_abbrechen(result.id).geaendert).toBe(true);
  });
});
