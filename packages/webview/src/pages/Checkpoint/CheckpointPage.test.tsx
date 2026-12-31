import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import {
  developerOrg,
  exportAnswer,
  fakeHost,
  importReadAnswer,
  listEntry,
  polyfillDialog,
  previewAnswer,
  productionOrg,
  readyCheckpoint,
  rewindResult,
  SHOWN_KEY,
  withoutUndo,
} from './testing/checkpointFixtures';
import type { FakeHost } from './testing/checkpointFixtures';
import { keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { CheckpointPage } from './CheckpointPage';

/** Answer the last `checkpoint:list` with `entries`. */
function answerList(entries = [listEntry()]): void {
  act(() =>
    host.current?.answer('checkpoint:list', 'checkpoint:list:response', { checkpoints: entries }),
  );
}

const ID = 'ck-20261020-140512-a1b2';

/** A flow on the contact's update a set of the org silences: the preview offers its mute. */
const MUTABLE: NonNullable<ReturnType<typeof previewAnswer>['automation']> = {
  objectsRead: ['Contact', 'Account'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Contact_Touch',
          label: 'Contact touch',
          timing: 'afterSave',
          startsOn: 'update',
          condition: 'read',
          permissions: [{ name: 'Skip_Touch', bypass: true, held: false }],
        },
      ],
      triggers: [],
    },
  ],
  bypassGrants: [
    {
      permission: 'Skip_Touch',
      permissionSets: [{ name: 'Touch_Bypass', label: 'Touch bypass', grants: 1 }],
    },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 3,
};

describe('CheckpointPage', () => {
  beforeEach(() => {
    host.current = fakeHost();
    polyfillDialog();
    useOrgStore.setState({ orgs: [developerOrg()], selectedOrgId: 'org-dev' });
    useAppStore.setState({ currentRoute: 'checkpoint', navigationIntent: null });
  });
  afterEach(() => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('is named Checkpoints, with the sentence every surface says it in', () => {
    render(<CheckpointPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Checkpoints' })).toBeInTheDocument();
    expect(screen.getByTestId('page-header-subtitle').textContent).toBe(
      "Save the state of an org's data, and return the org to it later",
    );
  });

  it('lists the checkpoints of the org picked, asking only this machine', () => {
    render(<CheckpointPage />);
    expect(screen.getByTestId('checkpoint-list-loading')).toBeInTheDocument();
    expect(host.current?.lastPayload('checkpoint:list')).toEqual({ orgId: 'org-dev' });
    answerList();
    expect(screen.getByRole('heading', { name: 'Checkpoints of DEV-SB' })).toBeInTheDocument();
    expect(screen.getByTestId(`checkpoint-row-${ID}`)).toBeInTheDocument();
    // The list reads the store, never the org.
    expect(host.current?.sent('checkpoint:scope')).toEqual([]);
  });

  it('says there is no checkpoint of the org yet, and what one is for, with Take a checkpoint', async () => {
    render(<CheckpointPage />);
    answerList([]);
    expect(screen.getByText('No checkpoint of DEV-SB yet')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Take one before a test session, a demo or a training. Rewind then returns DEV-SB's data to that moment, whoever changed it: it deletes the records created since, gives the records changed since their values back, and brings back the records deleted since.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('empty-action-button'));
    expect(await screen.findByTestId('checkpoint-take')).toBeInTheDocument();
    expect(host.current?.lastPayload('checkpoint:scope')).toEqual({
      orgId: 'org-dev',
      mode: 'everything',
    });
  });

  it('offers nothing on a production org, and says why', () => {
    useOrgStore.setState({ orgs: [productionOrg()], selectedOrgId: 'org-prod' });
    render(<CheckpointPage />);
    expect(screen.getByTestId('checkpoint-production').textContent).toBe(
      'Checkpoints are for sandboxes, scratch orgs and Developer Edition orgs: SandForge never takes a checkpoint of, or rewinds, a production org.',
    );
    expect(screen.queryByRole('button', { name: 'Take a checkpoint' })).toBeNull();
    expect(host.current?.sent('checkpoint:list')).toEqual([]);
  });

  it('reads a Developer Edition registered as Production as the development org it is', () => {
    useOrgStore.setState({
      orgs: [developerOrg({ orgType: 'Production' })],
      selectedOrgId: 'org-dev',
    });
    render(<CheckpointPage />);
    expect(screen.queryByTestId('checkpoint-production')).toBeNull();
    expect(host.current?.sent('checkpoint:list')).toHaveLength(1);
  });

  it('asks to connect an org when none is', () => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    render(<CheckpointPage />);
    expect(screen.getByText('Connect an org to take a checkpoint of it')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('empty-action-button'));
    expect(useAppStore.getState().currentRoute).toBe('orgs');
  });

  it('asks for an org when none is picked', () => {
    useOrgStore.setState({ orgs: [developerOrg()], selectedOrgId: null });
    render(<CheckpointPage />);
    expect(
      screen.getByText('Pick an org to see its checkpoints, or to take one.'),
    ).toBeInTheDocument();
    expect(host.current?.sent('checkpoint:list')).toEqual([]);
  });

  it('asks for an org again on the empty line of the picker, and sends no org to select', () => {
    useOrgStore.setState({ orgs: [developerOrg()], selectedOrgId: 'org-dev' });
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId('checkpoint-org'));
    fireEvent.click(screen.getByTestId('checkpoint-org-option-empty'));
    expect(useOrgStore.getState().selectedOrgId).toBeNull();
    expect(host.current?.sent('org:select')).toEqual([]);
    expect(
      screen.getByText('Pick an org to see its checkpoints, or to take one.'),
    ).toBeInTheDocument();
  });

  it('lists another org’s checkpoints once it is picked, never the first org’s under its name', () => {
    useOrgStore.setState({
      orgs: [
        developerOrg(),
        developerOrg({ id: 'org-scratch', alias: 'QA-SCRATCH', orgType: 'Scratch' }),
      ],
      selectedOrgId: 'org-dev',
    });
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId('checkpoint-org'));
    fireEvent.click(screen.getByRole('button', { name: /QA-SCRATCH/ }));
    expect(useOrgStore.getState().selectedOrgId).toBe('org-scratch');
    expect(host.current?.lastPayload('org:select')).toEqual({ orgId: 'org-scratch' });
    expect(host.current?.lastPayload('checkpoint:list')).toEqual({ orgId: 'org-scratch' });
    expect(screen.queryByTestId(`checkpoint-row-${ID}`)).toBeNull();
    expect(screen.getByTestId('checkpoint-list-loading')).toBeInTheDocument();
  });

  it('names the org whose checkpoints it lists once its session has ended', () => {
    useOrgStore.setState({
      orgs: [
        developerOrg({ status: 'expired' }),
        developerOrg({ id: 'org-scratch', alias: 'QA-SCRATCH', orgType: 'Scratch' }),
      ],
      selectedOrgId: 'org-dev',
    });
    render(<CheckpointPage />);

    const picker = screen.getByTestId('checkpoint-org');
    expect(picker.textContent).toContain(developerOrg().alias);
    expect(picker.getAttribute('aria-label')).toContain('Session expired');
  });

  it('deletes a checkpoint confirmed, lists the org again and keeps the keyboard in the list', async () => {
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId(`checkpoint-delete-${ID}`));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(host.current?.lastPayload('checkpoint:delete')).toEqual({ checkpointIds: [ID] });
    expect(host.current?.sent('checkpoint:list')).toHaveLength(1);
    act(() =>
      host.current?.answer('checkpoint:delete', 'checkpoint:delete:response', { deleted: [ID] }),
    );
    expect(host.current?.sent('checkpoint:list')).toHaveLength(2);
    // The question held the keyboard until it left the page.
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Checkpoints of DEV-SB'));
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('keeps a checkpoint until it is deleted, and lists the org again', () => {
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId(`checkpoint-keep-${ID}`));
    expect(host.current?.lastPayload('checkpoint:keep')).toEqual({ checkpointId: ID, keep: true });
    act(() =>
      host.current?.answer('checkpoint:keep', 'checkpoint:keep:response', {
        checkpoint: readyCheckpoint({ expiresAt: null }),
      }),
    );
    expect(host.current?.sent('checkpoint:list')).toHaveLength(2);
  });

  it('renames a checkpoint, and lists the org again', () => {
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId(`checkpoint-rename-${ID}`));
    fireEvent.change(screen.getByTestId('checkpoint-rename-input'), {
      target: { value: 'Before demo' },
    });
    fireEvent.click(screen.getByTestId('checkpoint-rename-save'));
    expect(host.current?.lastPayload('checkpoint:rename')).toEqual({
      checkpointId: ID,
      name: 'Before demo',
    });
    act(() =>
      host.current?.answer('checkpoint:rename', 'checkpoint:rename:response', {
        checkpoint: readyCheckpoint({ name: 'Before demo' }),
      }),
    );
    expect(host.current?.sent('checkpoint:list')).toHaveLength(2);
  });

  it('says a change the store refused, in its words', () => {
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId(`checkpoint-keep-${ID}`));
    act(() =>
      host.current?.fail('checkpoint:keep', {
        message: 'This checkpoint is no longer on this machine.',
        code: 'NOT_FOUND',
      }),
    );
    expect(screen.getByTestId('checkpoint-change-error')).toHaveTextContent(
      'This checkpoint is no longer on this machine.',
    );
  });

  it('says a list that could not be read, and reads it again on Retry, the keyboard going on to it', async () => {
    render(<CheckpointPage />);
    act(() =>
      host.current?.fail('checkpoint:list', {
        message: 'The store cannot be read.',
        code: 'STORE',
      }),
    );
    expect(screen.getByTestId('checkpoint-list-error')).toHaveTextContent(
      'The store cannot be read.',
    );
    pressFromTheKeyboard(screen.getByTestId('checkpoint-list-retry'));
    expect(host.current?.sent('checkpoint:list')).toHaveLength(2);
    expect(await keyboardWentOnTo()).toBe('checkpoint-list-loading');
    answerList();
    expect(await keyboardWentOnTo()).toBe('checkpoint-list-heading');
  });

  it('opens a take from the list, and comes back to the list read again once one is kept', async () => {
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId('checkpoint-take-open'));
    const take = await screen.findByTestId('checkpoint-take');
    expect(
      within(take).getByRole('heading', { name: 'Take a checkpoint of DEV-SB' }),
    ).toHaveFocus();
    fireEvent.click(screen.getByTestId('checkpoint-take-cancel'));
    expect(screen.getByTestId(`checkpoint-row-${ID}`)).toBeInTheDocument();
  });

  it('opens what a rewind to a checkpoint would do from its row, and gives the keyboard back to it on Back', async () => {
    render(<CheckpointPage />);
    answerList();
    fireEvent.click(screen.getByTestId(`checkpoint-rewind-${ID}`));
    const preview = await screen.findByTestId('checkpoint-preview');
    expect(host.current?.lastPayload('checkpoint:preview')).toEqual({ checkpointId: ID });
    expect(within(preview).getByRole('heading', { level: 2 })).toHaveFocus();
    // Its way back is the page's: ← Checkpoints over its heading.
    expect(screen.getByTestId('checkpoint-preview-back')).toHaveAccessibleName('Checkpoints');
    fireEvent.click(screen.getByTestId('checkpoint-preview-back'));
    expect(screen.getByTestId(`checkpoint-rewind-${ID}`)).toHaveFocus();
  });

  it('opens on the preview of the checkpoint Home’s Rewind… named, once the list says it is there', async () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', previewCheckpointId: ID },
    });
    render(<CheckpointPage />);
    expect(useAppStore.getState().navigationIntent).toBeNull();
    expect(host.current?.sent('checkpoint:preview')).toEqual([]);
    answerList();
    expect(await screen.findByTestId('checkpoint-preview')).toBeInTheDocument();
    expect(host.current?.lastPayload('checkpoint:preview')).toEqual({ checkpointId: ID });
  });

  it('opens the preview a muted run’s Rewind to before this run… named with its mute ticked, that once', async () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', previewCheckpointId: ID, previewMuted: true },
    });
    render(<CheckpointPage />);
    answerList();
    await screen.findByTestId('checkpoint-preview');
    act(() =>
      host.current?.answer(
        'checkpoint:preview',
        'checkpoint:preview:response',
        previewAnswer({ automation: MUTABLE }),
      ),
    );
    expect(screen.getByTestId('checkpoint-preview-automation-mute-toggle')).toBeChecked();

    // Left and opened again from the list, it is the list's preview: unticked.
    fireEvent.click(screen.getByTestId('checkpoint-preview-back'));
    fireEvent.click(screen.getByTestId(`checkpoint-rewind-${ID}`));
    await screen.findByTestId('checkpoint-preview');
    act(() =>
      host.current?.answer(
        'checkpoint:preview',
        'checkpoint:preview:response',
        previewAnswer({ automation: MUTABLE }),
      ),
    );
    expect(screen.getByTestId('checkpoint-preview-automation-mute-toggle')).not.toBeChecked();
  });

  it('opens Home’s preview unmuted, its intent naming no mute', async () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', previewCheckpointId: ID },
    });
    render(<CheckpointPage />);
    answerList();
    await screen.findByTestId('checkpoint-preview');
    act(() =>
      host.current?.answer(
        'checkpoint:preview',
        'checkpoint:preview:response',
        previewAnswer({ automation: MUTABLE }),
      ),
    );
    expect(screen.getByTestId('checkpoint-preview-automation-mute-toggle')).not.toBeChecked();
  });

  it('opens on the list when the checkpoint Home named is no longer there', () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', previewCheckpointId: 'ck-20261019-090000-gone' },
    });
    render(<CheckpointPage />);
    answerList();
    expect(screen.getByTestId(`checkpoint-row-${ID}`)).toBeInTheDocument();
    expect(host.current?.sent('checkpoint:preview')).toEqual([]);
  });

  describe('a rewind, and its undo', () => {
    /** Open the preview of the checkpoint from its row, and answer it. */
    async function openPreview(): Promise<void> {
      fireEvent.click(screen.getByTestId(`checkpoint-rewind-${ID}`));
      await screen.findByTestId('checkpoint-preview');
      act(() =>
        host.current?.answer('checkpoint:preview', 'checkpoint:preview:response', previewAnswer()),
      );
    }

    /** Type the org's name in the confirmation open, and confirm it. */
    function confirmTyped(): void {
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SB' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    }

    /** Rewind from the preview, confirmed, and wait for the run to show. */
    async function rewind(): Promise<void> {
      await openPreview();
      fireEvent.click(screen.getByTestId('checkpoint-preview-rewind'));
      confirmTyped();
      await screen.findByTestId('checkpoint-run');
    }

    it('rewinds once the org’s name is typed, with what the preview accepted, and shows the run', async () => {
      render(<CheckpointPage />);
      answerList();
      await openPreview();
      fireEvent.click(screen.getByTestId('checkpoint-preview-rewind'));
      expect(host.current?.sent('checkpoint:rewind')).toEqual([]);
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:rewind')).toEqual({
        fromPage: true,
        checkpointId: ID,
        previewId: 'pv-1',
        acceptAutomation: false,
        acceptNoUndo: false,
        acceptRecreate: false,
        acceptOutside: false,
        acceptUnseen: false,
      });
      const run = await screen.findByTestId('checkpoint-run');
      expect(within(run).getByRole('heading', { level: 2 }).textContent).toBe(
        'Rewind of DEV-SB to “Before UAT”',
      );
      expect(screen.getByTestId('checkpoint-run-phase-delete').textContent).toBe(
        'Delete 8 records added since, children first',
      );
      expect(screen.queryByTestId('checkpoint-preview')).toBeNull();
    });

    it('rewinds the objects ticked alone: its request names them, and its run says the phases of their plan', async () => {
      render(<CheckpointPage />);
      answerList();
      await openPreview();
      fireEvent.click(screen.getByTestId('checkpoint-preview-pick-Account'));
      await waitFor(() => expect(host.current?.sent('checkpoint:plan-selection')).toHaveLength(1));
      act(() =>
        host.current?.answer('checkpoint:plan-selection', 'checkpoint:plan-selection:response', {
          checkpointId: ID,
          previewId: 'pv-1',
          plan: {
            objects: ['Contact'],
            acts: [
              {
                objectApiName: 'Contact',
                picked: true,
                toDelete: 5,
                toGiveBack: 2,
                toBringBack: 0,
                toRecreate: 0,
              },
            ],
            left: [],
            needs: [],
            undoCannot: [],
          },
        }),
      );
      fireEvent.click(screen.getByTestId('checkpoint-preview-rewind'));
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:rewind')).toEqual({
        fromPage: true,
        checkpointId: ID,
        previewId: 'pv-1',
        objects: ['Contact'],
        acceptAutomation: false,
        acceptNoUndo: false,
        acceptRecreate: false,
        acceptOutside: false,
        acceptUnseen: false,
      });
      await screen.findByTestId('checkpoint-run');
      expect(screen.getByTestId('checkpoint-run-phase-delete').textContent).toBe(
        'Delete 5 records added since, children first',
      );
      expect(screen.queryByTestId('checkpoint-run-phase-bringBack')).toBeNull();
    });

    it('says beside the requests the rewind sent, part by part, those its preview said', async () => {
      render(<CheckpointPage />);
      answerList();
      await openPreview();
      expect(screen.getByTestId('checkpoint-preview-cost')).toHaveTextContent(
        `about ${previewAnswer().estimate.apiRequests} API requests of the`,
      );
      fireEvent.click(screen.getByTestId('checkpoint-preview-rewind'));
      confirmTyped();
      await screen.findByTestId('checkpoint-run');
      act(() =>
        host.current?.answer('checkpoint:rewind', 'checkpoint:rewind:response', {
          result: rewindResult({
            apiRequests: { used: 96, beforeWriting: 31, leftToday: 14_804 },
          }),
          operationId: 'op-rewind',
        }),
      );
      expect(await screen.findByTestId('checkpoint-result-request-parts')).toHaveTextContent(
        '31 · from it on: 65 · said in the preview: about ' +
          `${previewAnswer().estimate.apiRequests}`,
      );
    });

    it('says what the rewind did, reads the list again, and comes back to its Rewind… on Done', async () => {
      render(<CheckpointPage />);
      answerList();
      await rewind();
      const listed = host.current?.sent('checkpoint:list').length ?? 0;
      act(() =>
        host.current?.answer('checkpoint:rewind', 'checkpoint:rewind:response', {
          result: rewindResult(),
          operationId: 'op-rewind',
        }),
      );
      expect(await screen.findByTestId('checkpoint-result-headline')).toHaveTextContent(
        'DEV-SB is back at “Before UAT”.',
      );
      expect(host.current?.sent('checkpoint:list')).toHaveLength(listed + 1);
      fireEvent.click(screen.getByTestId('checkpoint-result-done'));
      answerList();
      expect(screen.getByTestId(`checkpoint-rewind-${ID}`)).toHaveFocus();
    });

    it('reads the org afresh on Rewind again, a rewind acting on a preview', async () => {
      render(<CheckpointPage />);
      answerList();
      await rewind();
      act(() =>
        host.current?.answer('checkpoint:rewind', 'checkpoint:rewind:response', {
          result: rewindResult({
            status: 'partial',
            residual: [
              { objectApiName: 'Account', reason: 'changedSincePreview', count: 3, ids: [] },
            ],
          }),
          operationId: 'op-rewind',
        }),
      );
      fireEvent.click(await screen.findByTestId('checkpoint-result-rewind-again'));
      expect(await screen.findByTestId('checkpoint-preview')).toBeInTheDocument();
      expect(host.current?.sent('checkpoint:preview')).toHaveLength(2);
    });

    it('undoes the rewind just made, typed, its automation accepted only when ticked', async () => {
      render(<CheckpointPage />);
      answerList();
      await rewind();
      act(() =>
        host.current?.answer('checkpoint:rewind', 'checkpoint:rewind:response', {
          result: rewindResult({
            undo: {
              until: '2026-11-06T14:02:00.000Z',
              cannot: [
                { objectApiName: 'OpportunityLineItem', count: 3 },
                { objectApiName: 'Case', count: 2, reason: 'deletedBeforeParent' },
              ],
            },
          }),
          operationId: 'op-rewind',
        }),
      );
      fireEvent.click(await screen.findByTestId('checkpoint-result-undo-open'));
      expect(screen.getByTestId('danger-title').textContent).toBe(
        'Undo the last rewind of DEV-SB?',
      );
      // What it does, then what stays; the rules behind the two under Details.
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveTextContent(
        'Puts DEV-SB back as the rewind found it: what it deleted comes back from the recycle bin, what it wrote over gets its values from before, and what it brought back or made again is deleted.',
      );
      expect(screen.getByTestId('checkpoint-undo-stays')).toHaveTextContent(
        'Stays as it is: what anyone changed in DEV-SB since the rewind.',
      );
      const more = screen.getByTestId('danger-more') as HTMLDetailsElement;
      expect(more.open).toBe(false);
      // What it keeps of others' changes, up to the write of each record.
      expect(more).toHaveTextContent(
        'What anyone changed in DEV-SB since the rewind, or someone else while it was still writing, stays as it is: each record given its values back is checked again right before it is written, and DEV-SB refuses the write of one changed in between.',
      );
      // The margin it reads the end of the rewind with, said before it is asked.
      expect(more).toHaveTextContent(
        "A change made less than 10 seconds after the rewind's last write, by the user it wrote as, is taken for the rewind's own and undone with it.",
      );
      expect(
        within(screen.getByTestId('checkpoint-undo-cannot'))
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([
        'Undo could not bring back 3 OpportunityLineItem records this rewind deleted: Salesforce undeletes them only with their parent record.',
        'Undo could not bring back 2 Case records this rewind deleted before a record they point at, which the rewind deleted next: Salesforce cannot bring them back after that.',
      ]);
      const box = screen.getByRole('checkbox', {
        name: 'Undo even though DEV-SB runs automation as records are updated, deleted or brought back',
      });
      expect(box).not.toBeChecked();
      fireEvent.click(box);
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId: 'rw-20261022-140100-c3d4',
        acceptAutomation: true,
      });
      expect(await screen.findByRole('button', { name: 'Stop the undo' })).toBeInTheDocument();
      // An undo's own result carries no Undo.
      act(() =>
        host.current?.answer('checkpoint:undo', 'checkpoint:undo:response', {
          result: withoutUndo(rewindResult()),
          operationId: 'op-undo',
        }),
      );
      expect(await screen.findByTestId('checkpoint-result-headline')).toHaveTextContent(
        'DEV-SB is back as it was before its last rewind.',
      );
    });

    it('undoes the org’s last rewind from its line in the list, unticked', () => {
      render(<CheckpointPage />);
      answerList([
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId: 'rw-20261022-100000-beef',
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          { undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' } },
        ),
      ]);
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      expect(screen.queryByTestId('checkpoint-undo-cannot')).toBeNull();
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId: 'rw-20261022-100000-beef',
        acceptAutomation: false,
      });
    });

    it('offers the emails of an undo their own box, unticked, which the automation’s never stands for', () => {
      render(<CheckpointPage />);
      answerList([
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId: 'rw-20261022-100000-beef',
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          { undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' } },
        ),
      ]);
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      expect(screen.getByTestId('checkpoint-undo-accept-emails')).not.toBeChecked();
      expect(
        screen.getByTestId('checkpoint-undo-accept-emails').closest('label'),
      ).toHaveTextContent(
        'Undo even though DEV-SB delivers every email its automation sends as the undo writes, or would not say whether it does',
      );
      // The automation's box lets what fires run, and never lets the emails out.
      fireEvent.click(screen.getByTestId('checkpoint-undo-accept-automation'));
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId: 'rw-20261022-100000-beef',
        acceptAutomation: true,
      });
    });

    it('sends the acceptance of the emails of an undo once their box is ticked', () => {
      render(<CheckpointPage />);
      answerList([
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId: 'rw-20261022-100000-beef',
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          { undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' } },
        ),
      ]);
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      fireEvent.click(screen.getByTestId('checkpoint-undo-accept-emails'));
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId: 'rw-20261022-100000-beef',
        acceptAutomation: false,
        acceptEmails: true,
      });
    });

    it('names what DataOps masked and erased since the rewind, and waits for their boxes', () => {
      const rewindId = 'rw-20261022-100000-beef';
      const listed = (undo: object = {}) => [
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId,
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          { undo: { rewindId, until: '2026-11-06T10:05:00.000Z', ...undo } },
        ),
      ];
      const since = {
        maskedSince: { fields: ['Contact.Email'], at: '2026-10-22T14:09:00.000Z' },
        erasedSince: { objects: ['Contact'], at: '2026-10-22T15:00:00.000Z' },
      };
      render(<CheckpointPage />);
      answerList(listed());
      const asked = host.current?.sent('checkpoint:list').length ?? 0;
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      expect(screen.queryByTestId('checkpoint-undo-masked-since')).toBeNull();
      // Masked after the page read its list: Undo reads it again.
      expect(host.current?.sent('checkpoint:list')).toHaveLength(asked + 1);
      answerList(listed(since));
      expect(screen.getByTestId('checkpoint-undo-masked-since')).toHaveTextContent('Contact.Email');
      expect(screen.getByTestId('checkpoint-undo-erased-since')).toHaveTextContent('Contact');
      confirmTyped();
      expect(host.current?.sent('checkpoint:undo')).toEqual([]);
      expect(screen.getByTestId('danger-held')).toHaveTextContent('tick each box about DataOps');
      fireEvent.click(screen.getByTestId('checkpoint-undo-accept-unmask'));
      expect(screen.getByTestId('danger-confirm-btn')).toBeDisabled();
      fireEvent.click(screen.getByTestId('checkpoint-undo-accept-erased'));
      expect(screen.queryByTestId('danger-held')).toBeNull();
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId,
        acceptAutomation: false,
        acceptUnmask: true,
        maskedShownAt: since.maskedSince.at,
        acceptErased: true,
        erasedShownAt: since.erasedSince.at,
      });
    });

    it('asks again for a box ticked before the list was read again, a masking having ended since', async () => {
      const rewindId = 'rw-20261022-100000-beef';
      const listed = (at: string, ...fields: string[]) => [
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId,
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          { undo: { rewindId, until: '2026-11-06T10:05:00.000Z', maskedSince: { fields, at } } },
        ),
      ];
      render(<CheckpointPage />);
      answerList(listed('2026-10-22T14:09:00.000Z', 'Contact.Email'));
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      fireEvent.click(screen.getByTestId('checkpoint-undo-accept-unmask'));
      expect(screen.queryByTestId('danger-held')).toBeNull();

      answerList(listed('2026-10-22T15:00:00.000Z', 'Contact.Email', 'Contact.Phone'));

      expect(screen.getByTestId('checkpoint-undo-accept-unmask')).not.toBeChecked();
      expect(screen.getByTestId('checkpoint-undo-unmask-unticked')).toHaveTextContent(
        'what DataOps masked has changed since you ticked it',
      );
      expect(screen.getByTestId('danger-held')).toBeInTheDocument();
      confirmTyped();
      expect(host.current?.sent('checkpoint:undo')).toEqual([]);
      fireEvent.click(screen.getByTestId('checkpoint-undo-accept-unmask'));
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toMatchObject({
        acceptUnmask: true,
        maskedShownAt: '2026-10-22T15:00:00.000Z',
      });

      // Masked again as the name was typed: said as the page says it, not as a command line does.
      act(() =>
        host.current?.answer('checkpoint:undo', 'checkpoint:error', {
          message: 'host words, --accept-unmask',
          code: 'REWIND_PREDATES_ERASURE',
          retryable: false,
          reasons: [
            {
              code: 'maskedSince',
              names: ['Contact.Title'],
              at: '2026-10-22T16:00:00.000Z',
              afterList: true,
            },
          ],
        }),
      );
      const refused = (await screen.findByTestId('checkpoint-run-error')).textContent;
      expect(refused).toContain('masked Contact.Title after this rewind');
      expect(refused).toContain('That came after the list you accepted');
      expect(refused).not.toContain('host words');
    });

    it('asks again unticked, what was accepted of one undo said of no other', () => {
      render(<CheckpointPage />);
      const entries = [
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId: 'rw-20261022-100000-beef',
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          {
            undo: {
              rewindId: 'rw-20261022-100000-beef',
              until: '2026-11-06T10:05:00.000Z',
              maskedSince: { fields: ['Contact.Email'], at: '2026-10-22T14:09:00.000Z' },
            },
          },
        ),
      ];
      answerList(entries);
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      fireEvent.click(screen.getByTestId('checkpoint-undo-accept-unmask'));
      expect(screen.getByTestId('checkpoint-undo-accept-unmask')).toBeChecked();
      fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      expect(screen.getByTestId('checkpoint-undo-accept-unmask')).not.toBeChecked();
    });

    it('undoes muted once the box of its confirmation is ticked, read as the undo starts', () => {
      render(<CheckpointPage />);
      answerList([
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId: 'rw-20261022-100000-beef',
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          { undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' } },
        ),
      ]);
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      expect(screen.getByTestId('checkpoint-undo-mute-toggle')).not.toBeChecked();
      expect(screen.getByTestId('checkpoint-undo-mute-at-start').textContent).toMatch(
        /^What it silences is read from DEV-SB as the run starts/,
      );
      fireEvent.click(screen.getByTestId('checkpoint-undo-mute-toggle'));
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId: 'rw-20261022-100000-beef',
        acceptAutomation: false,
        muteAutomation: true,
      });
    });

    it('asks for the rewind, and for the undo, again as each was confirmed once the job it waits for is said to have ended', async () => {
      const job = '750000000000001AAA';
      const refusal = {
        message: 'A Sync left a call without an answer in DEV-SB.',
        code: 'RUN_WRITING',
        retryable: false,
        unreadJobs: [job],
      };
      const undo = { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' };
      const list = [listEntry(readyCheckpoint(), { undo })];
      render(<CheckpointPage />);
      answerList(list);
      await rewind();
      const asked = host.current?.lastPayload('checkpoint:rewind');
      act(() => host.current?.answer('checkpoint:rewind', 'checkpoint:error', refusal));
      fireEvent.click(await screen.findByTestId('unread-jobs-ended'));
      expect(host.current?.sent('checkpoint:rewind')).toHaveLength(2);
      expect(host.current?.lastPayload('checkpoint:rewind')).toEqual({
        ...(asked as object),
        acceptUnreadJobs: [job],
      });

      act(() => host.current?.answer('checkpoint:rewind', 'checkpoint:error', refusal));
      fireEvent.click(screen.getByTestId('checkpoint-run-done'));
      fireEvent.click(await screen.findByTestId(`checkpoint-undo-${ID}`));
      confirmTyped();
      act(() => host.current?.answer('checkpoint:undo', 'checkpoint:error', refusal));
      fireEvent.click(await screen.findByTestId('unread-jobs-ended'));
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId: undo.rewindId,
        acceptAutomation: false,
        acceptUnreadJobs: [job],
      });
    });

    it('offers no mute on the undo to a user the org says cannot assign permission sets, says why, and undoes unmuted', () => {
      render(<CheckpointPage />);
      answerList([
        listEntry(
          readyCheckpoint({
            lastRewind: {
              rewindId: 'rw-20261022-100000-beef',
              endedAt: '2026-10-22T12:05:00.000Z',
              undoUntil: '2026-11-06T10:05:00.000Z',
            },
          }),
          { undo: { rewindId: 'rw-20261022-100000-beef', until: '2026-11-06T10:05:00.000Z' } },
        ),
      ]);
      fireEvent.click(screen.getByTestId(`checkpoint-undo-${ID}`));
      fireEvent.click(screen.getByTestId('checkpoint-undo-mute-toggle'));
      expect(host.current?.lastPayload('org:assign-right')).toEqual({ orgId: 'org-dev' });

      act(() =>
        host.current?.answer('org:assign-right', 'org:assign-right:response', {
          orgId: 'org-dev',
          cannotAssign: true,
        }),
      );

      expect(screen.queryByTestId('checkpoint-undo-mute-toggle')).toBeNull();
      expect(screen.getByTestId('checkpoint-undo-mute-no-right').textContent).toMatch(
        /^Muting isn't offered: it assigns permission sets to the user the run writes as in DEV-SB/,
      );
      confirmTyped();
      expect(host.current?.lastPayload('checkpoint:undo')).toEqual({
        fromPage: true,
        checkpointId: ID,
        rewindId: 'rw-20261022-100000-beef',
        acceptAutomation: false,
      });
    });

    it('says a rewind whose mute the org refused in the interface language, nothing written', async () => {
      render(<CheckpointPage />);
      answerList();
      await rewind();
      act(() =>
        host.current?.answer('checkpoint:rewind', 'checkpoint:error', {
          message:
            'The target is a production org: its automation is never muted there. Nothing was written.',
          code: 'MUTE',
          retryable: false,
        }),
      );

      expect(screen.getByTestId('checkpoint-run-error').textContent).toContain(
        "The org's automation couldn't be muted, so nothing was written: The target is a production org",
      );
    });

    it('stops comparing fields chosen from the list, and lists the org again', async () => {
      render(<CheckpointPage />);
      answerList();
      fireEvent.click(screen.getByTestId(`checkpoint-stop-comparing-${ID}`));
      fireEvent.click(await screen.findByTestId('checkpoint-stop-comparing-Contact.LastName'));
      fireEvent.click(screen.getByTestId('checkpoint-stop-comparing-save'));
      expect(host.current?.lastPayload('checkpoint:ignore-fields')).toEqual({
        checkpointId: ID,
        fields: ['Contact.LastName'],
      });
      act(() =>
        host.current?.answer('checkpoint:ignore-fields', 'checkpoint:ignore-fields:response', {
          checkpoint: readyCheckpoint({ ignoredFields: ['Contact.LastName'] }),
        }),
      );
      expect(host.current?.sent('checkpoint:list')).toHaveLength(2);
      expect(screen.queryByTestId('checkpoint-stop-comparing-fields')).toBeNull();
    });
  });

  it('opens on a take when Home asked for one, and clears the ask', async () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', takeCheckpoint: true },
    });
    render(<CheckpointPage />);
    expect(await screen.findByTestId('checkpoint-take')).toBeInTheDocument();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('opens on a take of the org a run’s Take a checkpoint now named and selected', async () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', takeCheckpoint: true, targetOrgId: 'org-dev' },
    });
    render(<CheckpointPage />);
    expect(await screen.findByTestId('checkpoint-take')).toBeInTheDocument();
    expect(host.current?.lastPayload('checkpoint:scope')).toMatchObject({ orgId: 'org-dev' });
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('opens on a take named and kept as the Back into service page asked, and clears the ask', async () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: {
        route: 'checkpoint',
        takeCheckpoint: true,
        targetOrgId: 'org-dev',
        checkpointName: "Testers' start",
        checkpointKeepDays: 0,
      },
    });
    render(<CheckpointPage />);
    expect(await screen.findByTestId('checkpoint-take-name')).toHaveValue("Testers' start");
    expect(screen.getByTestId('checkpoint-take-keep')).toBeChecked();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('opens on a take when a name or days alone are asked of one', async () => {
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', checkpointName: 'Before refresh' },
    });
    render(<CheckpointPage />);
    expect(await screen.findByTestId('checkpoint-take-name')).toHaveValue('Before refresh');
    expect(screen.getByTestId('checkpoint-take-keep')).not.toBeChecked();
  });

  it('opens on the list of the org selected when it is not the org the take was asked for', () => {
    useOrgStore.setState({
      orgs: [developerOrg(), developerOrg({ id: 'org-other', alias: 'OTHER-SB' })],
      selectedOrgId: 'org-dev',
    });
    useAppStore.setState({
      currentRoute: 'checkpoint',
      navigationIntent: { route: 'checkpoint', takeCheckpoint: true, targetOrgId: 'org-other' },
    });
    render(<CheckpointPage />);
    expect(screen.queryByTestId('checkpoint-take')).toBeNull();
    expect(host.current?.sent('checkpoint:scope')).toEqual([]);
    answerList();
    expect(screen.getByRole('heading', { name: 'Checkpoints of DEV-SB' })).toBeInTheDocument();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  describe('Export… and Import…', () => {
    /** Every value the page sent, at any depth, that looks like a place on a disk. */
    function pathsSent(): string[] {
      const found: string[] = [];
      const walk = (value: unknown): void => {
        if (typeof value === 'string') {
          if (/[\\/]|^[A-Za-z]:/.test(value)) found.push(value);
        } else if (value && typeof value === 'object') {
          Object.values(value).forEach(walk);
        }
      };
      for (const message of host.current?.sent() ?? []) {
        walk((message as { payload?: unknown }).payload);
      }
      return found;
    }

    /** Everything the page could keep a key in once its dialog is gone. */
    function kept(): string {
      return JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        useAppStore.getState(),
        useOrgStore.getState(),
        useNotificationStore.getState(),
        document.body.textContent,
      ]);
    }

    it('exports the checkpoint of the row by its id alone, shows its key once, and keeps it nowhere once Done', async () => {
      const setState = vi.spyOn(host.current!.api, 'setState');
      render(<CheckpointPage />);
      answerList();
      const exportButton = screen.getByTestId(`checkpoint-export-${ID}`);
      exportButton.focus();
      fireEvent.click(exportButton);
      expect(host.current?.lastPayload('checkpoint:export')).toEqual({ checkpointId: ID });
      // The save dialog is the extension's: the page waits on it, its Export… busy.
      expect(exportButton).toHaveAttribute('aria-busy', 'true');
      act(() =>
        host.current?.answer('checkpoint:export', 'checkpoint:export:response', exportAnswer()),
      );

      expect(await screen.findByTestId('checkpoint-export-key')).toHaveTextContent(SHOWN_KEY);
      expect(screen.getByRole('heading', { name: '“Before UAT” exported' })).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('checkpoint-export-done'));

      await waitFor(() => expect(screen.queryByTestId('checkpoint-export-key')).toBeNull());
      expect(kept().includes(SHOWN_KEY)).toBe(false);
      expect(JSON.stringify(setState.mock.calls).includes(SHOWN_KEY)).toBe(false);
      expect(exportButton).not.toHaveAttribute('aria-busy');
      // A second export is a new file under a new key: nothing of the first is shown again.
      fireEvent.click(exportButton);
      expect(host.current?.sent('checkpoint:export')).toHaveLength(2);
      expect(screen.queryByTestId('checkpoint-export-key')).toBeNull();
      expect(pathsSent()).toEqual([]);
    });

    it('says nothing of a save dialog closed, and offers Export… again', () => {
      render(<CheckpointPage />);
      answerList();
      fireEvent.click(screen.getByTestId(`checkpoint-export-${ID}`));
      act(() =>
        host.current?.answer('checkpoint:export', 'checkpoint:export:response', {
          status: 'cancelled',
          checkpointId: ID,
        }),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByTestId('checkpoint-change-error')).toBeNull();
      expect(screen.getByTestId(`checkpoint-export-${ID}`)).not.toHaveAttribute('aria-busy');
    });

    it('says why an export was refused', () => {
      render(<CheckpointPage />);
      answerList();
      fireEvent.click(screen.getByTestId(`checkpoint-export-${ID}`));
      const said =
        "The checkpoint 'Before UAT' is being taken, or its take never ended: it can be exported once taken, or deleted.";
      act(() => host.current?.fail('checkpoint:export', { code: 'TAKING', message: said }));
      expect(screen.getByTestId('checkpoint-change-error')).toHaveTextContent(
        'The checkpoint “Before UAT” is being taken, or its take never ended: it can be used once taken, or deleted.',
      );
      expect(screen.queryByTestId('checkpoint-export-key')).toBeNull();
    });

    it('offers Import… beside Take a checkpoint, and reads the file the extension’s open dialog picks, naming no path', async () => {
      render(<CheckpointPage />);
      answerList();
      fireEvent.click(screen.getByTestId('checkpoint-import-open'));
      expect(host.current?.sent('checkpoint:import-read')).toHaveLength(1);
      expect(host.current?.lastPayload('checkpoint:import-read')).toBeUndefined();
      act(() =>
        host.current?.answer(
          'checkpoint:import-read',
          'checkpoint:import-read:response',
          importReadAnswer(),
        ),
      );
      expect(await screen.findByTestId('checkpoint-import-facts')).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Key the file was exported with'), {
        target: { value: SHOWN_KEY },
      });
      fireEvent.click(screen.getByTestId('checkpoint-import-confirm'));
      expect(host.current?.lastPayload('checkpoint:import')).toEqual({
        token: importReadAnswer().token,
        orgId: 'org-dev',
        key: SHOWN_KEY,
        keepDays: 30,
      });
      expect(pathsSent()).toEqual([]);
    });

    it('says an import the org refused before any key, in the extension’s words', () => {
      render(<CheckpointPage />);
      answerList();
      fireEvent.click(screen.getByTestId('checkpoint-import-open'));
      const said =
        'An import needs a user with View All Data and Modify All Data in DEV-SB: this machine never holds what its user could not see in the org. Nothing was imported.';
      act(() =>
        host.current?.fail('checkpoint:import-read', { code: 'PERMISSIONS', message: said }),
      );
      expect(screen.getByTestId('checkpoint-change-error')).toHaveTextContent(said);
      expect(screen.queryByTestId('checkpoint-import-facts')).toBeNull();
    });

    it('imports a first checkpoint from the empty state, reads the list again, and keeps saying it was imported as the list appears', async () => {
      render(<CheckpointPage />);
      answerList([]);
      fireEvent.click(screen.getByTestId('checkpoint-import-open'));
      act(() =>
        host.current?.answer(
          'checkpoint:import-read',
          'checkpoint:import-read:response',
          importReadAnswer(),
        ),
      );
      fireEvent.change(await screen.findByLabelText('Key the file was exported with'), {
        target: { value: SHOWN_KEY },
      });
      fireEvent.click(screen.getByTestId('checkpoint-import-confirm'));
      const lists = host.current?.sent('checkpoint:list').length ?? 0;
      act(() =>
        host.current?.answer('checkpoint:import', 'checkpoint:import:response', {
          checkpoint: readyCheckpoint(),
          outcome: 'imported',
        }),
      );
      expect(host.current?.sent('checkpoint:list').length).toBe(lists + 1);
      answerList();
      expect(screen.getByTestId(`checkpoint-row-${ID}`)).toBeInTheDocument();
      expect(screen.getByTestId('checkpoint-import-outcome')).toHaveTextContent(
        'Imported “Before UAT”',
      );
      fireEvent.click(screen.getByTestId('checkpoint-import-done'));
      await waitFor(() => expect(screen.queryByTestId('checkpoint-import-outcome')).toBeNull());
      expect(kept().includes(SHOWN_KEY)).toBe(false);
    });
  });

  describe('a replay in another org', () => {
    const QA = developerOrg({
      id: 'org-qa',
      alias: 'QA',
      orgType: 'Scratch',
      orgId: '00D000000000022EAA',
    });

    /**
     * Wait for the replay's own chunk, fetched the first time it opens, for
     * however long it takes to load. Looked for within the one second a
     * findBy… waits, the replay was not there yet under coverage on a loaded
     * runner, whose import of the chunk took longer.
     */
    async function replayLoaded(): Promise<void> {
      await act(async () => {
        await import('./ReplayCheckpoint');
      });
    }

    it('opens the replay of a checkpoint of the sandbox before its refresh from its row, and comes back to the list read again', async () => {
      useOrgStore.setState({
        orgs: [developerOrg({ orgType: 'Sandbox' }), QA],
        selectedOrgId: 'org-dev',
      });
      render(<CheckpointPage />);
      answerList([listEntry(readyCheckpoint(), { valid: false, why: 'refreshed' })]);
      fireEvent.click(screen.getByTestId(`checkpoint-replay-${ID}`));
      await replayLoaded();
      const heading = await screen.findByRole('heading', {
        name: 'Replay “Before UAT” into an org',
      });
      await waitFor(() => expect(heading).toHaveFocus());
      const lists = host.current?.sent('checkpoint:list').length ?? 0;
      fireEvent.click(screen.getByTestId('checkpoint-replay-close'));
      expect(screen.getByTestId('checkpoint-list')).toBeInTheDocument();
      expect(host.current?.sent('checkpoint:list').length).toBeGreaterThan(lists);
    });

    it('opens on the replay Home asked for, once the list says the checkpoint is there', async () => {
      useOrgStore.setState({
        orgs: [developerOrg({ orgType: 'Sandbox' }), QA],
        selectedOrgId: 'org-dev',
      });
      useAppStore.setState({
        currentRoute: 'checkpoint',
        navigationIntent: { route: 'checkpoint', replayCheckpointId: ID },
      });
      render(<CheckpointPage />);
      answerList([listEntry(readyCheckpoint(), { valid: false, why: 'refreshed' })]);
      await replayLoaded();
      expect(await screen.findByTestId('checkpoint-replay')).toBeInTheDocument();
    });

    it('opens no replay of a checkpoint that does not read, which the list keeps', () => {
      useAppStore.setState({
        currentRoute: 'checkpoint',
        navigationIntent: { route: 'checkpoint', replayCheckpointId: 'ck-20261019-090000-dead' },
      });
      render(<CheckpointPage />);
      answerList([listEntry(null, { valid: false, why: 'damaged' })]);
      expect(screen.queryByTestId('checkpoint-replay')).toBeNull();
      expect(screen.getByTestId('checkpoint-list')).toBeInTheDocument();
    });
  });
});
