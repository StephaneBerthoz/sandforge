import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { emailsOfTheClone } from './cloneEmails.js';

const { readEmailDeliverability } = vi.hoisted(() => ({ readEmailDeliverability: vi.fn() }));
vi.mock('../../src/modules/forge/targetDeliverability.js', async (original) => ({
  ...(await original<typeof import('../../src/modules/forge/targetDeliverability.js')>()),
  readEmailDeliverability,
}));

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

const ARGS = {
  target: 'TGT',
  rehearse: false,
  applyAssignmentRules: false,
  acceptEmails: false,
  keepContactPoints: false,
};
const INSERTS = (_name: string, write: string): boolean => write === 'insert';

describe('emailsOfTheClone', () => {
  const query = vi.fn();
  const org = { query } as unknown as Connection;
  const sandbox = { id: '00D000000000001AAA', sandbox: true };

  beforeEach(() => {
    readEmailDeliverability.mockResolvedValue({ reading: { level: 'all' }, requests: 1 });
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('asks the org once whether it delivers, however many times the clone judges its emails', async () => {
    const judged = emailsOfTheClone(ARGS, { org, typed: sandbox, muted: false });

    const first = await judged(emailing('Account'), undefined, INSERTS);
    const again = await judged(emailing('Account', 'Contact'), undefined, INSERTS);

    expect(first?.gate.stop?.message).toContain('Account notice');
    expect(again?.gate.stop?.message).toContain('Contact notice');
    expect(readEmailDeliverability).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
  });

  it('asks it nothing when nothing sends, and judges none for a rehearsal', async () => {
    const quiet = emailsOfTheClone(ARGS, { org, typed: sandbox, muted: false });
    expect((await quiet(emailing(), undefined, INSERTS))?.gate.stop).toBeUndefined();

    const rehearsed = emailsOfTheClone({ ...ARGS, rehearse: true }, { org, muted: false });
    expect(await rehearsed(emailing('Account'), undefined, INSERTS)).toBeUndefined();
    expect(readEmailDeliverability).not.toHaveBeenCalled();
  });

  it('runs no Apex in an org it finds to be production, typed for it when it was not', async () => {
    query.mockResolvedValue({
      records: [
        { Id: '00D000000000001AAA', IsSandbox: false, OrganizationType: 'Enterprise Edition' },
      ],
    });
    const judged = emailsOfTheClone(ARGS, { org, muted: false });

    expect((await judged(emailing('Account'), undefined, INSERTS))?.ofRun.read?.requests).toBe(0);
    expect(query).toHaveBeenCalled();
    expect(readEmailDeliverability).not.toHaveBeenCalled();
  });
});
