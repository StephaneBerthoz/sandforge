import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import type { CopiesHolding, LocalCopiesFound, LocalCopy } from '@sandforge/shared';
import en from '../../i18n/locales/en.json';
import { sandboxOrg } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { LocalCopiesBefore } from './LocalCopiesBefore';

/** What `dataops:copies` answers, how it was asked, and its refetch. */
const found = vi.hoisted(() => ({
  data: null as LocalCopiesFound | null,
  loading: false,
  error: null as string | null,
  asked: [] as unknown[],
  refetch: vi.fn(),
}));

interface Mutation {
  mutate: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
  data: { deleted: string[]; busy?: string[] } | null;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  requestId?: string;
}

/** The deletions of the backups and of the checkpoints, by channel. */
const mutations = vi.hoisted(() => ({}) as Record<string, Mutation>);

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown) => {
    found.asked.push({ type, payload });
    return {
      data: found.data,
      loading: found.loading,
      error: found.error,
      errorCode: null,
      refetch: found.refetch,
    };
  },
}));
vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => mutations[type],
}));

const idle = (): Mutation => ({
  mutate: vi.fn(),
  reset: vi.fn(),
  data: null,
  loading: false,
  error: null,
  errorCode: null,
});

const copy = (kind: LocalCopy['kind'], id: string): LocalCopy => ({
  kind,
  id,
  objects: ['Contact'],
});

/** The contact erased, or the object masked: what a copy is asked for. */
const JANE: CopiesHolding = { objects: ['Contact'], ids: ['003xx0000000001AAA'] };

/** A machine keeping a copy of the org in each store. */
const EVERY_STORE: LocalCopiesFound = {
  organizationIds: ['00Dxx0000001234EAA'],
  copies: [
    copy('backup', 'bk-1'),
    copy('backup', 'bk-2'),
    copy('rewind', 'rw-20261121-090000-c3d4'),
    copy('checkpoint', 'ck-20261120-080000-a1b2'),
    copy('snapshot', 'cli-op-1'),
    copy('environment', 'cli-env-1'),
  ],
  unread: [],
};

describe('LocalCopiesBefore', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [sandboxOrg('org-1', 'uat')], selectedOrgId: 'org-1' });
    found.data = null;
    found.loading = false;
    found.error = null;
    found.asked.length = 0;
    found.refetch.mockClear();
    mutations['backup:delete'] = idle();
    mutations['checkpoint:delete'] = idle();
  });

  it('names every store’s copies after an erasure, and deletes the backups and checkpoints once asked', () => {
    found.data = EVERY_STORE;
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);

    expect(found.asked).toContainEqual({
      type: 'dataops:copies',
      payload: { orgId: 'org-1', holding: JANE },
    });
    expect(screen.getByTestId('dsr-backups-before').textContent).toContain(
      en.dataops.dsr.backupsBefore_other.replace('{{count}}', '6'),
    );
    expect(
      [...screen.getByTestId('dsr-backups-kinds').querySelectorAll('li')].map(
        (li) => li.textContent,
      ),
    ).toEqual([
      '2 backups of the Backups tab',
      '1 checkpoint, deleted with the journals of its rewinds',
      '1 journal of a rewind, which holds the values it wrote over',
      '1 snapshot of sandforge dataops or sandforge backup',
      "1 snapshot of an environment's mask resource, which that environment's destroy deletes",
    ]);
    expect(screen.getByTestId('dsr-backups-terminal').textContent).toBe(
      en.dataops.copies.terminal_other.replace('{{count}}', '2'),
    );

    fireEvent.click(screen.getByTestId('dsr-backups-delete'));
    expect(mutations['backup:delete']?.mutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('dsr-backups-delete-question').querySelector('p')?.textContent).toBe(
      en.dataops.copies.deleteConfirm_other.replace('{{count}}', '3').replace('{{org}}', 'uat'),
    );
    expect(screen.getByTestId('dsr-backups-delete-confirm').textContent).toBe(
      'Delete these 3 copies',
    );
    fireEvent.click(screen.getByTestId('dsr-backups-delete-confirm'));

    expect(mutations['backup:delete']?.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      operationIds: ['bk-1', 'bk-2'],
    });
    expect(mutations['checkpoint:delete']?.mutate).toHaveBeenCalledWith({
      checkpointIds: ['ck-20261120-080000-a1b2'],
    });
  });

  it('deletes a backup a masking that stopped reads to go on only once its box is ticked', () => {
    const awaitedBy = { id: 'bk-1', templateId: 'tpl-1', objects: ['Contact'], resume: {} };
    found.data = { ...EVERY_STORE, copies: [{ ...copy('backup', 'bk-1'), awaitedBy }] };
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);

    fireEvent.click(screen.getByTestId('dsr-backups-delete'));
    fireEvent.click(screen.getByTestId('dsr-backups-delete-confirm'));
    expect(mutations['backup:delete']?.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('dsr-backups-delete-accept-awaited'));
    fireEvent.click(screen.getByTestId('dsr-backups-delete-confirm'));

    expect(mutations['backup:delete']?.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      operationIds: ['bk-1'],
      acceptWaitingMasking: true,
    });
  });

  it('says which checkpoints a run under way kept, beside those deleted', () => {
    found.data = EVERY_STORE;
    mutations['checkpoint:delete'] = {
      ...idle(),
      data: { deleted: [], busy: ['ck-20261120-080000-a1b2'] },
    };
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);

    expect(screen.getByTestId('dsr-backups-busy').textContent).toBe(
      en.dataops.copies.checkpointsBusy_one.replace('{{count}}', '1'),
    );
  });

  it('asks for the copies taken up to the masking’s snapshot after a masking verified, and says to save the attestation first', () => {
    found.data = {
      ...EVERY_STORE,
      before: '2026-11-20T10:00:00.000Z',
      copies: [copy('backup', 'bk-1')],
    };
    render(
      <LocalCopiesBefore
        orgId="org-1"
        after="masking"
        before="2026-11-20T10:00:00.000Z"
        holding={{ objects: ['Contact'] }}
        testId="masking-copies"
      />,
    );

    expect(found.asked).toContainEqual({
      type: 'dataops:copies',
      payload: {
        orgId: 'org-1',
        before: '2026-11-20T10:00:00.000Z',
        holding: { objects: ['Contact'] },
      },
    });
    expect(screen.getByTestId('masking-copies-before').textContent).toContain(
      "This machine keeps a copy of this org's records taken up to",
    );
    expect(screen.getByTestId('masking-copies-before').textContent).toContain(
      en.dataops.copies.attestationFirst,
    );
    expect(screen.getByTestId('masking-copies-delete').textContent).toBe('Delete this copy');
  });

  it('offers no delete for the terminal’s snapshots alone, and says how a terminal deletes them', () => {
    found.data = {
      ...EVERY_STORE,
      copies: [copy('snapshot', 'cli-op-1')],
    };
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);

    expect(screen.queryByTestId('dsr-backups-delete')).toBeNull();
    expect(screen.getByTestId('dsr-backups-terminal').textContent).toBe(
      en.dataops.copies.terminal_one,
    );
  });

  it('counts no copy whose records are not here, and says apart the backups whose records are on another host', () => {
    // It counted them as copies kept here, and offered to delete them: the
    // values stayed where they are, in no list.
    found.data = {
      ...EVERY_STORE,
      copies: [
        copy('backup', 'bk-1'),
        { ...copy('backup', 'bk-far'), recordsGone: ['Contact'], nothingLeft: true },
        { ...copy('snapshot', 'cli-op-1'), recordsGone: ['Contact'], nothingLeft: true },
      ],
    };
    const { rerender } = render(
      <LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />,
    );

    expect(screen.getByTestId('dsr-backups-kinds').querySelectorAll('li')).toHaveLength(1);
    expect(screen.queryByTestId('dsr-backups-terminal')).toBeNull();
    expect(screen.getByTestId('dsr-backups-elsewhere').textContent).toBe(
      en.dataops.copies.elsewhere_one.replace('{{count}}', '1'),
    );
    fireEvent.click(screen.getByTestId('dsr-backups-delete'));
    fireEvent.click(screen.getByTestId('dsr-backups-delete-confirm'));
    expect(mutations['backup:delete']?.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      operationIds: ['bk-1'],
    });

    // The only one left: still said, with nothing to delete from here.
    found.data = { ...found.data, copies: [found.data.copies[1]!] };
    rerender(
      <LocalCopiesBefore orgId="org-1" after="masking" holding={JANE} testId="dsr-backups" />,
    );
    expect(screen.getByTestId('dsr-backups-elsewhere')).toBeDefined();
    expect(screen.queryByTestId('dsr-backups-delete')).toBeNull();
  });

  it('names a folder that could not be read, its copies not counted', () => {
    found.data = {
      organizationIds: [],
      copies: [],
      unread: [{ folder: '/home/me/.sandforge/env', reason: 'EACCES' }],
    };
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);

    expect(screen.getByTestId('dsr-backups-unread').textContent).toBe(
      en.dataops.copies.unread_one.replace('{{folders}}', '/home/me/.sandforge/env'),
    );
  });

  it('gives the keyboard back to the Delete that asked on Cancel, deleting nothing', () => {
    found.data = EVERY_STORE;
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);
    fireEvent.click(screen.getByTestId('dsr-backups-delete'));
    fireEvent.click(screen.getByTestId('dsr-backups-delete-cancel'));

    expect(screen.queryByTestId('dsr-backups-delete-question')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('dsr-backups-delete'));
    expect(mutations['backup:delete']?.mutate).not.toHaveBeenCalled();
    expect(mutations['checkpoint:delete']?.mutate).not.toHaveBeenCalled();
  });

  it('says apart, and never offers to delete, a copy it could not read through or that says the person on another record', () => {
    found.data = {
      ...EVERY_STORE,
      copies: [
        copy('backup', 'bk-1'),
        { ...copy('backup', 'bk-damaged'), doubt: 'unread' },
        { ...copy('checkpoint', 'ck-damaged'), doubt: 'unread' },
        { ...copy('checkpoint', 'ck-alike'), doubt: 'alike' },
      ],
      without: 3,
    };
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);

    expect(screen.getByTestId('dsr-backups-before').textContent).toContain(
      en.dataops.dsr.backupsBefore_one,
    );
    expect(screen.getByTestId('dsr-backups-not-read-through').textContent).toBe(
      en.dataops.copies.notReadThrough_other.replace('{{count}}', '2'),
    );
    expect(screen.getByTestId('dsr-backups-alike').textContent).toBe(
      en.dataops.copies.alike_one.replace('{{count}}', '1'),
    );
    expect(screen.getByTestId('dsr-backups-without').textContent).toBe(
      en.dataops.copies.withoutErased_other.replace('{{count}}', '3'),
    );
    fireEvent.click(screen.getByTestId('dsr-backups-delete'));
    fireEvent.click(screen.getByTestId('dsr-backups-delete-confirm'));
    expect(mutations['backup:delete']?.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      operationIds: ['bk-1'],
    });
    expect(mutations['checkpoint:delete']?.mutate).not.toHaveBeenCalled();
  });

  it('says of an org whose copies hold none of it only how many there are, with nothing to delete', () => {
    found.data = { organizationIds: [], copies: [], without: 4, unread: [] };
    const { rerender } = render(
      <LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />,
    );

    expect(screen.queryByTestId('dsr-backups-before')).toBeNull();
    expect(screen.queryByTestId('dsr-backups-delete')).toBeNull();
    expect(screen.getByTestId('dsr-backups-without').textContent).toBe(
      en.dataops.copies.withoutErased_other.replace('{{count}}', '4'),
    );
    rerender(
      <LocalCopiesBefore orgId="org-1" after="masking" holding={JANE} testId="dsr-backups" />,
    );
    expect(screen.getByTestId('dsr-backups-without').textContent).toBe(
      en.dataops.copies.withoutMasked_other.replace('{{count}}', '4'),
    );
  });

  it('says it is reading the copies, and why when it could not, rather than nothing', () => {
    found.loading = true;
    const { rerender } = render(
      <LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />,
    );
    expect(screen.getByRole('status').textContent).toBe(en.dataops.copies.reading);

    found.loading = false;
    found.error = 'The inventory failed';
    rerender(
      <LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />,
    );
    expect(screen.getByTestId('dsr-backups-read-error').textContent).toContain(
      'The inventory failed',
    );
  });

  it('says nothing for an org this machine keeps no copy of', () => {
    found.data = { organizationIds: [], copies: [], unread: [] };
    const { container } = render(
      <LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />,
    );

    expect(container.textContent).toBe('');
  });

  it('says what was deleted once the host has, and reads the inventory again for what is left', () => {
    found.data = { organizationIds: [], copies: [copy('snapshot', 'cli-op-1')], unread: [] };
    mutations['backup:delete'] = { ...idle(), data: { deleted: ['bk-1'] } };
    mutations['checkpoint:delete'] = { ...idle(), data: { deleted: ['ck-20261120-080000-a1b2'] } };
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);

    expect(screen.getByTestId('dsr-backups-deleted').textContent).toBe(
      en.dataops.backupsDeleted_one.replace('{{count}}', '1') +
        en.dataops.copies.checkpointsDeleted_one.replace('{{count}}', '1'),
    );
    expect(found.refetch).toHaveBeenCalled();
    // What a terminal deletes is still said.
    expect(screen.getByTestId('dsr-backups-terminal')).toBeDefined();
  });

  it('reads the inventory again once Backups or Checkpoints deleted a copy, not twice for its own delete', () => {
    found.data = EVERY_STORE;
    found.refetch.mockClear();
    mutations['backup:delete'] = { ...idle(), loading: true, requestId: 'asked-here' };
    render(<LocalCopiesBefore orgId="org-1" after="erasure" holding={JANE} testId="dsr-backups" />);
    const deleted = (type: string, correlationId: string): void => {
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { id: 'm-1', type, timestamp: 1, correlationId, payload: { deleted: ['bk-1'] } },
          }),
        );
      });
    };
    deleted('backup:delete:result', 'asked-here');
    expect(found.refetch).not.toHaveBeenCalled();
    deleted('backup:delete:result', 'asked-on-backups');
    expect(found.refetch).toHaveBeenCalledTimes(1);
    deleted('checkpoint:delete:response', 'asked-on-checkpoints');
    expect(found.refetch).toHaveBeenCalledTimes(2);
  });
});
