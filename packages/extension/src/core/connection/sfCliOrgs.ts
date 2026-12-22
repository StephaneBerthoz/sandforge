import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CliOrgPresumedKind } from '@sandforge/shared';
import { isScratchHost, myDomainHostOf, sandboxMyDomainOf } from '../../modules/audit/orgHost.js';

/**
 * A file of the CLI's folder that holds one authorization: named after its
 * username, `<username>.json`. The folder also holds `alias.json`,
 * `key.json`, `sfdx-config.json` and the CLI's own state files, none named
 * with an `@`.
 */
const AUTH_FILE = /^[^.][^@/\\]*@[^/\\]+\.json$/;

/** The CLI's file of aliases: `{ "orgs": { "<alias>": "<username>" } }`. */
const ALIAS_FILE = 'alias.json';

/** The host a sandbox signs in on, whatever its My Domain. */
const SANDBOX_LOGIN_HOST = 'test.salesforce.com';

/**
 * The labels a Developer Edition's host carries between its name and
 * `my.salesforce.com` with enhanced domains: `develop`, and `trailblaze` for
 * a Trailhead Playground, which is one.
 */
const DEVELOPER_HOST_LABELS = new Set(['develop', 'trailblaze']);

/** One org the Salesforce CLI holds an authorization for, as read from its files. */
export interface CliOrgOnFile {
  orgId: string;
  /** The user an import signs in as: the one the CLI gives an alias to, if any. */
  username: string;
  alias?: string;
  /** The host of the org's instance, lower-cased, bare: '' when the file names none. */
  host: string;
  presumed: CliOrgPresumedKind;
  /**
   * Set when a file of the org says it is a Dev Hub (`isDevHub`), which the
   * CLI writes at the sign-in: a Developer Edition that holds the
   * developer's own work, never one to fill with demo data.
   */
  devHub?: true;
  /** When the CLI last wrote the file, in epoch milliseconds. */
  writtenAt: number;
}

/** What one authorization file says, the fields read here and no other. */
interface AuthFileFields {
  orgId: string;
  username: string;
  instanceUrl?: unknown;
  loginUrl?: unknown;
  isScratch?: unknown;
  isSandbox?: unknown;
  orgEdition?: unknown;
  devHubUsername?: unknown;
  expirationDate?: unknown;
  isDevHub?: unknown;
}

/**
 * How many orgs the Salesforce CLI holds an authorization for: the orgs an
 * import from the CLI looks at, before anything is imported. The import
 * itself keeps those the CLI still has a session for, which only a call to
 * each org tells: a refresh token revoked or expired leaves its file in
 * place. So this is the most an import can bring in, and the launcher says
 * "up to" that many; it said "Import 3 orgs" for an import that brought in
 * two.
 *
 * Read from the CLI's own files (`~/.sfdx/<username>.json`) rather than by
 * running `sf org list`, which starts a Node process and calls every org it
 * holds: the launcher asks only while no org is registered, to say how many
 * orgs one click would bring in. A developer with `sf` set up for the
 * Salesforce Extensions had every org one click away, and the launcher only
 * said "No org connected".
 *
 * Counted once per org, however many usernames the CLI holds for it, as the
 * import keeps one; a scratch org past its expiration date is left out, the
 * import refusing it. Never throws: no folder, or a file that cannot be read,
 * counts as no org.
 *
 * @param homeDir - The user's home directory, which holds the CLI's `.sfdx` folder.
 * @param now - The time a scratch org's expiration date is compared with.
 */
export async function countCliOrgs(homeDir: string, now: number = Date.now()): Promise<number> {
  return (await listCliOrgs(homeDir, now)).length;
}

/**
 * The orgs the Salesforce CLI holds an authorization for, read from its files
 * as {@link countCliOrgs} counts them, newest written first: what an import
 * lists to choose from, and what the launcher compares with the orgs
 * SandForge holds. No process is started and no org is called.
 *
 * Of each file, only the org id, the username, the hosts and the fields that
 * say what the org is are kept; its tokens are never read out of it. One user
 * per org: the one the CLI gives an alias to, else the first by name. Never
 * throws: no folder, or a file that cannot be read, lists no org.
 *
 * @param homeDir - The user's home directory, which holds the CLI's `.sfdx` folder.
 * @param now - The time a scratch org's expiration date is compared with.
 */
export async function listCliOrgs(
  homeDir: string,
  now: number = Date.now(),
): Promise<CliOrgOnFile[]> {
  const folder = join(homeDir, '.sfdx');
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  const [aliases, files] = await Promise.all([
    aliasesOf(join(folder, ALIAS_FILE)),
    Promise.all(
      names
        .filter((name) => AUTH_FILE.test(name) && !name.endsWith('.partial.json'))
        .sort()
        .map((name) => authFileAt(join(folder, name), now)),
    ),
  ]);
  const byOrg = new Map<string, CliOrgOnFile>();
  for (const file of files) {
    if (!file) continue;
    const alias = aliases.get(file.fields.username);
    const kept = byOrg.get(file.fields.orgId);
    // The aliased user names the org; the first by name otherwise.
    // A Dev Hub is one whatever user of it the CLI signed in as.
    const devHub = file.fields.isDevHub === true || kept?.devHub === true;
    if (kept && (kept.alias !== undefined || alias === undefined)) {
      kept.writtenAt = Math.max(kept.writtenAt, file.writtenAt);
      if (devHub) kept.devHub = true;
      continue;
    }
    byOrg.set(file.fields.orgId, {
      orgId: file.fields.orgId,
      username: file.fields.username,
      ...(alias !== undefined ? { alias } : {}),
      host: hostOf(file.fields.instanceUrl) ?? '',
      presumed: presumedKindOf(file.fields),
      ...(devHub ? { devHub: true as const } : {}),
      writtenAt: Math.max(file.writtenAt, kept?.writtenAt ?? 0),
    });
  }
  return [...byOrg.values()].sort(
    (a, b) => b.writtenAt - a.writtenAt || a.username.localeCompare(b.username),
  );
}

/**
 * What an org the CLI holds is taken for before it is asked: a scratch org, a
 * sandbox or a Developer Edition when its file or its host says so, else a
 * production org.
 *
 * The file says it once the CLI has read the org's own record (`isScratch`,
 * `isSandbox`, `orgEdition`); a scratch org's file names its Dev Hub and its
 * expiration date from its creation. A Developer Edition's host,
 * `<name>.develop.my.salesforce.com` or a Trailhead Playground's
 * `trailblaze`, names one when the file holds no edition: the CLI writes the
 * two flags and the edition at the sign-in, and an older file held the flags
 * alone, which took a Developer Edition for production. An org that answered
 * it is neither a sandbox nor a scratch org is otherwise taken at its word
 * whatever its host. Otherwise the host: `<name>.scratch.my.salesforce.com`,
 * a sandbox's `<domain>--<sandbox>` My Domain, or a sign-in at
 * `test.salesforce.com`, which only a sandbox's users pass. Any other host is
 * many orgs' or a production org's, and is taken for production: what it
 * presumes only ticks a box, and a production org is never ticked unasked.
 */
export function presumedKindOf(fields: Partial<AuthFileFields>): CliOrgPresumedKind {
  if (
    fields.isScratch === true ||
    nonEmpty(fields.devHubUsername) ||
    nonEmpty(fields.expirationDate)
  ) {
    return 'scratch';
  }
  if (fields.isSandbox === true) return 'sandbox';
  if (fields.orgEdition === 'Developer Edition') return 'developer';
  const host = myDomainHostOf(typeof fields.instanceUrl === 'string' ? fields.instanceUrl : '');
  const labels = host?.split('.') ?? [];
  const developerHost = labels.slice(1, -3).some((label) => DEVELOPER_HOST_LABELS.has(label));
  if (developerHost && !nonEmpty(fields.orgEdition)) return 'developer';
  if (fields.isSandbox === false && fields.isScratch === false) return 'production';
  if (isScratchHost(host)) return 'scratch';
  if (sandboxMyDomainOf(host) !== undefined) return 'sandbox';
  if (hostOf(fields.loginUrl) === SANDBOX_LOGIN_HOST) return 'sandbox';
  return 'production';
}

/** An org SandForge holds, as far as telling a CLI org is one of them goes. */
export interface RegisteredOrgKey {
  orgId?: unknown;
  username?: unknown;
}

/**
 * Whether an org of the CLI is one SandForge holds: the same Organization Id
 * (compared on the 15 characters both of its forms share), or the same
 * username in any case — a sandbox refreshed since keeps its users and gets a
 * new id, and is not an org to bring in again.
 *
 * @param registry - The orgs SandForge holds.
 */
export function registeredIn(
  registry: readonly RegisteredOrgKey[],
): (org: Pick<CliOrgOnFile, 'orgId' | 'username'>) => boolean {
  const ids = new Set<string>();
  const usernames = new Set<string>();
  for (const entry of registry) {
    if (typeof entry.orgId === 'string' && entry.orgId !== '') ids.add(entry.orgId.slice(0, 15));
    if (typeof entry.username === 'string' && entry.username !== '') {
      usernames.add(entry.username.toLowerCase());
    }
  }
  return (org) => ids.has(org.orgId.slice(0, 15)) || usernames.has(org.username.toLowerCase());
}

/** Whether a field holds something: a string that is not blank. */
function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** The lower-cased host of an https URL; undefined for anything else. */
function hostOf(url: unknown): string | undefined {
  if (typeof url !== 'string' || url === '') return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** A day, as a scratch org's date-only expiration lives through the whole of it. */
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether an authorization file is of a scratch org past its date: its
 * `expirationDate`, the day its Dev Hub gave it, or else, for a file the CLI
 * marked a scratch org, the `trailExpirationDate` it read of the org itself —
 * the date the CLI goes by too. A scratch org signed in to without its Dev Hub
 * holds that one alone, and was offered after it had gone.
 */
function scratchExpired(file: Record<string, unknown>, now: number): boolean {
  const { expirationDate, trailExpirationDate, isScratch } = file;
  const date =
    typeof expirationDate === 'string'
      ? expirationDate
      : isScratch === true && typeof trailExpirationDate === 'string'
        ? trailExpirationDate
        : undefined;
  if (date === undefined) return false;
  const expires = Date.parse(date);
  if (!Number.isFinite(expires)) return false;
  // A day lives through the whole of it; an instant ends at it.
  return (/^\d{4}-\d{2}-\d{2}$/.test(date) ? expires + ONE_DAY_MS : expires) <= now;
}

/** The first alias the CLI gives each username; none when its file cannot be read. */
async function aliasesOf(path: string): Promise<Map<string, string>> {
  const aliases = new Map<string, string>();
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    const orgs = (parsed as { orgs?: unknown } | null)?.orgs;
    if (typeof orgs !== 'object' || orgs === null) return aliases;
    for (const [alias, username] of Object.entries(orgs)) {
      if (typeof username === 'string' && alias !== '' && !aliases.has(username)) {
        aliases.set(username, alias);
      }
    }
  } catch {
    // No alias file: every org goes by its username.
  }
  return aliases;
}

/**
 * The fields of one authorization file that say which org it is and what it
 * is, with when it was last written; undefined when it cannot be read, names
 * no org or user, or is of a scratch org past its date.
 */
async function authFileAt(
  path: string,
  now: number,
): Promise<{ fields: AuthFileFields; writtenAt: number } | undefined> {
  try {
    const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const file = parsed as Record<string, unknown>;
    const { orgId, username, expirationDate } = file;
    if (typeof orgId !== 'string' || orgId === '' || typeof username !== 'string') {
      return undefined;
    }
    if (scratchExpired(file, now)) return undefined;
    return {
      fields: {
        orgId,
        username,
        instanceUrl: file.instanceUrl,
        loginUrl: file.loginUrl,
        isScratch: file.isScratch,
        isSandbox: file.isSandbox,
        orgEdition: file.orgEdition,
        devHubUsername: file.devHubUsername,
        expirationDate,
        isDevHub: file.isDevHub,
      },
      writtenAt: info.mtimeMs,
    };
  } catch {
    return undefined;
  }
}
