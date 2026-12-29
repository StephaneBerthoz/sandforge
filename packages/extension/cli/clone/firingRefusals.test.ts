import { describe, expect, it, vi } from 'vitest';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { firingRefusalsOf, type FiringOfTheClone } from './firingRefusals.js';
import { runEmailsOf } from '../../src/modules/forge/targetDeliverability.js';
import type { RunWrites } from '../../src/modules/forge/writesOfTheRows.js';

/** A target whose flow emails each record created of the objects named. */
function emailing(...objects: string[]): ForgeTargetAutomation {
  return {
    objectsRead: objects,
    objects: objects.map((objectApiName) => ({
      objectApiName,
      flows: [
        {
          apiName: `${objectApiName}_Notice`,
          label: `${objectApiName} notice`,
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [],
          messages: [{ kind: 'email', name: 'Send', limit: 'SingleEmail' }],
        },
      ],
      triggers: [],
    })),
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 1,
  };
}

const INSERTS: RunWrites = (_objectApiName, write) => write === 'insert';

/** A clone of a lead into `automation`'s org, which delivers its emails; what its audit was told beside. */
async function cloneInto(
  automation: ForgeTargetAutomation,
  accepts: { automation?: boolean; emails?: boolean } = {},
) {
  const audit = { automationRead: vi.fn(), confirm: vi.fn() };
  const run: FiringOfTheClone = {
    target: 'TGT',
    automation,
    updated: [],
    writes: INSERTS,
    surely: (name) => name === 'Lead',
    emails: await runEmailsOf({
      read: automation,
      writes: INSERTS,
      readDeliverability: async () => ({ reading: { level: 'all' }, requests: 1 }),
      accepted: accepts.emails === true,
      target: 'TGT',
      run: 'clone',
    }),
    acceptAutomation: accepts.automation === true,
    mayMute: true,
    audit,
  };
  return { firing: firingRefusalsOf(run), audit };
}

const codes = (refusals: ReadonlyArray<{ code: string }>): string[] => refusals.map((r) => r.code);
/** The writes of rows that are of the objects named alone. */
const rowsOf =
  (...objects: string[]): RunWrites =>
  (name, write) =>
    write === 'insert' && objects.includes(name);

describe('firingRefusalsOf', () => {
  it('refuses before a row is read, for both at once, what runs on the record itself', async () => {
    const automation = emailing('Lead', 'Contact');
    const { firing } = await cloneInto(automation);

    expect(codes(firing.before)).toEqual(['AUTOMATION_NOT_ACCEPTED', 'EMAILS_NOT_ACCEPTED']);
    expect(firing.emailsBefore).toBe(true);
    expect(firing.waits).toBeUndefined();
    expect(firing.atTheRows({ writes: rowsOf('Contact'), automation })).toEqual([]);
  });

  it('names what runs on the record itself as running, and the objects it may hold no record of apart', async () => {
    const { firing } = await cloneInto(emailing('Lead', 'Contact', 'Case'));
    const [{ message }] = firing.before;

    expect(message).toContain('Lead notice');
    expect(message).not.toContain('Contact notice');
    expect(message).toContain(
      'TGT also runs automation on Contact, Case, if the rows this clone reads hold a record of one.',
    );

    const { firing: alone } = await cloneInto(emailing('Lead'));
    expect(alone.before[0].message).not.toContain('also runs automation');
  });

  it('notes what runs on the rows, not on the graph, of a clone that accepted it', async () => {
    const automation = emailing('Lead', 'Contact');
    const { firing, audit } = await cloneInto(automation, { automation: true, emails: true });

    firing.atTheRows({ writes: rowsOf('Lead'), automation });

    const [, , inserted] = audit.automationRead.mock.lastCall ?? [];
    expect([inserted('Lead'), inserted('Contact')]).toEqual([true, false]);
  });

  it('waits for the rows for what runs on the objects it may write no record of', async () => {
    const automation = emailing('Contact', 'Case');
    const { firing, audit } = await cloneInto(automation);

    expect(firing.before).toEqual([]);
    expect(firing.waits).toContain('(Contact, Case)');
    expect(firing.waits).toContain('--accept-automation and --accept-emails');
    expect(firing.atTheRows({ writes: rowsOf('Lead'), automation })).toEqual([]);
    const refused = firing.atTheRows({ writes: rowsOf('Lead', 'Contact'), automation });
    expect(codes(refused)).toEqual(['AUTOMATION_NOT_ACCEPTED', 'EMAILS_NOT_ACCEPTED']);
    // Of the objects the rows are of alone.
    for (const { message } of refused) {
      expect(message).toContain('Contact notice');
      expect(message).not.toContain('Case notice');
    }
    expect(audit.confirm).not.toHaveBeenCalled();
    expect(audit.automationRead).toHaveBeenCalledTimes(3);
  });

  it('waits for what the option given does not accept alone, and notes what it does', async () => {
    const automation = emailing('Contact');
    const { firing, audit } = await cloneInto(automation, { automation: true });

    expect(firing.waits).toContain('--accept-emails');
    expect(firing.waits).not.toContain('--accept-automation');
    expect(codes(firing.atTheRows({ writes: rowsOf('Contact'), automation }))).toEqual([
      'EMAILS_NOT_ACCEPTED',
    ]);
    expect(audit.confirm.mock.calls).toEqual([['automation']]);
  });

  it('refuses nothing when both are accepted, and notes both', async () => {
    const automation = emailing('Lead', 'Contact');
    const { firing, audit } = await cloneInto(automation, { automation: true, emails: true });

    expect(firing.before).toEqual([]);
    expect(firing.waits).toBeUndefined();
    expect(firing.atTheRows({ writes: rowsOf('Contact'), automation })).toEqual([]);
    expect(audit.confirm.mock.calls).toEqual([['automation'], ['emails']]);
  });

  describe('of an object past the graph, known once its rows are read', () => {
    /** The clone's emails judged again with those of that object. */
    const pastEmails = async (automation: ForgeTargetAutomation, accepted = false) => ({
      emails: await runEmailsOf({
        read: automation,
        writes: INSERTS,
        readDeliverability: async () => ({ reading: { level: 'all' }, requests: 1 }),
        accepted,
        target: 'TGT',
        run: 'clone',
      }),
    });
    const again = emailing('Contact');
    const writes = rowsOf('Lead', 'Contact');

    it('refuses for both what runs there, though nothing was known to run before', async () => {
      const { firing } = await cloneInto(emailing());
      expect(firing.before).toEqual([]);
      expect(firing.waits).toBeUndefined();

      const past = await pastEmails(again);
      expect(codes(firing.atTheRows({ writes, automation: again, past }))).toEqual([
        'AUTOMATION_NOT_ACCEPTED',
        'EMAILS_NOT_ACCEPTED',
      ]);
      expect(firing.atTheRows({ writes, automation: again })).toEqual([]);
    });

    it('notes what the options accepted there', async () => {
      const { firing, audit } = await cloneInto(emailing(), { automation: true, emails: true });
      expect(audit.confirm).not.toHaveBeenCalled();

      const past = await pastEmails(again, true);
      expect(firing.atTheRows({ writes, automation: again, past })).toEqual([]);
      expect(audit.confirm.mock.calls).toEqual([['automation'], ['emails']]);
      expect(audit.automationRead).toHaveBeenCalledTimes(2);
    });

    it('refuses nothing twice', async () => {
      const both = emailing('Lead', 'Contact');
      const { firing } = await cloneInto(emailing('Lead'));
      expect(codes(firing.before)).toEqual(['AUTOMATION_NOT_ACCEPTED', 'EMAILS_NOT_ACCEPTED']);
      expect(firing.atTheRows({ writes, automation: both, past: await pastEmails(both) })).toEqual(
        [],
      );
    });
  });

  it('counts the objects it waits for past the first five', async () => {
    const { firing } = await cloneInto(emailing('A', 'B', 'C', 'D', 'E', 'F', 'G'));

    expect(firing.waits).toContain('(A, B, C, D, E and 2 more)');
  });
});
