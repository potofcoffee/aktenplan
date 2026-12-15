import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { mkdir, access, readFile, writeFile, rename } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { AppConfig } from '../config/env.js';
import { loadSnapshot } from './loader.js';
import type { PlanSnapshot } from './types.js';

const exec = promisify(execFile);

export class DataRepository {
  readonly checkoutPath: string;
  private active: PlanSnapshot | null = null;

  constructor(private readonly config: AppConfig) {
    this.checkoutPath = path.join(config.DATA_DIR, 'repository');
  }

  get snapshot(): PlanSnapshot | null {
    return this.active;
  }

  async initialize(): Promise<void> {
    await mkdir(this.config.DATA_DIR, { recursive: true, mode: 0o700 });
    try {
      await access(path.join(this.checkoutPath, '.git'), constants.R_OK);
    } catch {
      if (!this.config.AKTENPLAN_REPOSITORY) return;
      await mkdir(this.checkoutPath, { recursive: true, mode: 0o700 });
      await this.git(
        [
          'clone',
          '--no-checkout',
          '--single-branch',
          '--branch',
          this.config.AKTENPLAN_BRANCH,
          this.config.AKTENPLAN_REPOSITORY,
          this.checkoutPath,
        ],
        this.config.DATA_DIR,
      );
    }
    const validCommitPath = path.join(this.config.DATA_DIR, 'valid-commit');
    try {
      const validCommit = (await readFile(validCommitPath, 'utf8')).trim();
      if (/^[a-f0-9]{40,64}$/.test(validCommit)) {
        await this.git(['checkout', '--detach', '--force', validCommit]);
        this.active = await loadSnapshot(this.checkoutPath, validCommit);
      }
    } catch {
      // Erstinstallation oder unlesbarer Marker: Remote wird neu geprüft.
    }
    await this.synchronize();
  }

  async synchronize(): Promise<PlanSnapshot> {
    const remote = (await this.git(['remote', 'get-url', 'origin'])).stdout.trim();
    if (!this.sameRepository(remote, this.config.AKTENPLAN_REPOSITORY))
      throw new Error('Git-Remote stimmt nicht mit der Konfiguration überein.');
    await this.git(['fetch', '--no-tags', 'origin', this.config.AKTENPLAN_BRANCH]);
    const candidateCommit = (
      await this.git(['rev-parse', `origin/${this.config.AKTENPLAN_BRANCH}`])
    ).stdout.trim();
    await this.git(['checkout', '--detach', '--force', candidateCommit]);
    const snapshot = await loadSnapshot(this.checkoutPath, candidateCommit);
    const marker = path.join(this.config.DATA_DIR, 'valid-commit');
    const temporaryMarker = `${marker}.${process.pid}.tmp`;
    await writeFile(temporaryMarker, `${candidateCommit}\n`, { mode: 0o600 });
    await rename(temporaryMarker, marker);
    this.active = snapshot;
    return snapshot;
  }

  private sameRepository(remote: string, expected: string): boolean {
    const canonical = (value: string): string =>
      value
        .replace(/^git@github\.com:/, 'https://github.com/')
        .replace(/\.git$/, '')
        .replace(/\/$/, '')
        .toLowerCase();
    return canonical(remote) === canonical(expected);
  }

  private async git(
    args: string[],
    cwd = this.checkoutPath,
  ): Promise<{ stdout: string; stderr: string }> {
    const shellQuote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
    const keyFile = this.config.AKTENPLAN_SSH_KEY_FILE;
    const knownHosts = this.config.AKTENPLAN_KNOWN_HOSTS_FILE;
    const sshCommand = `ssh -i ${shellQuote(keyFile)} -o UserKnownHostsFile=${shellQuote(knownHosts)} -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes`;
    const result = await exec('git', args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: sshCommand },
      timeout: 120_000,
      maxBuffer: 2_000_000,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  }
}
