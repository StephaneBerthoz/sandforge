import { describe, expect, it } from 'vitest';
import type { ForgeVerificationObject } from '@sandforge/shared';
import { SeedRunVerifier } from '../seed/SeedRunVerifier.js';
import type { SyncRunKept } from '../sync/SyncRunCreations.js';
import { SyncRunVerifier } from '../sync/SyncRunVerifier.js';
import { emailsOwnTasks, namesATask } from './emailsOwnTasks.js';
import { RunVerifier, type SourceOrg, type VerifiedOrg } from './RunVerifier.js';

/** A fake id: the object's prefix, whose org it is of, then a counter. */
const idOf = (prefix: string, org: 'S' | 'T', n: number): string =>
  `${prefix}${org}${String(n).padStart(11, '0')}AAA`;
const s = (prefix: string, n: number): string => idOf(prefix, 'S', n);
const t = (prefix: string, n: number): string => idOf(prefix, 'T', n);

const RUN_USER = '005000000000001AAA';
const STARTED = '2026-10-01T09:59:00.000Z';
const DURING = '2026-10-01T09:59:40.000+0000';
const ENDED = '2026-10-01T10:00:00.000Z';
const NO_WAIT = { sleep: async () => undefined, now: () => new Date('2026-10-01T11:00:00.000Z') };

type Row = Record<string, unknown>;

const lookup = (name: string, ...referenceTo: string[]) => ({
  name,
  type: 'reference',
  createable: true,
  updateable: true,
  referenceTo,
});
const CREATED_BY = { name: 'CreatedById', type: 'reference', referenceTo: ['User'] };
const FIELDS: Record<string, Array<Record<string, unknown>>> = {
  Case: [CREATED_BY, { name: 'Subject', type: 'string' }],
  Contact: [CREATED_BY, { name: 'LastName', type: 'string' }],
  Task: [CREATED_BY, lookup('WhoId', 'Contact', 'Lead')],
  EmailMessage: [
    CREATED_BY,
    lookup('ParentId', 'Case'),
    lookup('RelatedToId', 'Account', 'Case', 'Opportunity'),
    lookup('ActivityId', 'Task'),
  ],
};

/**
 * An org that answers a verification's reads from its rows: by id, and the
 * relations of emails; it refuses those of `refused`.
 */
function org(tables: Record<string, Row[]>, refused: string[] = []): VerifiedOrg & SourceOrg {
  const answer = async (statement: string) => {
    const soql = statement.replace(/ AND IsDeleted = false$/, '');
    const count = /^SELECT COUNT\(\) FROM (\w+) /.exec(soql);
    if (count) return { totalSize: 0, records: [] };
    const read = /^SELECT (.+) FROM (\w+) WHERE (Id|EmailMessageId|ActivityId) IN \((.*)\)$/.exec(
      soql,
    );
    if (!read) throw new Error(`unexpected query: ${soql}`);
    const [, columns, object, by, list] = read;
    if (refused.includes(object)) {
      throw new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`);
    }
    const asked = new Set(list.split(', ').map((quoted) => quoted.slice(1, -1)));
    const records = (tables[object] ?? [])
      .filter((row) => asked.has(String(row[by])))
      .map((row) => Object.fromEntries(columns.split(', ').map((c) => [c, row[c] ?? null])));
    return { totalSize: records.length, records };
  };
  return {
    query: answer,
    queryAll: answer,
    describe: async (name) => {
      if (!FIELDS[name]) throw new Error(`INVALID_TYPE: ${name}`);
      return {
        name,
        label: name,
        fields: [{ name: 'Id', type: 'id' }, ...FIELDS[name]].map((field) => ({
          label: field.name,
          ...field,
        })),
      };
    },
    describeGlobal: async () => ({ sobjects: [] }),
    serverTime: async () => new Date().toISOString(),
  };
}

const ofTheRun = {
  CreatedById: RUN_USER,
  CreatedDate: DURING,
  LastModifiedById: RUN_USER,
  LastModifiedDate: DURING,
  SystemModstamp: DURING,
};

/**
 * A case, two contacts, and an email to both with a task each. In the source
 * the email names the first contact's task; in the target, `named`. `other`
 * is one more email of the target, tied to the same two.
 */
function emailToTwo({
  named = t('00T', 2) as string | null,
  email = {} as Row,
  tied = true,
  other = undefined as Row | undefined,
  refused = [] as string[],
} = {}) {
  const source = org({
    EmailMessage: [
      {
        Id: s('02s', 1),
        ParentId: s('500', 1),
        ActivityId: s('00T', 1),
        LastModifiedDate: '2026-09-01T08:00:00.000+0000',
        ...email,
      },
    ],
    Task: [1, 2].map((n) => ({ Id: s('00T', n), WhoId: s('003', n) })),
    Contact: [1, 2].map((n) => ({ Id: s('003', n) })),
    Case: [{ Id: s('500', 1) }],
  });
  const target = org(
    {
      EmailMessage: [
        { Id: t('02s', 1), ParentId: t('500', 1), ActivityId: named, ...ofTheRun, ...email },
        ...(other ? [{ Id: t('02s', 2), ParentId: t('500', 1), ...ofTheRun, ...other }] : []),
      ],
      EmailMessageRelation: tied
        ? [1, 2].map((n) => ({
            Id: t('0BZ', n),
            EmailMessageId: t('02s', 1),
            RelationId: t('003', n),
            RelationType: 'ToAddress',
          }))
        : [],
      Task: [
        ...[1, 2].map((n) => ({ Id: t('00T', n), WhoId: t('003', n), ...ofTheRun })),
        // Of somebody the email was not sent to.
        { Id: t('00T', 9), WhoId: t('003', 9), ...ofTheRun },
      ],
      Contact: [1, 2].map((n) => ({ Id: t('003', n), ...ofTheRun })),
      Case: [{ Id: t('500', 1), ...ofTheRun }],
    },
    refused,
  );
  return { source, target };
}

const CREATED = [
  { objectApiName: 'Case', ids: [t('500', 1)] },
  { objectApiName: 'Contact', ids: [t('003', 1), t('003', 2)] },
  { objectApiName: 'Task', ids: [t('00T', 1), t('00T', 2), t('00T', 9)] },
  { objectApiName: 'EmailMessage', ids: [t('02s', 1)] },
];
const COPIES = Object.fromEntries(
  [
    ['500', 1],
    ['003', 1],
    ['003', 2],
    ['00T', 1],
    ['00T', 2],
    ['02s', 1],
  ].map(([prefix, n]) => [s(String(prefix), Number(n)), t(String(prefix), Number(n))]),
);

/** The run's file, as a Sync or a Seed keeps it. */
const kept: SyncRunKept = {
  runId: 'run-1',
  configId: 'config',
  configName: 'config',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  startedAt: STARTED,
  firstWrittenAt: STARTED,
  lastWriteAt: ENDED,
  runUserId: RUN_USER,
  end: { at: ENDED, status: 'success' },
  created: CREATED,
  copies: COPIES,
};

const emailsOf = (verification: { objects: ForgeVerificationObject[] }) =>
  verification.objects.find((object) => object.objectApiName === 'EmailMessage');

const verifyAClone = ({ source, target }: ReturnType<typeof emailToTwo>) =>
  new RunVerifier({ source, target }).verify(
    {
      records: CREATED,
      remapTable: COPIES,
      runStartedAt: new Date(STARTED),
      runEndedAt: new Date(ENDED),
    },
    NO_WAIT,
  );

describe('namesATask', () => {
  it('is the lookup an email names its task by, and no other', () => {
    expect(namesATask('EmailMessage', 'ActivityId')).toBe(true);
    expect(namesATask('EmailMessage', 'ParentId')).toBe(false);
    expect(namesATask('EventRelation', 'ActivityId')).toBe(false);
  });
});

describe('emailsOwnTasks', () => {
  const asked = (task: string | null, tied = true) =>
    emailsOwnTasks(emailToTwo({ tied }).target, [{ email: t('02s', 1), task }]);
  const email = t('02s', 1).slice(0, 15);

  it('says the task of either of its recipients is the email’s', async () => {
    for (const n of [1, 2]) {
      expect((await asked(t('00T', n))).nameTheirs).toEqual(new Set([email]));
    }
  });

  it('says so of no task of somebody else, and of none the target does not hold', async () => {
    for (const task of [t('00T', 9), s('00T', 1), null]) {
      const { tied, nameTheirs } = await asked(task);
      expect(nameTheirs.size).toBe(0);
      expect(tied).toEqual(new Set([email]));
    }
  });

  it('says so of no task another email names, whoever it is of', async () => {
    const of = (task: string) =>
      emailsOwnTasks(emailToTwo({ other: { ActivityId: task } }).target, [
        { email: t('02s', 1), task: t('00T', 2) },
      ]);
    expect((await of(t('00T', 2))).nameTheirs.size).toBe(0);
    expect((await of(t('00T', 1))).nameTheirs).toEqual(new Set([email]));
  });

  it('says nothing of an email tied to nobody', async () => {
    const { tied, nameTheirs } = await asked(t('00T', 1), false);
    expect([tied.size, nameTheirs.size]).toEqual([0, 0]);
  });
});

describe('the task an email names, once Salesforce chose another of its recipients’', () => {
  it('is right in the verification of a clone', async () => {
    const verification = await verifyAClone(emailToTwo());
    expect(emailsOf(verification)).toMatchObject({ linksChecked: 2, linksBroken: 0 });
    expect(emailsOf(verification)?.linksSetByAutomation ?? 0).toBe(0);
    expect(verification.verdict).toBe('verified');
  });

  it('is right in the verification of a Sync', async () => {
    const { source, target } = emailToTwo();
    const verification = await new SyncRunVerifier({ source, target }).verify(
      { run: kept },
      NO_WAIT,
    );
    expect(emailsOf(verification)).toMatchObject({ linksChecked: 2, linksBroken: 0 });
    expect(verification.verdict).toBe('verified');
  });

  it('is right in the verification of a run of Seed, whichever task the run kept as its own', async () => {
    const { target } = emailToTwo();
    const verification = await new SeedRunVerifier({ target }).verify(
      {
        run: {
          ...kept,
          created: CREATED.map((object) =>
            object.objectApiName === 'Task' ? { ...object, ids: [t('00T', 1)] } : object,
          ),
        },
      },
      NO_WAIT,
    );
    expect(emailsOf(verification)).toMatchObject({ linksBroken: 0 });
    expect(emailsOf(verification)?.linksSetByAutomation ?? 0).toBe(0);
    expect(verification.verdict).toBe('verified');
  });

  it('is named all the same when it is a task of somebody else, or one the target does not hold', async () => {
    for (const named of [t('00T', 9), s('00T', 1)]) {
      const verification = await verifyAClone(emailToTwo({ named }));
      expect(emailsOf(verification)?.brokenLinks).toEqual([
        { recordId: t('02s', 1), field: 'ActivityId', expected: t('00T', 1), found: named },
      ]);
      expect(verification.verdict).toBe('partial');
    }
  });

  it('is compared with the source’s for an email on a case tied to nobody: the run sent it', async () => {
    const verification = await verifyAClone(emailToTwo({ tied: false }));
    expect(emailsOf(verification)).toMatchObject({ linksChecked: 2, linksBroken: 1 });
    const none = await verifyAClone(emailToTwo({ tied: false, named: null }));
    expect(emailsOf(none)).toMatchObject({ linksChecked: 2, linksBroken: 1 });
  });

  it('is not compared for an email that is not on a case, nor where Salesforce left a tied one without: the run sent none', async () => {
    const notOnACase = await verifyAClone(emailToTwo({ named: null, email: { ParentId: null } }));
    expect(emailsOf(notOnACase)).toMatchObject({ linksChecked: 0, linksBroken: 0 });
    const leftWithout = await verifyAClone(emailToTwo({ named: null }));
    expect(emailsOf(leftWithout)).toMatchObject({ linksChecked: 1, linksBroken: 0 });
  });

  it('is said neither right nor wrong where whom the email is tied to cannot be read, with why', async () => {
    const verification = await verifyAClone(emailToTwo({ refused: ['EmailMessageRelation'] }));
    expect(emailsOf(verification)).toMatchObject({
      linksChecked: 1,
      linksBroken: 0,
      linksUnchecked: "INVALID_TYPE: sObject type 'EmailMessageRelation' is not supported.",
    });
    expect(verification.verdict).toBe('partial');
  });
});
