import { describe, expect, it, vi } from 'vitest';

import type { HandlerDeps } from './HandlerTypes.js';
import { maskingUnreadStop } from './maskingUnreadStop.js';

const REFUSED = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';

/** The handler's own, with a window that answers `yes`, or none when it is absent. */
function depsOf(yes?: boolean) {
  const confirm = vi.fn(async () => yes === true);
  return {
    confirm,
    deps: {
      orgManager: { getOrg: () => ({ alias: 'ORG' }) },
      infraServices: yes === undefined ? {} : { confirmUnreadClassification: confirm },
    } as unknown as HandlerDeps,
  };
}

const plan = { classificationRefused: [{ objectApiName: 'Contact', message: REFUSED }] };
const work = (total: number) =>
  [{ tally: { objectApiName: 'Contact', total } }] as unknown as Parameters<
    typeof maskingUnreadStop
  >[3];
const asked = { orgId: 'org-1' };

describe('maskingUnreadStop', () => {
  it('asks in the window, and goes on or stops on its answer', async () => {
    const yes = depsOf(true);
    expect(await maskingUnreadStop(yes.deps, asked, plan, work(2), 'page')).toBeUndefined();
    expect(yes.confirm).toHaveBeenCalledWith({
      act: 'masking',
      org: 'ORG',
      unread: plan.classificationRefused,
    });
    expect(await maskingUnreadStop(depsOf(false).deps, asked, plan, work(2), 'page')).toMatchObject(
      { code: 'GUARD_DECLINED' },
    );
  });

  it('refuses where nobody is there to answer, with the flag that accepts the object', async () => {
    const stop = await maskingUnreadStop(depsOf().deps, asked, plan, work(2), undefined);
    expect(stop).toMatchObject({ code: 'CLASSIFICATION_UNREAD', unread: ['Contact'] });
    expect(stop?.message).toContain('--accept-unread-classification Contact');
  });

  it('refuses a step without a question, whatever window is open, and says where it is asked', async () => {
    const { deps, confirm } = depsOf(true);
    const stop = await maskingUnreadStop(deps, asked, plan, work(2), 'step');
    expect(stop?.code).toBe('CLASSIFICATION_UNREAD');
    expect(stop?.message).toContain(
      'left as it is: mask it from the DataOps page, which asks you. Nothing was masked.',
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it('lets go a masking with no record of the object, one of written rules, one accepted', async () => {
    const { deps } = depsOf();
    expect(await maskingUnreadStop(deps, asked, plan, work(0), undefined)).toBeUndefined();
    expect(await maskingUnreadStop(deps, asked, undefined, work(2), undefined)).toBeUndefined();
    const accepted = { ...asked, acceptUnreadClassification: ['contact'] };
    expect(await maskingUnreadStop(deps, accepted, plan, work(2), undefined)).toBeUndefined();
  });
});
