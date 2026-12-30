/**
 * A call no answer came for, whose window holds records its run's user made of
 * the same object and nothing ties to the run: the call's own, or a person's.
 * No sweep takes them, and nothing tells them apart. The listing sent the
 * person to delete them by hand, the word to the listing, and every removal
 * ended partial, for good. Played here to the end, for a Sync and a seed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { describeContacts } from '../src/test/describedContacts.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { SEED_RUNS_DIR } from '../src/modules/seed/SeedRunCreations.js';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { earlierRunOpenOf } from '../src/modules/sync/earlierRunOpen.js';
import { cliEarlierRuns } from './syncEarlierRuns.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async (): Promise<ForgeTargetAutomation> => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main as syncMain } from './sandforge-sync.js';
import { main as seedMain } from './sandforge-seed.js';

/** An org that lets the statements `timesOut` picks run past its time, as it answers one. */
class TimingOutOrg extends MemoryRemovalOrg {
  timesOut?: RegExp;

  protected override statementRefusal(_objectApiName: string, soql: string): Error | undefined {
    return this.timesOut?.test(soql)
      ? Object.assign(new Error('Your query request was running for too long.'), {
          errorCode: 'QUERY_TIMEOUT',
        })
      : undefined;
  }
}

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const A1 = fakeId('001', 1);
/** The twelve contacts of the call's window: more than a terminal names. */
const CONTACTS = Array.from({ length: 12 }, (_, n) => fakeId('003', n + 1));

for (const [command, main, folder, configId, source] of [
  ['sync', syncMain, SYNC_RUNS_DIR, 'cfg-1', 'SRC'],
  ['seed', seedMain, SEED_RUNS_DIR, 'sandforge-seed', 'TGT'],
] as const) {
  describe(`--accept-unread-call of ${command} --remove, of a call whose window holds what the call or a person made`, () => {
    let dir: string;
    let org: TimingOutOrg;
    let runFile: string;
    let stdout: string;
    let stderr: string;
    /** When the run wrote, eleven minutes ago: the org can no longer be running its call. */
    const at = new Date(Date.now() - 11 * 60_000).toISOString();
    const plus = (ms: number): string => new Date(Date.parse(at) + ms).toISOString();
    const word = `Contact@${at}`;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), `sandforge-hand-work-${command}-`));
      vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
      org = new TimingOutOrg(
        { Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }] },
        { now: () => Date.now() },
      );
      vi.mocked(removalOrg).mockReturnValue(org);
      vi.mocked(makeConn).mockReturnValue({
        version: org.version,
        query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
            : soql.startsWith('SELECT OrganizationType')
              ? { records: [{ OrganizationType: 'Developer Edition' }] }
              : org.query(soql, options),
        ),
        queryMore: (url: string) => org.queryMore(url),
        request: (request: Parameters<MemoryRemovalOrg['request']>[0]) => org.request(request),
      } as unknown as Connection);
      describeContacts(org);
      // An account, then a call of three contacts that broke once out.
      const runs = join(dir, 'journal', folder);
      mkdirSync(runs, { recursive: true });
      const runId = `sandforge-${command}-hand-work`;
      runFile = join(runs, `${runId}.ndjson`);
      writeFileSync(
        runFile,
        [
          {
            run: {
              runId,
              configId,
              configName: configId,
              sourceOrgId: source,
              targetOrgId: 'TGT',
              targetOrganizationId: ORG_ID,
              startedAt: at,
              answersNameJobs: true,
              runUserId: MEMORY_ORG_USER,
            },
          },
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A1], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { end: { at: plus(2_000), status: 'partial' } },
        ]
          .map((line) => JSON.stringify(line))
          .join('\n') + '\n',
      );
      org.add('Account', { Id: A1, CreatedById: MEMORY_ORG_USER }, at);
      // Typed in the org by the run's user, a minute after its call.
      for (const [n, Id] of CONTACTS.entries()) {
        const row = { Id, Name: `Typed ${n + 1}`, CreatedById: MEMORY_ORG_USER };
        org.add('Contact', row, plus(60_000 + n * 1_000));
      }
      stdout = '';
      stderr = '';
      vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
        stdout += chunk;
        return true;
      }) as never);
      vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
        stderr += chunk;
        return true;
      }) as never);
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit ${code}`);
      }) as never);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    });

    /** The removal of the run given `args`, its exit code: 0 when it returns. */
    const remove = async (...args: string[]): Promise<number> => {
      stdout = '';
      stderr = '';
      try {
        await main(['node', 'sandforge.ts', '--remove', runFile, '--target', 'TGT', ...args]);
        return 0;
      } catch (err: unknown) {
        return Number(/exit (\d+)/.exec(String(err))?.[1] ?? -1);
      }
    };
    /** What the run's file says last. */
    const lastLine = (): unknown =>
      JSON.parse(readFileSync(runFile, 'utf8').trim().split('\n').at(-1) ?? '');
    /** The contacts the org holds now. */
    const contacts = (): unknown[] => org.all('Contact').map((row) => row.Id);

    it('names them, says to delete none of a person’s, and offers the word that settles the call', async () => {
      await remove('--sweep-list', '--json');

      expect(stderr).toContain(
        "12 Contact record(s) the run's user created in its window are still in the org — 12 the " +
          'call or a person made, which no sweep deletes, created from ',
      );
      expect(stderr).toContain(
        "at most 3 of them the call's; --sweep-list lists them: look at them in the org, and " +
          'delete there only what you know the call wrote; once you have, --accept-unread-call ' +
          `${word} of the removal of the run's file settles it at your word`,
      );
      expect(stderr).toContain(
        'what stays there is in no file, and no removal names the call again',
      );
      expect(stderr).not.toContain('delete by hand');
      // Past ten, a line each on the terminal, by name and Id.
      const lines = stderr.split('\n');
      const named = CONTACTS.map((id, n) => `      Typed ${n + 1} (${id})`);
      const first = lines.indexOf(named[0]);
      expect(lines[first - 1]).toBe('    Contact:');
      expect(lines.slice(first, first + named.length)).toEqual(named);
      // And under --json.
      const { listing, inFlightCall } = JSON.parse(stdout);
      expect(listing.handWork).toEqual([
        {
          objectApiName: 'Contact',
          count: 12,
          ofCalls: 3,
          records: CONTACTS.map((id, n) => ({ id, name: `Typed ${n + 1}` })),
        },
      ]);
      expect(inFlightCall).toMatchObject({ objectApiName: 'Contact', unchecked: 'handWork' });
      expect(org.deletes).toEqual([]);
    });

    it('is taken once they were looked at, and leaves them where they are', async () => {
      expect(await remove('--sweep', '--json')).toBe(3);
      expect(JSON.parse(stdout).inFlightCall).toMatchObject({ unchecked: 'handWork' });
      const before = contacts();
      expect(before).toEqual(CONTACTS);

      const code = await remove('--accept-unread-call', word, '--json');

      expect(stderr).not.toContain('UNREAD_CALL_READABLE');
      expect(stderr).toContain(
        `the call of 3 Contact row(s) ${word} is settled as you accepted (--accept-unread-call): ` +
          'its window holds records the call or a person made, which nothing tells apart; those ' +
          'still there stay in the org, in no file, and no removal names it again',
      );
      expect(JSON.parse(stdout).inFlightCall).toMatchObject({
        settled: true,
        by: 'accepted',
        unchecked: 'handWork',
      });
      expect(lastLine()).toMatchObject({
        callSettled: { object: 'Contact', at, by: 'accepted' },
      });
      expect(contacts()).toEqual(CONTACTS);
      expect([0, 3]).toContain(code);

      // Nothing is left open: no later removal names it, and none ends partial.
      await remove('--sweep-list', '--json');
      expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      expect(stderr).not.toContain('--accept-unread-call');
    });

    it('is refused for records tied to the run, which a sweep deletes, nothing written', async () => {
      org.edit('Contact', CONTACTS[0], { AccountId: A1 });
      const before = readFileSync(runFile, 'utf8');

      expect(await remove('--accept-unread-call', word, '--json')).toBe(1);

      expect(JSON.parse(stdout).refused.code).toBe('UNREAD_CALL_READABLE');
      expect(JSON.parse(stdout).refused.message).toContain(
        '1 tied to the run, which --sweep deletes',
      );
      expect(JSON.parse(stdout).refused.message).toContain('Nothing was deleted.');
      expect(readFileSync(runFile, 'utf8')).toBe(before);
      expect(org.deletes).toEqual([]);
    });

    it.each([
      [
        'its object can be neither counted nor read',
        /^SELECT (COUNT\(\)|Id,.*) FROM Contact WHERE Created/,
        { AccountId: A1 },
      ],
      ['its records cannot be read', /^SELECT Id,.* FROM Contact WHERE Created/, { AccountId: A1 }],
      ['a lookup of the run’s own records to them cannot be read', /\bMain_Contact__c IN\b/, {}],
    ])(
      'is refused, nothing written, while %s: some may be the run’s, as the same line says once the org answers',
      async (_, timesOut, tie) => {
        org.changeSchema('Account', [
          { name: 'Id', label: 'Id', type: 'id' },
          { name: 'CreatedById', label: 'Created by', type: 'reference', referenceTo: ['User'] },
          { name: 'CreatedDate', label: 'Created', type: 'datetime' },
          { name: 'Main_Contact__c', label: 'Main', type: 'reference', referenceTo: ['Contact'] },
        ]);
        // One contact of the window is the run's: under its account, or named by it.
        if ('AccountId' in tie) org.edit('Contact', CONTACTS[0], tie);
        else org.edit('Account', A1, { Main_Contact__c: CONTACTS[0] });
        const before = readFileSync(runFile, 'utf8');
        org.timesOut = timesOut;

        await remove('--sweep-list', '--json');
        expect(stderr).toContain('Your query request was running for too long.');
        expect(stderr).toContain('run the same command again');
        expect(stderr).not.toContain('--accept-unread-call');
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({ objectApiName: 'Contact' });
        expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('unchecked');

        expect(await remove('--accept-unread-call', word, '--json')).toBe(1);
        const refused = JSON.parse(stdout).refused as { code: string; message: string };
        expect(refused.code).toBe('UNREAD_CALL_READABLE');
        expect(refused.message).toContain('Your query request was running for too long.');
        expect(refused.message).toContain('run the same command again');
        expect(refused.message).toContain('Nothing was deleted.');
        expect(readFileSync(runFile, 'utf8')).toBe(before);

        org.timesOut = undefined;
        expect(await remove('--accept-unread-call', word, '--json')).toBe(1);
        expect(JSON.parse(stdout).refused.message).toContain(
          '1 tied to the run, which --sweep deletes',
        );
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(org.deletes).toEqual([]);
      },
    );

    it('is refused where the count of its object alone is cut: the records are read, and one is the run’s', async () => {
      org.edit('Contact', CONTACTS[0], { AccountId: A1 });
      const before = readFileSync(runFile, 'utf8');
      org.timesOut = /^SELECT COUNT\(\) FROM Contact\b/;

      expect(await remove('--accept-unread-call', word, '--json')).toBe(1);

      expect(JSON.parse(stdout).refused).toMatchObject({ code: 'UNREAD_CALL_READABLE' });
      expect(JSON.parse(stdout).refused.message).toContain(
        '1 tied to the run, which --sweep deletes',
      );
      expect(readFileSync(runFile, 'utf8')).toBe(before);
      expect(org.deletes).toEqual([]);
    });

    it('is refused for a call the org may still be running, with its time, whatever its window holds', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.parse(at) + 4 * 60_000);
      const before = readFileSync(runFile, 'utf8');

      expect(await remove('--accept-unread-call', word, '--json')).toBe(1);

      const { refused } = JSON.parse(stdout) as { refused: { code: string; retryAt: string } };
      expect(refused.code).toBe('CALL_UNDERWAY');
      expect(Math.abs(Date.parse(refused.retryAt) - Date.parse(at) - 600_000)).toBeLessThan(5_000);
      expect(readFileSync(runFile, 'utf8')).toBe(before);
    });

    it('is refused to a user without View All Data, who may see some of them alone', async () => {
      org.add('UserPermissionAccess', { Id: fakeId('0PU', 1), PermissionsViewAllData: false }, at);
      const before = readFileSync(runFile, 'utf8');

      expect(await remove('--accept-unread-call', word, '--json')).toBe(1);

      expect(JSON.parse(stdout).refused).toMatchObject({ code: 'UNREAD_CALL_READABLE' });
      expect(JSON.parse(stdout).refused.message).toContain(
        'a record of the call it cannot see may still be in the org. Run the same command as a ' +
          'user who has View All Data.',
      );
      expect(readFileSync(runFile, 'utf8')).toBe(before);
    });

    it('settles by its own look a call whose window holds nothing of it any more', async () => {
      for (const id of CONTACTS) org.trash('Contact', id);

      await remove('--accept-unread-call', word, '--json');

      expect(stderr).toContain('is settled: this listing looked at Contact through the call');
      expect(lastLine()).toMatchObject({ callSettled: { object: 'Contact', by: 'sweep-list' } });
    });

    describe('the preview of the removal, with --sweep', () => {
      /** The exit code of the preview of `--sweep`, or of what is given beside it. */
      const preview = async (...args: string[]): Promise<number> => {
        const before = process.exitCode;
        process.exitCode = undefined;
        const code = await remove('--preview', '--sweep', '--json', ...args);
        const ended = Number(process.exitCode ?? code);
        process.exitCode = before;
        return ended;
      };
      /** The preview's exit code, what it said of the call and the run's file as it was, then the same of the removal. */
      const both = async (...args: string[]) => {
        const file = readFileSync(runFile, 'utf8');
        const code = await preview(...args);
        const { inFlightCall: call, notes } = JSON.parse(stdout);
        const previewed = { code, call };
        const said = notes.join('\n');
        expect(readFileSync(runFile, 'utf8')).toBe(file);
        expect(org.deletes).toEqual([]);
        const removed = await remove('--sweep', '--json', ...args);
        return {
          previewed,
          said,
          removed: { code: removed, call: JSON.parse(stdout).inFlightCall },
        };
      };

      it('ends on 3, as the removal, for a call its sweep would leave named, and says why', async () => {
        const { previewed, said, removed } = await both();

        expect(removed).toMatchObject({ code: 3, call: { unchecked: 'handWork' } });
        expect(previewed).toMatchObject({
          code: 3,
          call: { objectApiName: 'Contact', rows: 3, unchecked: 'handWork' },
        });
        expect(said).toContain('the call of 3 Contact row(s) that broke once it was out stays');
        expect(said).toContain('12 the call or a person made, which no sweep deletes');
        expect(said).toContain(`--accept-unread-call ${word}`);
      });

      it('ends on 3 while the org may still be running the call, with the time to ask again', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.parse(at) + 4 * 60_000);

        const { previewed, said, removed } = await both();

        expect(removed).toMatchObject({ code: 3, call: { retryAt: expect.any(String) } });
        expect(previewed).toMatchObject({ code: 3, call: { retryAt: removed.call.retryAt } });
        expect(previewed.call).not.toHaveProperty('unchecked');
        expect(said).toContain('the org may still be running it');
      });

      it('ends on 0 when its sweep would leave nothing of the call, which it settles, writing no mark itself', async () => {
        // One contact of the call is the run's, which --sweep deletes.
        org.edit('Contact', CONTACTS[0], { AccountId: A1 });
        org.touch('Contact', CONTACTS[0], plus(60_000));
        for (const id of CONTACTS.slice(1)) org.trash('Contact', id);

        const { previewed, said, removed } = await both();

        expect(removed).toMatchObject({ code: 0, call: { settled: true, by: 'sweep' } });
        expect(previewed.code).toBe(0);
        expect(previewed.call).toMatchObject({ objectApiName: 'Contact', rows: 3 });
        for (const key of ['settled', 'unchecked', 'retryAt']) {
          expect(previewed.call).not.toHaveProperty(key);
        }
        expect(said).toContain(
          'the call of 3 Contact row(s) that broke once it was out would be settled',
        );
      });

      it('ends on 3 for what its sweep would keep, changed by someone since', async () => {
        org.edit('Contact', CONTACTS[0], { AccountId: A1 });
        for (const id of CONTACTS.slice(1)) org.trash('Contact', id);

        const { previewed, said, removed } = await both();

        expect(removed.code).toBe(3);
        expect(removed.call).not.toHaveProperty('settled');
        expect(previewed.code).toBe(3);
        expect(said).toContain('1 the sweep kept or the org refused');
      });

      it.each([
        ['stays, tied but late, its account kept for it', [], 3],
        ['goes along with its account', ['--include-changed'], 0],
        ['is deleted by the sweep', ['--sweep-late'], 0],
      ])('ends as the removal does where a contact of the call %s', async (_, args, code) => {
        // Sixty-five seconds after its account: late, and under it in cascade.
        const late = CONTACTS[5];
        org.edit('Contact', late, { AccountId: A1 });
        org.touch('Contact', late, plus(65_000));
        for (const id of CONTACTS) if (id !== late) org.trash('Contact', id);

        const { previewed, removed } = await both(...args);

        expect(contacts()).toEqual(code === 0 ? [] : [late]);
        expect(removed.code).toBe(code);
        expect(previewed.code).toBe(code);
      });

      it('ends on 0 for that one with --include-changed, whose sweep deletes it', async () => {
        org.edit('Contact', CONTACTS[0], { AccountId: A1 });
        for (const id of CONTACTS.slice(1)) org.trash('Contact', id);

        const { previewed, removed } = await both('--include-changed');

        expect(removed).toMatchObject({ code: 0, call: { settled: true } });
        expect(previewed.code).toBe(0);
      });
    });

    if (command === 'sync') {
      describe('of a run killed in an upsert whose every record it had named', () => {
        const HELD = fakeId('003', 90);
        /** Its file: the contact it writes over named as the call went, and no answer. */
        const upsertFile = (): void => {
          const [head] = readFileSync(runFile, 'utf8').split('\n');
          writeFileSync(
            runFile,
            [
              head,
              JSON.stringify({
                overwriting: { object: 'Contact', backup: 'sync-gone', ids: [HELD], at },
              }),
              JSON.stringify({ sending: { object: 'Contact', rows: 1, at, upsert: true } }),
            ].join('\n') + '\n',
          );
          for (const id of CONTACTS.slice(1)) org.trash('Contact', id);
          org.touch('Contact', CONTACTS[0], plus(2_000));
          // An earlier removal gave back, or found gone, all it wrote over.
          writeFileSync(
            runFile.replace(/ndjson$/, 'removal.json'),
            JSON.stringify({ version: 1, restoreLeft: [], restoredAt: plus(5 * 60_000) }),
          );
        };

        it('names the call once the contact is gone, until the word settles it', async () => {
          upsertFile();

          expect(await remove('--json')).toBe(3);
          expect(JSON.parse(stdout).inFlightCall).toMatchObject({ rows: 1, gone: 1 });
          expect(stderr).toContain(
            '1 of the records this call wrote over is gone: the org may have made it anew',
          );

          await remove('--sweep-list', '--json');
          expect(JSON.parse(stdout).inFlightCall).toMatchObject({ gone: 1, unchecked: 'handWork' });
          expect(stderr).toContain("1 Contact record(s) the run's user created in its window");

          expect(await remove('--accept-unread-call', word, '--json')).toBe(0);
          expect(lastLine()).toMatchObject({ callSettled: { object: 'Contact', by: 'accepted' } });
          expect(contacts()).toEqual([CONTACTS[0]]);
          expect(await remove('--json')).toBe(0);
          expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
        });

        it('takes the word, or settles by its list, as the first line said of the run', async () => {
          upsertFile();
          const file = readFileSync(runFile, 'utf8');
          expect(await remove('--accept-unread-call', word, '--json')).toBe(0);
          expect(lastLine()).toMatchObject({ callSettled: { by: 'accepted' } });

          writeFileSync(runFile, file);
          org.trash('Contact', CONTACTS[0]);
          await remove('--sweep-list', '--json');
          expect(JSON.parse(stdout).inFlightCall).toMatchObject({ gone: 1, settled: true });
          expect(await remove('--json')).toBe(0);
        });

        it('names none while the contact is there, and settles the call for good', async () => {
          upsertFile();
          org.add('Contact', { Id: HELD, Name: 'Held', CreatedById: fakeId('005', 9) }, plus(-9e6));

          expect(await remove('--json')).toBe(0);

          expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
          expect(lastLine()).toMatchObject({ callSettled: { object: 'Contact', by: 'found' } });
          // Deleted since, it says nothing of the call any more.
          org.trash('Contact', HELD);
          await remove('--sweep-list', '--json');
          expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
        });

        it('names the call while the org cannot say whether the contact is there, and keeps nothing of it', async () => {
          upsertFile();
          const file = readFileSync(runFile, 'utf8');
          org.timesOut = /^SELECT Id FROM Contact WHERE Id IN/;

          expect(await remove('--json')).toBe(3);

          expect(JSON.parse(stdout).inFlightCall).toMatchObject({ objectApiName: 'Contact' });
          expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('gone');
          expect(stderr).toContain('Your query request was running for too long.');
          expect(stderr).toContain('run the same command again');
          expect(readFileSync(runFile, 'utf8')).toBe(file);
        });
      });

      it('leaves the next run of the configuration refused until it is given, and says what settles it', async () => {
        const refused = async (): Promise<string | undefined> =>
          (
            await earlierRunOpenOf(
              cliEarlierRuns(nodeSyncRunCreations(join(dir, 'journal')), { id: ORG_ID }, 'TGT'),
              { id: 'cfg-1', sourceOrgId: 'SRC' },
              [{ objectApiName: 'Contact' }],
              new Map(),
            )
          ).refusal;
        expect(await refused()).toContain(
          'or it holds what the call or someone made, which you looked at, ',
        );
        expect(await refused()).toContain(`--accept-unread-call ${word}`);

        await remove('--accept-unread-call', word, '--json');

        expect(await refused()).toBeUndefined();
      });
    }
  });
}
