import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { MemoryRemovalOrg, orgStamp } from '../src/test/memoryRemovalOrg.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(async (alias: string) => ({ alias, username: 'test-user@example.com' })),
  makeConn: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { removalOrg, type RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import {
  clonePreviewLines,
  main,
  parseRemoveArgs,
  removalsPath,
  runKey,
  type CloneRemovalPreview,
} from './sandforge-clone.js';
import { PREVIEW_UNREAD } from './removal/previewWords.js';

/*
 * `--remove … --preview`: what a removal of a clone's run would do, said and
 * returned with nothing written — to the org, beside the summary, or to the
 * run's journal — and nothing asked. An environment's plan reads each forge
 * run it applied this way.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000002AAA';
const OTHER_ORG = '00D000000000003AAA';
const COLLEAGUE = fakeId('005', 2);
/** Source ids, and the target ids the run gave them. */
const SRC_ACCOUNT = fakeId('001', 1);
const SRC_CONTACTS = [fakeId('003', 1), fakeId('003', 2)];
const TGT_ACCOUNT = fakeId('001', 901);
const TGT_CONTACTS = [fakeId('003', 901), fakeId('003', 902)];

const argv = (...args: string[]): string[] => ['node', 'sandforge-clone.ts', ...args];

/** A clone ten minutes ago that wrote an account, then two contacts under it. */
function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const first = new Date(Date.now() - 11 * 60_000);
  const last = new Date(Date.now() - 10 * 60_000);
  return {
    tool: 'sandforge-clone',
    version: 1,
    source: 'SRC',
    target: 'TGT',
    targetOrgId: ORG_ID,
    objects: [
      { objectApiName: 'Account', where: "Name LIKE 'SFENV%'" },
      { objectApiName: 'Contact' },
    ],
    dryRun: false,
    elapsedMs: 60_000,
    finishedAt: last.toISOString(),
    result: {
      remapTable: {
        [SRC_ACCOUNT]: TGT_ACCOUNT,
        [SRC_CONTACTS[0] ?? '']: TGT_CONTACTS[0],
        [SRC_CONTACTS[1] ?? '']: TGT_CONTACTS[1],
      },
      existingSourceIds: [],
      updatedSourceIds: [],
      createdByObject: [
        { objectApiName: 'Account', sourceIds: [SRC_ACCOUNT] },
        { objectApiName: 'Contact', sourceIds: SRC_CONTACTS },
      ],
      writtenBetween: { first: first.toISOString(), last: last.toISOString() },
    },
    ...overrides,
  };
}

/** Stop at `process.exit`, with its code and what was written to stderr. */
function stubExit(): { code: () => number | undefined; stderr: () => string } {
  let code: number | undefined;
  let stderr = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error(`exit ${c}`);
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  return { code: () => code, stderr: () => stderr };
}

/** `org` with every write it could be asked for thrown, and counted. */
function readOnly(org: MemoryRemovalOrg) {
  const refused = (): never => {
    throw new Error('a preview wrote to the org');
  };
  const writes = { destroy: vi.fn(refused), bulkDestroy: vi.fn(refused), update: vi.fn(refused) };
  const session: RemovalOrg = {
    query: (soql) => org.query(soql),
    queryDeleted: (soql) => org.queryDeleted(soql),
    describe: (objectApiName) => org.describe(objectApiName),
    describeGlobal: () => org.describeGlobal(),
    serverTime: () => org.serverTime(),
    userId: () => org.userId(),
    ...writes,
  };
  return { session, writes };
}

/**
 * The target as the command reaches it: its Organization record, and nothing
 * it runs as records go — no flow, no trigger, every Tooling read empty.
 */
function targetConn(organization: { Id: string; IsSandbox: boolean; OrganizationType?: string }) {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  return {
    version: '62.0',
    query: vi.fn(async (soql: string) =>
      soql.includes(' FROM Organization ') ? page([organization]) : page([]),
    ),
    queryMore: vi.fn(async () => page([])),
    tooling: { query: vi.fn(async () => page([])), queryMore: vi.fn(async () => page([])) },
    request: vi.fn(async ({ body }: { body: string }) => ({
      compositeResponse: (
        JSON.parse(body) as { compositeRequest: Array<{ referenceId: string }> }
      ).compositeRequest.map((sub) => ({
        referenceId: sub.referenceId,
        httpStatusCode: 200,
        body: page([]),
      })),
    })),
  } as unknown as Connection;
}

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe('sandforge-clone --remove --preview: the command line', () => {
  it('reads --preview, and leaves it out of a removal’s line that does not give it', () => {
    expect(parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--preview'))).toEqual(
      expect.objectContaining({ preview: true }),
    );
    expect(parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT'))).not.toHaveProperty(
      'preview',
    );
  });

  it('refuses --dry-run on a removal, naming --preview, before any org is reached', async () => {
    const exit = stubExit();

    await expect(
      main(argv('--remove', 'run.json', '--target', 'TGT', '--dry-run')),
    ).rejects.toThrow('exit 2');

    expect(exit.stderr()).toContain('--remove does not take --dry-run');
    expect(exit.stderr()).toContain('--preview says what the removal would do, and writes nothing');
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('reads --sweep with --preview, and what it would take beside it: the preview lists the sweep and reads what fires on it', () => {
    expect(
      parseRemoveArgs(
        argv('--remove', 'run.json', '--target', 'TGT', '--preview', '--sweep', '--sweep-untied'),
      ),
    ).toEqual(expect.objectContaining({ preview: true, sweep: true, sweepUntied: true }));
  });

  it.each(['--sweep-list', '--audit'])(
    'refuses %s with --preview, which writes nothing',
    (flag) => {
      const exit = stubExit();
      const line = argv('--remove', 'run.json', '--target', 'TGT', '--preview', flag);
      if (flag === '--audit') line.push('audit.json');

      expect(() => parseRemoveArgs(line)).toThrow('exit 2');

      expect(exit.stderr()).toContain(`--preview writes nothing: give it without ${flag}`);
    },
  );
});

describe('sandforge-clone --remove --preview', () => {
  let dir: string;
  let file: string;
  let org: MemoryRemovalOrg;
  let stdout: string;

  beforeEach(() => {
    vi.mocked(loadOrg).mockClear();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-preview-'));
    file = join(dir, 'clone-summary.json');
    writeFileSync(file, JSON.stringify(summary()));
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
    });
    const at = orgStamp(Date.now() - 10 * 60_000 - 30_000);
    org.add('Account', { Id: TGT_ACCOUNT }, at);
    for (const id of TGT_CONTACTS) org.add('Contact', { Id: id, AccountId: TGT_ACCOUNT }, at);
    org.add('User', { Id: COLLEAGUE, Name: 'A colleague' }, at);
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue(targetConn({ Id: ORG_ID, IsSandbox: true }));
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('prints what a removal would do, per object, and writes nothing, to the org or beside the summary', async () => {
    const { session, writes } = readOnly(org);
    vi.mocked(removalOrg).mockReturnValue(session);
    // A colleague changed a contact since the run: a removal keeps it.
    org.edit('Contact', TGT_CONTACTS[1] ?? '', { LastName: 'Renamed' }, COLLEAGUE);

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({
      tool: 'sandforge-clone',
      version: 1,
      action: 'remove-preview',
      summary: file,
      target: 'TGT',
      targetOrgId: ORG_ID,
      includeChanged: false,
      refusals: [],
      preview: {
        planned: 3,
        objects: [
          expect.objectContaining({
            objectApiName: 'Contact',
            planned: 2,
            toDelete: 1,
            changedSince: 1,
            keptChanged: 1,
            changedBy: { [COLLEAGUE]: 1 },
          }),
          expect.objectContaining({ objectApiName: 'Account', planned: 1, toDelete: 1 }),
        ],
      },
    });
    expect((answer['notes'] as string[]).at(-1)).toBe(PREVIEW_UNREAD);
    expect(writes.destroy).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
    expect(org.all('Contact')).toHaveLength(2);
    expect(existsSync(removalsPath(file))).toBe(false);
  });

  // Run for real on a whole org: the removal said "3 record(s) the target
  // already held, which the run linked to or wrote over, stay", and its
  // preview, read first to know what it takes, said nothing of them.
  it('says the records the target already held stay, as the removal says it, in its lines and its notes', async () => {
    const HELD = fakeId('001', 2);
    const WRITTEN_OVER = fakeId('003', 3);
    const linked = summary();
    const result = linked['result'] as Record<string, unknown>;
    result['remapTable'] = {
      ...(result['remapTable'] as Record<string, string>),
      [HELD]: fakeId('001', 902),
      [WRITTEN_OVER]: fakeId('003', 903),
    };
    result['existingSourceIds'] = [HELD];
    result['updatedSourceIds'] = [WRITTEN_OVER];
    writeFileSync(file, JSON.stringify(linked));
    const stay = '2 record(s) the target already held, which the run linked to or wrote over, stay';

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as { notes: string[]; preview: CloneRemovalPreview };
    expect(answer.notes).toContain(stay);
    // Counted in a field of its own: a pipeline read the count out of a sentence.
    expect(answer.preview.alreadyHeld).toBe(2);

    const printed: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line);
    });
    await main(argv('--remove', file, '--target', 'TGT', '--preview'));

    expect(printed).toContain(stay);
  });

  it('ends its lines on the command that takes the run back, and on none when nothing is left', async () => {
    const printed: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line);
    });

    await main(argv('--remove', file, '--target', 'TGT', '--preview'));
    expect(printed.at(-2)).toBe('the same command without --preview runs the removal of the run');

    printed.length = 0;
    vi.mocked(makeConn).mockReturnValue(targetConn({ Id: ORG_ID, IsSandbox: false }));
    await main(argv('--remove', file, '--target', 'TGT', '--preview'));
    expect(printed.join('\n')).toContain('PRODUCTION_TARGET');
    expect(printed.join('\n')).not.toContain('without --preview');

    printed.length = 0;
    writeFileSync(
      file,
      JSON.stringify(
        summary({ result: { ...(summary()['result'] as object), createdByObject: [] } }),
      ),
    );
    await main(argv('--remove', file, '--target', 'TGT', '--preview'));
    expect(printed.join('\n')).not.toContain('without --preview');
  });

  describe('ends as the removal that follows it, its last line saying what stays and why', () => {
    /** Printed on the terminal by `line`, and the code it ended on. */
    async function ended(...line: string[]): Promise<{ code: number; last: string }> {
      const printed: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((said: string) => {
        printed.push(said);
      });
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit ${code}`);
      }) as never);
      process.exitCode = undefined;
      const thrown = await main(argv('--remove', file, '--target', 'TGT', ...line)).then(
        () => undefined,
        (err: unknown) => Number(/^exit (\d+)$/.exec((err as Error).message)?.[1]),
      );
      const code = thrown ?? Number(process.exitCode ?? 0);
      process.exitCode = undefined;
      return { code, last: printed.at(-1) ?? '' };
    }

    // Live, "toDelete 0, keptDependents 1, heldBy [Opportunity]" ended the
    // preview on 0, and the removal of the same line on 3.
    it('an account of the run an opportunity made since hangs from', async () => {
      org = new MemoryRemovalOrg({
        Account: [
          { childSObject: 'Contact', field: 'AccountId', cascadeDelete: false },
          { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
        ],
      });
      vi.mocked(removalOrg).mockReturnValue(org);
      const at = orgStamp(Date.now() - 10 * 60_000 - 30_000);
      org.add('Account', { Id: TGT_ACCOUNT }, at);
      for (const id of TGT_CONTACTS) org.add('Contact', { Id: id, AccountId: TGT_ACCOUNT }, at);
      org.add(
        'Opportunity',
        { Id: fakeId('006', 1), AccountId: TGT_ACCOUNT, CreatedById: COLLEAGUE },
        orgStamp(Date.now() - 60_000),
      );

      const preview = await ended('--preview');

      expect(preview).toEqual({
        code: 3,
        last:
          'a removal now would end partial, exit 3: 1 record(s) would stay (Account: 1 kept for ' +
          'records that stay (Opportunity))',
      });
      expect(org.all('Contact')).toHaveLength(2);
      expect((await ended()).code).toBe(preview.code);
      expect(org.all('Account')).toHaveLength(1);
    });

    it('a contact someone changed since, taken with --include-changed', async () => {
      org.edit('Contact', TGT_CONTACTS[1] ?? '', { LastName: 'Renamed' }, COLLEAGUE);

      const preview = await ended('--preview');
      const all = await ended('--preview', '--include-changed');

      expect(preview).toEqual({
        code: 3,
        last: expect.stringContaining('Contact: 1 kept, changed since the run'),
      });
      expect(all).toEqual({ code: 0, last: expect.stringMatching(/done in \d+ms$/) });
      expect((await ended()).code).toBe(preview.code);
    });

    it('records found neither in the org nor in its recycle bin', async () => {
      for (const id of TGT_CONTACTS) {
        org.trash('Contact', id);
        org.purge(id);
      }

      const preview = await ended('--preview');

      expect(preview).toEqual({
        code: 3,
        last: expect.stringContaining('2 record(s) would stay (Contact: 2 not visible)'),
      });
      expect((await ended()).code).toBe(preview.code);
    });

    it('nothing: both end on 0', async () => {
      const preview = await ended('--preview');

      expect(preview.code).toBe(0);
      expect(preview.last).not.toContain('would');
      expect((await ended()).code).toBe(0);
    });
  });

  it('counts the records changed since among those to delete with --include-changed', async () => {
    org.edit('Contact', TGT_CONTACTS[1] ?? '', { LastName: 'Renamed' }, COLLEAGUE);

    await main(
      argv('--remove', file, '--target', 'TGT', '--preview', '--include-changed', '--json'),
    );

    const answer = JSON.parse(stdout) as { preview: CloneRemovalPreview; includeChanged: boolean };
    expect(answer.includeChanged).toBe(true);
    expect(answer.preview.objects[0]).toMatchObject({ toDelete: 2, keptChanged: 0 });
  });

  it('reads again with --include-changed the duplicate record set an earlier removal kept, the run’s own records all gone', async () => {
    // Live, a set the target's Contact rule made of the run's contacts was
    // kept by the first removal as changed since the run, and left empty;
    // the second, with --include-changed, said nothing was left.
    const RUN_USER = fakeId('005', 3);
    const kept = summary();
    (kept['result'] as Record<string, unknown>)['runUserId'] = RUN_USER;
    writeFileSync(file, JSON.stringify(kept));
    const created = [
      { objectApiName: 'Contact', ids: TGT_CONTACTS },
      { objectApiName: 'Account', ids: [TGT_ACCOUNT] },
    ];
    writeFileSync(
      removalsPath(file),
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        run: runKey(created),
        removalStamps: {},
        removalSpans: [],
        removalLeft: [],
      }),
    );
    for (const { objectApiName, ids } of created) {
      for (const id of ids) org.trash(objectApiName, id, RUN_USER);
    }
    // Made as the run wrote, emptied and restamped by the first removal.
    const SET = fakeId('0GK', 1);
    org.add(
      'DuplicateRecordSet',
      { Id: SET, LastModifiedById: RUN_USER },
      orgStamp(Date.now() - 10 * 60_000 - 20_000),
    );
    org.touch('DuplicateRecordSet', SET, orgStamp(Date.now() - 60_000));

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));
    expect(JSON.parse(stdout)).toMatchObject({ preview: { planned: 0, objects: [] } });

    stdout = '';
    await main(
      argv('--remove', file, '--target', 'TGT', '--preview', '--include-changed', '--json'),
    );

    const answer = JSON.parse(stdout) as { preview: CloneRemovalPreview; notes: string[] };
    expect(answer.notes).toContain(
      "nothing left of the run's own records to delete: the duplicate record sets the target's " +
        'rules made of them are read again, and deleted though changed since the run',
    );
    expect(answer.preview.objects).toEqual([
      expect.objectContaining({ objectApiName: 'DuplicateRecordSet', planned: 1, toDelete: 1 }),
    ]);
    expect(answer.preview.planned).toBe(1);
    expect(org.all('DuplicateRecordSet')).toHaveLength(1);
  });

  it('plans the duplicate record sets its objects carry with the run’s records, as the removal plans them', async () => {
    // Live, the preview planned 2 629 records, then 129, where its objects,
    // the sets the target's duplicate rules made of the run's records among
    // them, came to 2 631 and 131, as the removal then planned them.
    const RUN_USER = fakeId('005', 3);
    const kept = summary();
    (kept['result'] as Record<string, unknown>)['runUserId'] = RUN_USER;
    writeFileSync(file, JSON.stringify(kept));
    const madeAt = orgStamp(Date.now() - 10 * 60_000 - 20_000);
    const SET = fakeId('0GK', 1);
    org.add('DuplicateRecordSet', { Id: SET, LastModifiedById: RUN_USER }, madeAt);
    TGT_CONTACTS.forEach((id, n) =>
      org.add(
        'DuplicateRecordItem',
        { Id: fakeId('0GL', n + 1), RecordId: id, DuplicateRecordSetId: SET },
        madeAt,
      ),
    );

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as { preview: CloneRemovalPreview };
    expect(answer.preview.objects).toContainEqual(
      expect.objectContaining({ objectApiName: 'DuplicateRecordSet', planned: 1, toDelete: 1 }),
    );
    expect(answer.preview.planned).toBe(4);
    expect(answer.preview.planned).toBe(
      answer.preview.objects.reduce((sum, object) => sum + object.planned, 0),
    );
  });

  it('says the records gone already, the recycle bin’s among them', async () => {
    org.trash('Contact', TGT_CONTACTS[0] ?? '', COLLEAGUE);

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as { preview: CloneRemovalPreview };
    expect(answer.preview.objects[0]).toMatchObject({ toDelete: 1, alreadyGone: 1 });
  });

  it('reads a production org and says the refusal a removal would meet there, deleting nothing', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { session, writes } = readOnly(org);
    vi.mocked(removalOrg).mockReturnValue(session);
    vi.mocked(makeConn).mockReturnValue(targetConn({ Id: ORG_ID, IsSandbox: false }));

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as { refusals: string[]; refusalCodes?: string[] };
    expect(answer.refusals).toEqual([expect.stringContaining('TGT is a production org')]);
    // Beside the words, the code a removal is refused with: the words alone,
    // a pipeline could not tell one refusal from another.
    expect(answer.refusalCodes).toEqual(['PRODUCTION_TARGET']);
    // On stderr too, where nothing said why it exited 1.
    expect(said.mock.calls.flat().join('\n')).toContain(
      'a removal would be refused (PRODUCTION_TARGET): TGT is a production org',
    );
    expect(writes.destroy).not.toHaveBeenCalled();
  });

  it('says a removal would stop for objects the user may not delete, unless --leave-undeletable', async () => {
    org.undeletable.add('Contact');

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));
    const refused = JSON.parse(stdout) as {
      refusals: string[];
      refusalCodes?: string[];
      preview: CloneRemovalPreview;
    };
    // As the removal of the same line ends; it ended on 0.
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    stdout = '';
    await main(
      argv('--remove', file, '--target', 'TGT', '--preview', '--leave-undeletable', '--json'),
    );
    const left = JSON.parse(stdout) as { refusals: string[]; refusalCodes?: string[] };

    expect(refused.refusals).toEqual([
      expect.stringContaining('may not delete the records of Contact (2 records)'),
    ]);
    expect(refused.refusalCodes).toEqual(['UNDELETABLE_NOT_LEFT']);
    expect(refused.preview.undeletable).toEqual([{ objectApiName: 'Contact', records: 2 }]);
    expect(left).toMatchObject({ refusals: [], refusalCodes: [] });
    // The removal deletes the rest, leaves those, and ends partial.
    expect(process.exitCode).toBe(3);
  });

  it('refuses an org that is not the one the run wrote to, exit 1, having read none of the run', async () => {
    const exit = stubExit();
    vi.mocked(makeConn).mockReturnValue(targetConn({ Id: OTHER_ORG, IsSandbox: true }));
    const queried = vi.spyOn(org, 'query');

    await expect(
      main(argv('--remove', file, '--target', 'TGT', '--preview', '--json')),
    ).rejects.toThrow('exit 1');

    expect(exit.stderr()).toContain(
      `refused (OTHER_ORG): TGT is not the org the run wrote to (${ORG_ID})`,
    );
    // Its code with --json, which a pipeline reads: the sentence alone, and stdout empty.
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-clone',
      action: 'remove-preview',
      refused: { code: 'OTHER_ORG' },
    });
    expect(queried).not.toHaveBeenCalled();
  });

  it('says a run that created nothing has nothing to remove, without reaching the org', async () => {
    writeFileSync(
      file,
      JSON.stringify(
        summary({ result: { ...(summary()['result'] as object), createdByObject: [] } }),
      ),
    );

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    const answer = JSON.parse(stdout) as { preview: CloneRemovalPreview; notes: string[] };
    expect(answer.preview).toEqual({ planned: 0, objects: [], userNames: {} });
    expect(answer.notes).toContain('The run created no record: there is nothing of it to delete.');
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('prints its lines without --json, the changed records with who changed them', () => {
    const lines = clonePreviewLines(
      {
        planned: 2,
        objects: [
          {
            objectApiName: 'Contact',
            planned: 2,
            toDelete: 1,
            alreadyGone: 0,
            changedSince: 1,
            keptChanged: 1,
            changedBy: { [COLLEAGUE]: 1 },
            undeletable: 0,
            notVisible: 0,
            unread: 0,
            reasons: [],
          },
        ],
        userNames: { [COLLEAGUE]: 'A colleague' },
      },
      [{ code: 'AUTOMATION_NOT_ACCEPTED', message: 'a refusal' }],
      ['a note'],
      false,
    );

    expect(lines).toEqual([
      'preview: what a removal would do; nothing was written',
      '  Contact: 1 to delete, 1 kept, changed since the run of 2',
      '      last changed by: A colleague 1',
      'a removal would be refused (AUTOMATION_NOT_ACCEPTED): a refusal',
      'a note',
    ]);
  });

  it('says what a removal would keep for records that stay, with what these are, and what would go along', () => {
    const read = {
      planned: 3,
      alreadyGone: 0,
      changedSince: 0,
      keptChanged: 0,
      changedBy: {},
      undeletable: 0,
      notVisible: 0,
      unread: 0,
      reasons: [],
    };
    const lines = clonePreviewLines(
      {
        planned: 6,
        objects: [
          {
            ...read,
            objectApiName: 'OrderItem',
            toDelete: 1,
            keptDependents: 2,
            heldBy: ['Order'],
          },
          {
            ...read,
            objectApiName: 'Account',
            toDelete: 3,
            cameAlong: { count: 2, objects: ['Task'] },
            tookAlong: { count: 1, objects: ['Contact'] },
          },
        ],
        userNames: {},
      },
      [],
      [],
      true,
    );

    expect(lines.slice(1)).toEqual([
      '  OrderItem: 1 to delete, 2 kept for records that stay (Order) of 3',
      '  Account: 3 to delete of 3',
      "      would also delete 1 record(s) that were not the run's, added or changed since it: Contact",
      '      would also delete 2 record(s) the run did not write that came with its records, made as it wrote: Task',
    ]);
  });
});
