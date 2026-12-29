import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import {
  referenceIdMappingFileName,
  SasReferenceIdMappingStore,
} from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { MEMORY_ORG_USER, orgStamp } from '../src/test/memoryRemovalOrg.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { commandOf, typedWord } from './invocation.js';
import { main } from './sandforge-frozen.js';
import { makeConn } from './sfSession.js';
import { EnvWorld } from './testing/envWorld.js';
import { freezeDataset, referenceIdOf } from './testing/frozenDataset.js';

/**
 * A load of the sas into the org after one killed during a call, through the
 * command line, the Load tab's own handler, the real sas and the memory org
 * of `testing/envWorld.ts`: the killed load's account went in, its call of
 * contacts went out and never answered, and the org holds them, in no file.
 * Run before the guard, a reload purged the account and loaded the dataset
 * again: the contacts were in the org twice.
 */

/** Thrown in place of `process.exit`, with its code. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;

let dir: string;
let config: string;
let sas: string;
let world: EnvWorld;
let stdout: string;
let stderr: string;

/** The command's step with `args`, `--config` and `--target TGT` given: how it ended. */
async function frozen(step: string, ...args: string[]): Promise<number> {
  stdout = '';
  stderr = '';
  process.exitCode = undefined;
  try {
    await main([
      'node',
      'sandforge-frozen.ts',
      step,
      '--config',
      config,
      '--target',
      'TGT',
      ...args,
    ]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    process.exitCode = err.code;
  }
  return Number(process.exitCode ?? DONE_EXIT);
}

/** The names of an object's records the org holds, sorted. */
const namesOf = (objectApiName: string): string[] =>
  world
    .records(objectApiName)
    .map((record) => String(record.Name ?? record.LastName))
    .sort();

/** The account ids the killed load created, as its journal names them, past those the org gives next. */
const ACCOUNTS = ['001000000000901KLD', '001000000000902KLD'];
/** The contacts its call of two created, whose ids never came back. */
const CONTACTS = ['003000000000901KLD', '003000000000902KLD'];

/**
 * The org and the sas as a load killed during its call of contacts left
 * them, ten minutes ago: its two accounts named by its journal, the call
 * said and never answered, and the call's two contacts in the org, created
 * by the load's user two seconds after the accounts.
 *
 * @param job - The Bulk API job the call was, which the journal then names.
 * @returns When the call went, as its journal says it.
 */
function killedDuringTheContacts(job?: string): string {
  const began = Date.now() - 600_000;
  const at = (ms: number): string => new Date(began + ms).toISOString();
  ACCOUNTS.forEach((Id, k) =>
    world.org.add(
      'Account',
      {
        Id,
        Name: `SFENV killed ${k + 1}`,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      },
      orgStamp(began + 1_000),
    ),
  );
  CONTACTS.forEach((Id, k) =>
    world.org.add(
      'Contact',
      {
        Id,
        LastName: `SFENV killed ${k + 1}`,
        AccountId: ACCOUNTS[k],
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      },
      orgStamp(began + 3_000),
    ),
  );
  mkdirSync(sas, { recursive: true });
  const file = join(
    sas,
    referenceIdMappingFileName(world.organizationId).replace(/\.json$/, `.load-${began}.ndjson`),
  );
  const lines = [
    { journal: { startedAt: at(0), pid: GONE, runUserId: MEMORY_ORG_USER } },
    { at: at(500), object: 'Account', sending: 2 },
    {
      at: at(1_500),
      object: 'Account',
      created: ACCOUNTS.map((id, k) => [referenceIdOf('Account', k + 1), id]),
    },
    { at: at(2_000), object: 'Contact', sending: 2, ...(job ? { job } : {}) },
  ];
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  return at(2_000);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-earlier-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
  const datasetDir = await freezeDataset(join(dir, 'dataset'), {
    accounts: 2,
    perAccount: 1,
    mark: 'again',
  });
  sas = join(dir, 'sas');
  config = join(dir, 'frozen.json');
  writeFileSync(
    config,
    JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [], sasDir: sas, datasetDir }),
  );
  world = new EnvWorld();
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitCalled(code);
  }) as never);
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += chunk;
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe('sandforge-frozen load, after a load of the sas killed during a call', () => {
  it('refuses a reload before anything is asked or written, naming the load, the call and the removal that settles it', async () => {
    const callAt = killedDuringTheContacts();

    expect(await frozen('load', '--reload', '--yes', '--json')).toBe(FAILED_EXIT);

    const answer = JSON.parse(stdout) as { refused?: { code: string; message: string } };
    expect(answer.refused?.code).toBe('FROZEN_EARLIER_LOAD_OPEN');
    const message = answer.refused?.message ?? '';
    expect(message).toMatch(
      new RegExp(
        `^An earlier load of this sas into TGT stopped during a call: the load of ${callAt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ` +
          `stopped during a call of 2 Contact row\\(s\\), sent at ${callAt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\. `,
      ),
    );
    expect(message).toContain('Nothing was written.');
    expect(message).toContain(
      `Run ${commandOf('frozen')} remove --config ${typedWord(config)} --target TGT --sweep-list: `,
    );
    expect(stderr).toContain(`refused (FROZEN_EARLIER_LOAD_OPEN): ${message}\n`);
    // Nothing purged, nothing loaded: the org as the killed load left it.
    expect(namesOf('Account')).toEqual(['SFENV killed 1', 'SFENV killed 2']);
    expect(namesOf('Contact')).toEqual(['SFENV killed 1', 'SFENV killed 2']);
  });

  it('lists the refusal in its dry run, with its code, as the load would meet it', async () => {
    killedDuringTheContacts();

    expect(await frozen('load', '--reload', '--dry-run', '--json')).toBe(FAILED_EXIT);

    const answer = JSON.parse(stdout) as { wouldBeRefusedCodes?: string[] };
    expect(answer.wouldBeRefusedCodes).toContain('FROZEN_EARLIER_LOAD_OPEN');
    expect(stderr).toContain('a load would be refused (FROZEN_EARLIER_LOAD_OPEN): An earlier load');
  });

  it('refuses a load added to the killed one as well: one more load would bury the call', async () => {
    killedDuringTheContacts();

    expect(await frozen('load', '--yes', '--json')).toBe(FAILED_EXIT);

    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'FROZEN_EARLIER_LOAD_OPEN' } });
    expect(namesOf('Contact')).toEqual(['SFENV killed 1', 'SFENV killed 2']);
  });

  it('names the sas the command was given in the removal it names', async () => {
    killedDuringTheContacts();

    expect(await frozen('load', '--reload', '--yes', '--sas-dir', sas)).toBe(FAILED_EXIT);

    expect(stdout + stderr).toContain(
      `remove --config ${typedWord(config)} --sas-dir ${typedWord(sas)} --target TGT --sweep-list`,
    );
  });
});

describe('sandforge-frozen load, after a load killed during a Bulk API job the org ended since', () => {
  const JOB = '750000000000001AAA';

  beforeEach(() => {
    const conn = makeConn({} as never);
    vi.mocked(makeConn).mockReturnValue({
      ...conn,
      bulk2: {
        job: () => ({
          check: async () => ({ state: 'JobComplete' }),
          getSuccessfulResults: async () =>
            CONTACTS.map((id) => ({ sf__Id: id, sf__Created: 'true' })),
        }),
      },
    } as never);
  });

  it('says a load that replaces none writes beside what the job created, and never that it takes it back', async () => {
    const callAt = killedDuringTheContacts(JOB);

    expect(await frozen('load', '--yes')).toBe(DONE_EXIT);

    expect(stderr + stdout).toContain(
      `  Bulk API job ${JOB} (Contact): it ended in TGT with 2 record(s) created, now named with ` +
        `the load of ${callAt}: a removal of that load takes them back, and this load writes ` +
        'beside them\n',
    );
    // So it did: the killed load's contacts are in the org beside its own.
    expect(namesOf('Contact')).toEqual([
      'SFENV again 1',
      'SFENV again 2',
      'SFENV killed 1',
      'SFENV killed 2',
    ]);
  });

  it('says nothing of the kind of a reload, which takes them', async () => {
    killedDuringTheContacts(JOB);

    await frozen('load', '--reload', '--yes');

    expect(stderr + stdout).toContain(': a removal of that load takes them back\n');
    expect(stderr + stdout).not.toContain('writes beside them');
  });
});

describe('sandforge-frozen load, after a load a window still open ran, which named nothing but a call that broke', () => {
  /**
   * The journal of that load as its window closed it, the process of the window
   * running on, every date of it carried back by `minutes`.
   */
  async function endedInAnotherWindow(minutes: number): Promise<string> {
    const store = new SasReferenceIdMappingStore(sas, { orgId: world.organizationId });
    const journal = store.journal(new Date());
    await journal.sending('Account', 2);
    journal.broken('Account', 2);
    journal.created('Account', []);
    await journal.close();
    const file = join(sas, readdirSync(sas)[0]);
    const text = readFileSync(file, 'utf8').replace(
      /(?<=":")\d{4}-\d{2}-\d{2}T[\d:.]+Z(?=")/g,
      (date) => new Date(Date.parse(date) - minutes * 60_000).toISOString(),
    );
    writeFileSync(file, text.replace(`"pid":${process.pid}`, `"pid":${process.ppid}`));
    const at = /"at":"([^"]+)","object":"Account","broken":2/.exec(text)?.[1];
    return at ?? '';
  }

  it('names the call, settles it at the word its refusal gives, and then loads', async () => {
    const at = await endedInAnotherWindow(11);

    expect(await frozen('load', '--yes', '--json')).toBe(FAILED_EXIT);
    const { refused } = JSON.parse(stdout) as { refused?: { code: string; message: string } };
    expect(refused?.code).toBe('FROZEN_EARLIER_LOAD_OPEN');
    expect(refused?.message).not.toContain('under way elsewhere');
    expect(refused?.message).toContain(`--accept-unread-call Account@${at}`);

    expect(await frozen('remove', '--accept-unread-call', `Account@${at}`)).toBe(DONE_EXIT);

    expect(await frozen('load', '--yes')).toBe(DONE_EXIT);
    expect(namesOf('Account')).toHaveLength(2);
  });

  it('refuses that word while the org may still be writing the call, with the time to give it again', async () => {
    // Settled four minutes after it went, the call was named no more, the
    // load after it ran, and the org wrote the same accounts beside its own.
    const at = await endedInAnotherWindow(4);

    expect(await frozen('remove', '--accept-unread-call', `Account@${at}`, '--json')).toBe(
      FAILED_EXIT,
    );

    const { refused } = JSON.parse(stdout) as { refused?: { code: string; retryAt?: string } };
    expect(refused?.code).toBe('CALL_UNDERWAY');
    // Ten minutes after the call, by the org's clock, to a second or two.
    const early = Date.parse(at) + 10 * 60_000 - Date.parse(refused?.retryAt ?? '');
    expect(Math.abs(early)).toBeLessThan(5_000);
    expect(await frozen('load', '--yes')).toBe(FAILED_EXIT);
    expect(namesOf('Account')).toHaveLength(0);
  });
});
