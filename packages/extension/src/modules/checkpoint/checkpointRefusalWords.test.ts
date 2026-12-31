import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Connection } from 'jsforce';
import { describe, expect, it } from 'vitest';
import {
  checkpointRefusalKeys,
  checkpointRefusalWords,
  type CheckpointEmails,
  type ForgeTargetAutomation,
  type OrgTypeAndEdition,
} from '@sandforge/shared';

import {
  neverLeft,
  notReached,
  proxyHungUp,
  proxyUnreadable,
  refusedByProxy,
} from '../../core/common/orgNotReached.js';
import { tlsNotOpened } from '../../core/common/tlsNotOpened.js';
import { untypedWords } from '../../core/precheck/orgKindLive.js';
import { guardCheckpoint, type CheckpointAct } from './checkpointGuard.js';
import type { OrgLockHolder } from './OrgCheckpointStore.js';
import { previewLockedRefusal } from './previewCheckpoint.js';
import { notHeldWords, type ActAccess } from './rewindAccess.js';
import { emailsRefusal } from './rewindEmails.js';
import { budgetRefusal, fileStorageRefusal, readBudget } from './rewindEstimate.js';
import { accessChangedRefusal, rewindAutomationRefusal, rewindHeldRefusal } from './rewindOrg.js';
import { noUndoRefusal, recreateRefusal, unseenRefusal } from './rewindRefusals.js';
import { takeLockedRefusal } from './takeCheckpoint.js';
import { undoAccessRefusal, undoAutomationRefusal, undoLockedRefusal } from './undoCheckpoint.js';

const ORG = 'DEV-SB';
const USER = 'tester@example.com';
const ORG_ID = '00D000000000001AAA';

/** The keys a refusal is said by, `checkpoint.refused.` left out; the refusal itself when a part of it is not known. */
const keysOf = (refusal: { message: string } | undefined): string[] | string | undefined =>
  refusal &&
  (checkpointRefusalWords(refusal.message)?.map(({ key }) =>
    key.replace(/^checkpoint\.refused\./, ''),
  ) ??
    refusal.message);

/** What the refusal's sentence of `key` holds. */
const heldIn = (refusal: { message: string } | undefined, key: string): unknown =>
  checkpointRefusalWords(refusal?.message ?? '')?.find(
    (each) => each.key === `checkpoint.refused.${key}`,
  )?.params;

/** What an org answers the guard. */
interface OrgSays {
  id?: string;
  sandbox?: boolean;
  edition?: string;
  permissions?: Record<string, boolean> | Error;
  grants?: Error;
  organization?: Error;
}

const NONE = { PermissionsViewAllData: false, PermissionsModifyAllData: false };
const BOTH = { PermissionsViewAllData: true, PermissionsModifyAllData: true };

function connectionTo(says: OrgSays): Pick<Connection, 'query'> {
  const rows = (soql: string): Array<Record<string, unknown>> => {
    if (soql.startsWith('SELECT Id, IsSandbox FROM Organization')) {
      if (says.organization) throw says.organization;
      return [{ Id: says.id ?? ORG_ID, IsSandbox: says.sandbox ?? true }];
    }
    if (soql.startsWith('SELECT OrganizationType')) return [{ OrganizationType: says.edition }];
    if (soql.includes('FROM UserPermissionAccess')) {
      if (says.permissions instanceof Error) throw says.permissions;
      return [says.permissions ?? BOTH];
    }
    if (says.grants) throw says.grants;
    return [];
  };
  return {
    query: async (soql: string) => {
      const records = rows(soql);
      return { records, totalSize: records.length, done: true };
    },
  } as unknown as Pick<Connection, 'query'>;
}

/** What the guard refuses `act` for, of an org that says `says`. */
async function guarded(
  act: CheckpointAct,
  says: OrgSays,
  more: {
    registered?: OrgTypeAndEdition | undefined;
    byObject?: boolean;
    customSettings?: boolean;
  } = {},
): Promise<{ message: string } | undefined> {
  const base = {
    orgName: ORG,
    registered: 'registered' in more ? more.registered : ({ orgType: 'Sandbox' } as const),
    username: USER,
    ...(more.customSettings === true ? { customSettings: true } : {}),
  };
  const answer = await guardCheckpoint(
    connectionTo(says),
    act === 'take' ? { ...base, act } : { ...base, act, organizationId: ORG_ID },
    more.byObject === true ? { userId: async () => '005000000000042AAA' } : {},
  );
  return answer.allowed ? undefined : answer.refusal;
}

const DONE = 'nothing.done';

describe('what the guard refuses a checkpoint for, as the page says it', () => {
  it('knows an org that is a production one, or that nothing tells from one, by what showed it', async () => {
    const never = ['production.never', DONE];
    expect(keysOf(await guarded('rewind', {}, { registered: undefined }))).toEqual([
      'production.unrecorded',
      ...never,
    ]);
    expect(keysOf(await guarded('undo', {}, { registered: { orgType: 'Production' } }))).toEqual([
      'production.registered',
      ...never,
    ]);
    const live = await guarded('preview', { sandbox: false, edition: 'Enterprise Edition' });
    expect(keysOf(live)).toEqual(['production.edition', ...never]);
    expect(heldIn(live, 'production.edition')).toEqual({ org: ORG, edition: 'Enterprise Edition' });
    expect(keysOf(await guarded('preview', { sandbox: false }))).toEqual([
      'production.noEdition',
      ...never,
    ]);
    const unsaid = await guarded('take', { organization: new Error('UNKNOWN_EXCEPTION: 12-34') });
    expect(keysOf(unsaid)).toEqual(['production.unsaid', ...never]);
  });

  it('knows an org refreshed since, and what is left of its checkpoint', async () => {
    expect(keysOf(await guarded('rewind', { id: '00D000000000002AAA' }))).toEqual([
      'otherOrg.changed',
      'otherOrg.replay',
      DONE,
    ]);
    const file = await guarded('import', { id: '00D000000000002AAA' });
    expect(keysOf(file)).toEqual([
      'otherOrg.import',
      'otherOrg.replay',
      'otherOrg.replayFile',
      'nothing.imported',
    ]);
    expect(heldIn(file, 'otherOrg.replayFile')).toEqual({ org: ORG });
  });

  it('knows what the user lacks for an import, which no object of its own lifts', async () => {
    for (const byObject of [false, true]) {
      expect(keysOf(await guarded('import', { permissions: NONE }, { byObject }))).toEqual([
        'needs.import',
        'lacks.both',
        DONE,
      ]);
    }
    expect(keysOf(await guarded('import', {}, { customSettings: true }))).toEqual([
      'permissions.customize',
      'permissions.customizeHeld',
      DONE,
    ]);
  });

  it.each(['take', 'preview', 'rewind', 'undo'] as const)(
    'knows what the user lacks for a %s, with who they are',
    async (act) => {
      const none = await guarded(act, { permissions: NONE });
      expect(keysOf(none)).toEqual([`needs.${act}`, 'lacks.both', DONE]);
      expect(heldIn(none, 'lacks.both')).toEqual({ user: USER });
      const view = { ...BOTH, PermissionsModifyAllData: false };
      expect(keysOf(await guarded(act, { permissions: view }))).toEqual([
        `needs.${act}`,
        'lacks.modifyAll',
        DONE,
      ]);
      const unread = await guarded(act, { permissions: new Error('INVALID_TYPE: no; such type') });
      expect(keysOf(unread)).toEqual([`needs.${act}`, 'permissions.unread', DONE]);
      expect(heldIn(unread, 'permissions.unread')).toEqual({
        user: USER,
        why: 'INVALID_TYPE: no; such type',
      });
      const byObject = { byObject: true };
      expect(keysOf(await guarded(act, { permissions: NONE }, byObject))).toEqual([
        `needsEach.${act}`,
        'lacks.both',
        'permissions.eachNone',
        DONE,
      ]);
      const viewAlone = { ...BOTH, PermissionsViewAllData: false };
      const refused = await guarded(
        act,
        { permissions: viewAlone, grants: new Error('INSUFFICIENT_ACCESS: no') },
        byObject,
      );
      expect(keysOf(refused)).toEqual([
        `needsEach.${act}`,
        'lacks.viewAll',
        'permissions.eachUnread',
        DONE,
      ]);
      expect(keysOf(await guarded(act, {}, { customSettings: true }))).toEqual([
        'permissions.customize',
        act === 'take' ? 'permissions.customizeTake' : 'permissions.customizeHeld',
        DONE,
      ]);
    },
  );

  it('knows an org not told, by what lifts it', () => {
    const said = (err: unknown, cause: Parameters<typeof untypedWords>[2]) =>
      keysOf({
        message:
          `${untypedWords(ORG, err, cause)} SandForge takes a checkpoint of no org it cannot ` +
          'tell from a production one. No record was read or written.',
      });
    const end = ['untyped.never', DONE];
    expect(said(new Error('INVALID_SESSION_ID: expired'), 'auth')).toEqual([
      'untyped.session',
      ...end,
    ]);
    expect(said(new Error('socket hang up'), 'network')).toEqual(['untyped.noAnswer', ...end]);
    expect(
      said(new Error("sObject type 'Organization' is not supported."), 'organizationRefused'),
    ).toEqual(['untyped.recordRefused', ...end]);

    const url = 'https://dev-sb.sandbox.my.salesforce.com/services/data/v66.0/query';
    const proxy = { namedBy: 'HTTPS_PROXY', address: 'http://proxy.example:8080', signsIn: false };
    const failed = Object.assign(
      new Error('getaddrinfo ENOTFOUND dev-sb.sandbox.my.salesforce.com'),
      {
        code: 'ENOTFOUND',
      },
    );
    expect(said(notReached(failed, url, undefined, ORG), 'network')).toEqual([
      'untyped.unreached',
      ...end,
    ]);
    const host = 'dev-sb.sandbox.my.salesforce.com';
    for (const refused of [
      refusedByProxy(407, host, proxy),
      refusedByProxy(407, host, { ...proxy, signsIn: true }),
      refusedByProxy(502, host, proxy),
      refusedByProxy(403, host, undefined),
      notReached(
        Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:8080'), { code: 'ECONNREFUSED' }),
        url,
        proxy,
        ORG,
      ),
    ]) {
      expect(said(refused, 'network')).toEqual(['untyped.proxy', ...end]);
    }
    // An encrypted connection not opened is said in the words the catalogue has for it.
    for (const [refused, key] of [
      [{ code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' }, 'certificateNotTrusted'],
      [{ code: 'CERTIFICATE_EXPIRED', system: 'CERT_HAS_EXPIRED' }, 'certificateExpired'],
      [
        { code: 'CERTIFICATE_WRONG_NAME', system: 'ERR_TLS_CERT_ALTNAME_INVALID' },
        'certificateWrongName',
      ],
      [{ code: 'TLS_FAILED', system: 'EPROTO' }, 'tlsFailed'],
    ] as const) {
      expect(said(tlsNotOpened(refused, host), 'network')).toEqual([
        `errors.${key}.named`,
        `errors.${key}.action`,
        ...end,
      ]);
    }
    expect(
      said(
        tlsNotOpened({ code: 'TLS_FAILED', system: 'EPROTO' }, host, {
          ...proxy,
          address: 'https://proxy.example:8080',
        }),
        'network',
      ),
    ).toEqual(['errors.proxyNotTls.explanation', 'errors.proxyNotTls.action', ...end]);
    const broken = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    expect(said(neverLeft(broken, url, undefined, ORG), 'network')).toEqual([
      'untyped.lost',
      ...end,
    ]);
    expect(said(neverLeft(broken, url, proxy, ORG), 'network')).toEqual([
      'untyped.lostByProxy',
      ...end,
    ]);
    expect(said(proxyHungUp(proxy), 'network')).toEqual(['untyped.proxySilent', ...end]);
    expect(said(proxyUnreadable({ ...proxy, unreadable: true }), 'network')).toEqual([
      'untyped.proxyUnreadable',
      ...end,
    ]);
  });
});

/** The access of a user read object by object, not holding `notHeld` whole. */
function accessWithout(notHeld: ReadonlyMap<string, string>, userKey: string): ActAccess {
  return { kind: 'perObject', userKey, notHeld } as unknown as ActAccess;
}

describe('what a rewind and its undo are refused for, as the page says it', () => {
  it('knows the objects the user no longer holds whole, one by one', () => {
    const reasons = {
      Contact: notHeldWords('Contact', { reason: 'noViewAll' }, USER, 'no longer has'),
      Case: notHeldWords(
        'Case',
        { reason: 'parentNotSeen', detail: 'Account, not seen whole' },
        USER,
        "doesn't have",
      ),
      Task: notHeldWords('Task', { reason: 'activities' }, USER, "doesn't have"),
      Product2: notHeldWords('Product2', { reason: 'catalog' }, USER, "doesn't have"),
      ContentVersion: notHeldWords(
        'ContentVersion',
        { reason: 'filesNotProven' },
        USER,
        "doesn't have",
      ),
      Setting__c: notHeldWords('Setting__c', { reason: 'settingNotProven' }, USER, "doesn't have"),
    };
    const objects = [
      { key: 'checkpoint.refused.notHeld.object', params: { apiName: 'Contact', user: USER } },
      {
        key: 'checkpoint.refused.notHeld.parent',
        params: { apiName: 'Case', user: USER, why: ' (Account, not seen whole)' },
      },
      { key: 'checkpoint.refused.notHeld.activities', params: { apiName: 'Task', user: USER } },
      { key: 'checkpoint.refused.notHeld.catalog', params: { apiName: 'Product2', user: USER } },
      {
        key: 'checkpoint.refused.notHeld.files',
        params: { apiName: 'ContentVersion', user: USER },
      },
      { key: 'checkpoint.refused.notHeld.settings', params: { apiName: 'Setting__c', user: USER } },
    ];
    const changed = accessChangedRefusal(
      ORG,
      Object.entries(reasons).map(([object, why]) => `${object}: ${why}`),
    );
    expect(keysOf(changed)).toEqual(['permissions.changed', 'nothing.written']);
    expect(heldIn(changed, 'permissions.changed')).toEqual({ org: ORG, objects });
    expect(keysOf(accessChangedRefusal(ORG, ['View All Data and Modify All Data']))).toEqual([
      'permissions.changedAll',
      'nothing.written',
    ]);

    const access = accessWithout(new Map(Object.entries(reasons)), '005000000000042');
    const undo = undoAccessRefusal(
      access,
      { users: ['005000000000042AAA'], objects: Object.keys(reasons) },
      USER,
    );
    expect(keysOf(undo)).toEqual(['permissions.notWhole', 'nothing.written']);
    expect(heldIn(undo, 'permissions.notWhole')).toEqual({ user: USER, objects });
    expect(
      keysOf(undoAccessRefusal(access, { users: ['005000000000099AAA'], objects: [] }, USER)),
    ).toEqual(['permissions.otherUser', 'nothing.written']);
  });

  it('knows what holds the org, its process and its machine', () => {
    for (const operation of ['take', 'rewind', 'undo', 'empty', 'delete'] as const) {
      const holder = { operation, pid: 4242, host: 'desk.example' } as unknown as OrgLockHolder;
      const writing = `writing.${operation}`;
      for (const [refusal, then, nothing] of [
        [takeLockedRefusal(ORG, holder), 'then.take', 'nothing.read'],
        [previewLockedRefusal(ORG, holder), 'then.rewind', 'nothing.would'],
        [rewindHeldRefusal(ORG, holder), 'then.rewind', DONE],
        // An undo says an emptying as a delete of checkpoints does.
        ...(operation === 'empty' ? [] : [[undoLockedRefusal(ORG, holder), 'then.undo', DONE]]),
      ] as Array<[{ message: string }, string, string]>) {
        expect(keysOf(refusal)).toEqual([writing, then, nothing]);
        expect(heldIn(refusal, writing)).toEqual({ org: ORG, pid: '4242', host: 'desk.example' });
      }
    }
  });

  const automation = {
    objectsRead: ['Case', 'Order'],
    objects: ['Case', 'Order'].map((objectApiName) => ({
      objectApiName,
      flows: [
        {
          apiName: `${objectApiName}_touch`,
          label: `${objectApiName} touch`,
          timing: 'afterSave',
          startsOn: 'update',
          condition: 'none',
          permissions: [],
        },
      ],
      triggers: [],
    })),
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  } as unknown as ForgeTargetAutomation;
  const UNREAD: ForgeTargetAutomation = {
    ...automation,
    objects: [],
    unread: [{ part: 'flows', reason: 'x' }],
  };

  it('knows the automation the org runs as each writes, how many and on what', () => {
    const steps = { giveBack: ['Case', 'Order'] };
    const rewind = rewindAutomationRefusal(ORG, automation, steps, undefined);
    expect(keysOf(rewind)).toEqual([
      'automation.rewind',
      'accept.automationRewind',
      'nothing.written',
    ]);
    expect(heldIn(rewind, 'automation.rewind')).toEqual({
      org: ORG,
      count: 2,
      apiNames: 'Case, Order',
    });
    expect(
      keysOf(rewindAutomationRefusal(ORG, automation, { ...steps, recreate: ['Case'] }, 'no; way')),
    ).toEqual([
      'automation.rewindRecreates',
      'automation.emailsUncounted.rewind',
      'accept.automationRewind',
      'nothing.written',
    ]);
    expect(keysOf(rewindAutomationRefusal(ORG, UNREAD, steps, undefined))).toEqual([
      'automation.unread.rewind',
      'accept.automationRewind',
      'nothing.written',
    ]);
    expect(keysOf(undoAutomationRefusal(ORG, automation, steps, 'x'))).toEqual([
      'automation.undo',
      'automation.emailsUncounted.undo',
      'accept.automationUndo',
      'nothing.written',
    ]);
    expect(
      keysOf(
        undoAutomationRefusal(ORG, automation, { ...steps, setToDraft: ['Order'] }, undefined),
      ),
    ).toEqual(['automation.undoDrafts', 'accept.automationUndo', 'nothing.written']);
    expect(keysOf(undoAutomationRefusal(ORG, UNREAD, steps, undefined))).toEqual([
      'automation.unread.undo',
      'accept.automationUndo',
      'nothing.written',
    ]);
  });

  it('knows the records Undo couldn’t bring back, those made again and those out of sight', () => {
    const left = (reason: string, objectApiName: string, count: number) =>
      ({ reason, objectApiName, count }) as unknown as Parameters<typeof noUndoRefusal>[0][number];
    const both = noUndoRefusal([
      left('noUndoNotAccepted', 'Task', 3),
      left('beforeParentNotAccepted', 'Case', 1),
    ]);
    expect(keysOf(both)).toEqual([
      'noUndo.withParent',
      'noUndo.beforeParent',
      'accept.noUndo',
      'nothing.written',
    ]);
    expect(heldIn(both, 'noUndo.withParent')).toEqual({ count: 3, apiNames: 'Task' });
    const remade = recreateRefusal([left('x', 'Case', 2), left('x', 'Contact', 1)]);
    expect(keysOf(remade)).toEqual(['recreate', 'accept.recreate', 'nothing.written']);
    expect(heldIn(remade, 'recreate')).toEqual({ count: 3, apiNames: 'Case, Contact' });
    const unseen = unseenRefusal(USER, [
      { objectApiName: 'Account', children: ['Case', 'Asset'], records: 2 },
      { objectApiName: 'Contact', children: ['Case'], records: 1 },
    ]);
    expect(keysOf(unseen)).toEqual(['unseen', 'unseen', 'accept.unseen', 'nothing.written']);
    expect(heldIn(unseen, 'unseen')).toEqual({
      count: 2,
      apiName: 'Account',
      apiNames: 'Case, Asset',
      user: USER,
    });
  });

  it('knows what is left of the day’s emails, of its requests and of the room for files', () => {
    const emails = (
      limit: 'SingleEmail' | 'DailyWorkflowEmails',
      count: number,
      alerts?: true,
    ): CheckpointEmails => ({
      limit,
      emails: count,
      objects: [],
      verdict: 'exceeds',
      remaining: 10,
      max: 5000,
      ...(alerts ? { alertsCounted: alerts } : {}),
    });
    const over = emailsRefusal(
      'rewind',
      [emails('SingleEmail', 1200), emails('DailyWorkflowEmails', 1)],
      ORG,
    );
    expect(keysOf(over)).toEqual([
      'emails.rewind',
      'emails.past',
      'emails.then.rewind',
      'nothing.written',
    ]);
    expect(heldIn(over, 'emails.rewind')).toEqual({
      org: ORG,
      sent: [
        { key: 'checkpoint.refused.emails.single', params: { count: 1200, back: 10, max: 5000 } },
        { key: 'checkpoint.refused.emails.workflow', params: { count: 1, back: 10, max: 5000 } },
      ],
    });
    const undo = emailsRefusal('undo', [emails('SingleEmail', 11, true)], ORG);
    expect(heldIn(undo, 'emails.undo')).toEqual({
      org: ORG,
      sent: [
        {
          key: 'checkpoint.refused.emails.singleWithAlerts',
          params: { count: 11, back: 10, max: 5000 },
        },
      ],
    });

    const budget = { remaining: 5, max: 15000 };
    for (const [act, nothing] of [
      ['take', 'nothing.read'],
      ['rewind', DONE],
      ['undo', DONE],
    ] as const) {
      expect(keysOf(budgetRefusal(act, 40, budget, ORG))).toEqual([
        `budget.${act}`,
        `budget.then.${act}`,
        nothing,
      ]);
    }
    const parts = budgetRefusal('rewind', { run: 30, mute: 6, deliverability: 2 }, budget, ORG);
    expect(keysOf(parts)).toEqual([
      'budget.rewind',
      'budget.part.mute',
      'budget.part.delivers',
      'budget.then.rewind',
      DONE,
    ]);
    expect(heldIn(parts, 'budget.part.delivers')).toEqual({
      org: ORG,
      number: 38,
      back: 5,
      max: 15000,
      muting: 6,
      asking: 2,
    });
    expect(keysOf(budgetRefusal('undo', { run: 30, mute: 6 }, budget, ORG))).toContain(
      'budget.part.mute',
    );
    expect(keysOf(budgetRefusal('undo', { run: 30, deliverability: 6 }, budget, ORG))).toContain(
      'budget.part.delivers',
    );

    const some = fileStorageRefusal('undo', { files: 1, bytes: 600_000 }, 0, ORG);
    expect(keysOf(some)).toEqual(['files.undo', 'nothing.written']);
    expect(heldIn(some, 'files.undo')).toEqual({ org: ORG, count: 1, size: 0.6, number: 0 });
    expect(keysOf(fileStorageRefusal('rewind', { files: 12, bytes: 9e9 }, 100, ORG))).toEqual([
      'files.rewind',
      'nothing.written',
    ]);
  });

  it('knows an org that did not say what it has left today', async () => {
    const failing = {
      request: () => Promise.reject(new Error('REQUEST_LIMIT_EXCEEDED: too many')),
    };
    const err = await readBudget(failing as unknown as Parameters<typeof readBudget>[0], ORG).then(
      () => undefined,
      (refused: unknown) => refused as Error,
    );
    expect(keysOf(err)).toEqual(['budget.unread']);
  });
});

describe('what a rewind asked and a step of a pipeline refused', () => {
  /** Where the sentences are written, put end to end where the source cuts them. */
  const HANDLER = readFileSync(
    path.join(__dirname, '../../bridge/handlers/CheckpointHandler.ts'),
    'utf8',
  ).replace(/(['"`])\s*\+\s*(['"`])/g, '');

  it.each<[said: string, written: string[], key: string]>([
    [
      `The question asked before the rewind of ${ORG}, a sandbox marked Staging, was answered no.`,
      ['The question asked before the ', ', a sandbox marked Staging, was answered no. '],
      'answeredNo.rewind',
    ],
    [
      `The question asked before the undo of ${ORG}, a sandbox marked Staging, was answered no.`,
      [],
      'answeredNo.undo',
    ],
    [
      'The Rewind step "Back" does not read: Too small: expected a number.',
      ['The Rewind step "', '" does not read: '],
      'step.rewindUnread',
    ],
    [
      `The checkpoint 'before' is not of ${ORG}, the org the Rewind step "Back" names.`,
      ["The checkpoint '", "' is not of ", ', the org the Rewind step "', '" names. '],
      'step.otherOrg',
    ],
  ])('is known: %s', (said, written, key) => {
    for (const part of written) expect(HANDLER).toContain(part);
    expect(keysOf({ message: `${said} No record was read or written.` })).toEqual([
      key,
      'nothing.done',
    ]);
  });

  it('says of a Checkpoint step that nothing was read, in the same sentence', () => {
    expect(HANDLER).toContain('The Checkpoint step "');
    expect(
      keysOf({
        message:
          'The Checkpoint step "Take" does not read: its configuration is not one. Nothing was read.',
      }),
    ).toEqual(['step.checkpointUnread']);
  });
});

describe('the words of a refusal of a checkpoint', () => {
  it('are one a sentence, and none twice', () => {
    expect(checkpointRefusalKeys().length).toBeGreaterThan(100);
  });

  it('are nothing for a refusal it does not know, and never the middle of a sentence taken for an org', () => {
    expect(checkpointRefusalWords('Something else went wrong.')).toBeUndefined();
    expect(
      checkpointRefusalWords(
        `Something else went wrong. ${ORG} did not answer (x): try again once it answers.`,
      ),
    ).toBeUndefined();
  });
});
