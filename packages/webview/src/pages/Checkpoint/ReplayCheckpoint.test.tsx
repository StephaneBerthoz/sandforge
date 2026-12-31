import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type {
  CheckpointListEntry,
  CheckpointReplaySummary,
  FrozenLoadPlanInfo,
  FrozenLoadReportInfo,
  FrozenReplayInfo,
  OrgCheckpoint,
} from '@sandforge/shared';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import {
  developerOrg,
  fakeHost,
  listEntry,
  polyfillDialog,
  readyCheckpoint,
} from './testing/checkpointFixtures';
import type { FakeHost } from './testing/checkpointFixtures';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { ReplayCheckpoint } from './ReplayCheckpoint';

const ID = 'ck-20261020-140512-a1b2';
const SOURCE = '00Dxx0000001234AAA';

/** The sandbox the page lists the checkpoint under: refreshed since, it is another org now. */
const DEV = developerOrg({ id: 'org-dev', alias: 'DEV-SB', orgType: 'Sandbox' });
/** A scratch org to replay into. */
const QA = developerOrg({
  id: 'org-qa',
  alias: 'QA',
  orgType: 'Scratch',
  orgId: '00D000000000022EAA',
});

/** A sandbox marked Staging, a UAT that may hold real data. */
const UAT = developerOrg({
  id: 'org-uat',
  alias: 'UAT',
  orgType: 'Sandbox',
  staging: true,
  orgId: '00D000000000055EAA',
});

/** A sandbox's checkpoint, with its data storage, or none before 1.81. */
function sandboxCheckpoint(dataStorageMaxMB?: number): OrgCheckpoint {
  const base = readyCheckpoint();
  return readyCheckpoint({
    org: {
      ...base.org,
      isSandbox: true,
      organizationType: 'Enterprise Edition',
      tier: 'sandbox',
      ...(dataStorageMaxMB !== undefined ? { dataStorageMaxMB } : {}),
    },
  });
}

type Entry = CheckpointListEntry & { checkpoint: OrgCheckpoint };

/** The checkpoint of the sandbox before its refresh. */
function refreshedEntry(
  checkpoint = sandboxCheckpoint(200),
  more: Partial<CheckpointListEntry> = {},
): Entry {
  return listEntry(checkpoint, {
    valid: false,
    why: 'refreshed',
    refreshedAt: '2026-10-21T08:00:00.000Z',
    ...more,
  }) as Entry;
}

/** What a simulation answers: Accounts and Contacts to create, the replay's summary beside. */
function planAnswer(): { plan: FrozenLoadPlanInfo; replay: FrozenReplayInfo } {
  const summary: CheckpointReplaySummary = {
    records: { toCreate: 2412, linkedById: 0, linkedByKey: 0, refusedBeforeWrite: 0 },
    owners: {
      kept: 0,
      toRunningUser: 2412,
      reasons: { notInTarget: 2412, inactive: 0, queueMissing: 0 },
    },
    recordTypes: [],
    notReplayed: [{ object: 'ContentDocument', records: 2, reason: 'fileContentNotKept' }],
    lookupsEmptied: [],
    refused: [],
    fieldsNotInTarget: [],
    currencies: { refused: [] },
    masked: { fields: [] },
    contactPoints: 'neutralized',
    degraded: [],
    auditDates: 'new',
  };
  return {
    plan: {
      orgId: 'org-dev',
      mode: { pilot: false, reload: false },
      plannedAt: '2026-10-22T14:06:00.000Z',
      perObject: [
        {
          objectApiName: 'Account',
          fromFiles: 400,
          toInsert: 400,
          reusedByKeys: 0,
          reusedFromCatalog: 0,
          fieldsDropped: 0,
          picklistsRewritten: 0,
          notSent: 0,
          toPurge: 0,
          toDeactivate: 0,
        },
        {
          objectApiName: 'Contact',
          fromFiles: 2012,
          toInsert: 2012,
          reusedByKeys: 0,
          reusedFromCatalog: 0,
          fieldsDropped: 1,
          picklistsRewritten: 0,
          notSent: 0,
          toPurge: 0,
          toDeactivate: 0,
        },
      ],
      excludedObjects: [],
      removals: [],
      placeholders: [],
      requiredDefaults: [],
      recordTypeIssues: 0,
      personContacts: 0,
      earlierLoads: 0,
    },
    replay: {
      checkpoint: {
        checkpointId: ID,
        name: 'Before UAT',
        organizationId: SOURCE,
        takenAt: '2026-10-20T14:06:03.000Z',
        tier: 'sandbox',
        annex: true,
      },
      target: { organizationId: '00D000000000044EAA', name: 'DEV-SB' },
      choices: {
        owners: 'same',
        customSettings: false,
        mask: false,
        contactPoints: 'neutralized',
        objects: [],
        excluded: [],
        link: [],
      },
      summary,
      filesLeft: [{ objectApiName: 'ContentDocument', name: 'Quote.pdf' }],
      requests: 5,
    },
  };
}

/** What a replay's load answers once it wrote everything. */
function reportAnswer(): { report: FrozenLoadReportInfo; replay: FrozenReplayInfo } {
  const { replay } = planAnswer();
  return {
    report: {
      status: 'completed',
      orgId: 'org-dev',
      mode: { pilot: false, reload: false },
      startedAt: '2026-10-22T14:07:00.000Z',
      durationMs: 9000,
      alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
      placeholders: [],
      requiredDefaults: [],
      perObject: [
        {
          objectApiName: 'Account',
          fromFiles: 400,
          inserted: 400,
          reused: 0,
          skippedDuplicates: [],
          failed: [],
        },
        {
          objectApiName: 'Contact',
          fromFiles: 2012,
          inserted: 2012,
          reused: 0,
          skippedDuplicates: [],
          failed: [],
        },
      ],
      pass2: { resolved: 0, unresolved: [] },
      personContact: { restored: 0, unresolved: [] },
      purge: { deleted: {}, deactivated: {}, failures: [] },
      mappingPath: 'mapping',
      contractPath: 'contract',
    },
    replay,
  };
}

function renderReplay(entry: Entry = refreshedEntry(), more: { onRewind?: () => void } = {}) {
  const onClose = vi.fn();
  const onChanged = vi.fn();
  render(
    <ReplayCheckpoint org={DEV} entry={entry} onClose={onClose} onChanged={onChanged} {...more} />,
  );
  return { onClose, onChanged };
}

/** Answer the page's last simulation. */
function answerPlan(answer = planAnswer()): void {
  act(() => host.current?.answer('frozen:load:preview', 'frozen:load:preview:response', answer));
}

describe('ReplayCheckpoint', () => {
  beforeEach(() => {
    host.current = fakeHost();
    polyfillDialog();
    useOrgStore.setState({ orgs: [DEV, QA], selectedOrgId: 'org-dev' });
  });
  afterEach(() => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('opens on the sandbox the checkpoint was of, refreshed since, and says what a replay creates and never touches', () => {
    renderReplay();
    expect(screen.getByRole('heading', { name: 'Replay “Before UAT” into an org' })).toHaveFocus();
    expect(screen.getByTestId('checkpoint-replay-refreshed').textContent).toBe(
      'DEV-SB is the sandbox this checkpoint was taken of, refreshed on Oct 21, 2026: its records come back into it with new Ids.',
    );
    expect(screen.getByTestId('checkpoint-replay-intro').textContent).toBe(
      'Replaying creates in DEV-SB a copy of the records of this checkpoint, parents before children, with new Ids. Nothing DEV-SB holds is changed or deleted. A checkpoint keeps no file’s content: files do not follow. The records of a replay can be deleted afterwards.',
    );
    expect(screen.getByTestId('checkpoint-replay-mask')).not.toBeChecked();
  });

  it('says one record as one, where a checkpoint holds a single one', () => {
    const entry = refreshedEntry();
    const [first] = entry.checkpoint!.objects;
    renderReplay({
      ...entry,
      checkpoint: { ...entry.checkpoint!, objects: [{ ...first, records: 1 }] },
    } as Entry);
    expect(screen.getByTestId('checkpoint-replay-facts').textContent).toMatch(/ · 1 record$/);
  });

  it('names the target picked once its session has ended, the only one there is included', () => {
    renderReplay();
    for (const orgs of [
      [{ ...DEV, status: 'expired' as const }, QA],
      [{ ...DEV, status: 'expired' as const }],
    ]) {
      act(() => useOrgStore.setState({ orgs }));
      const picker = screen.getByTestId('checkpoint-replay-target');
      expect(picker.textContent).toContain('DEV-SB');
      expect(picker.getAttribute('aria-label')).toContain('Session expired');
    }
  });

  it('goes back to the list from ← Checkpoints above its heading, held while the replay runs', () => {
    const { onClose } = renderReplay();
    const back = screen.getByTestId('checkpoint-replay-close');
    expect(back).toHaveAccessibleName('Checkpoints');
    expect(
      back.compareDocumentPosition(screen.getByRole('heading', { level: 2 })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    expect(back).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(back);
    expect(onClose).not.toHaveBeenCalled();
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', reportAnswer()));
    fireEvent.click(back);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says by field, of its simulation and once it ran, the picklist values the org does not take, the defaults given, and the fields it refused as they were written', () => {
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    const planned = planAnswer();
    planned.plan.picklistValuesRewritten = [
      { objectApiName: 'Account', field: 'Tier__c', scope: 'global', records: 3 },
      {
        objectApiName: 'Account',
        field: 'Kind__c',
        scope: 'empty',
        records: 1,
        replacedWith: 'First',
      },
    ];
    planned.plan.requiredDefaults = [
      { objectApiName: 'Account', field: 'Site', affectedRecords: 2 },
    ];
    answerPlan(planned);
    const rows = () =>
      screen.getAllByTestId('frozen-picklist-values-row').map((row) => row.textContent);
    expect(rows()).toEqual([
      "Account.Tier__c on 3 records: not on the field's list, left out",
      'Account.Kind__c on 1 record: left empty, given “First”',
    ]);
    expect(screen.getByTestId('frozen-picklist-values').textContent).toContain('--replay-config');
    expect(screen.getByTestId('checkpoint-replay-plan-defaults').textContent).toContain(
      'Account.Site (2)',
    );

    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    const ran = reportAnswer();
    ran.report.alignment.adjustments = [1, 2, 3].map((n) => ({
      objectApiName: 'Account',
      field: 'Tier__c',
      referenceId: `Account-00000${n}`,
      value: 'Of the source alone',
      rule: { action: 'clear' },
      scope: 'global',
    }));
    ran.report.perObject[0].writtenWithoutFields = {
      rows: 1,
      fields: [
        { field: 'Kind__c', refusedBy: 'restricted-picklist', reason: 'bad value', rows: 1 },
      ],
    };
    ran.report.requiredDefaults = [
      { objectApiName: 'Account', field: 'Site', affectedRecords: 2, value: 'Our own' },
    ];
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', ran));

    expect(screen.getByTestId('checkpoint-replay-result-defaults').textContent).toContain(
      'Account.Site (2)',
    );
    expect(rows()).toContain("Account.Tier__c on 3 records: not on the field's list, left out");
    expect(
      screen.getByRole('region', { name: 'Picklist values not written as read' }),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('checkpoint-replay-result-written-without-row').textContent,
    ).toContain('Account.Kind__c — 1 record — a restricted picklist refused its value');
  });

  it('offers a sandbox marked Staging, marked so, simulates into it, and replays only once its name is typed, which goes with the replay', () => {
    useOrgStore.setState({ orgs: [DEV, QA, UAT], selectedOrgId: 'org-dev' });
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-target'));
    expect(screen.getByTestId('checkpoint-replay-target-option-org-uat-staging').textContent).toBe(
      'STAGING',
    );
    fireEvent.click(screen.getByTestId('checkpoint-replay-target-option-org-uat'));
    expect(screen.getByTestId('checkpoint-replay-target-staging').textContent).toBe('STAGING');
    expect(screen.getByTestId('checkpoint-replay-staging').textContent).toBe(
      'UAT is marked Staging and may hold real data: Replay asks you to type its name before it writes.',
    );

    // The simulation writes nothing: it goes without the name.
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    expect(host.current?.lastPayload('frozen:load:preview')).toMatchObject({
      targetOrgId: 'org-uat',
    });
    expect(
      (host.current?.lastPayload('frozen:load:preview')?.replay as Record<string, unknown>)
        .confirmStaging,
    ).toBeUndefined();
    answerPlan();

    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    expect(screen.getByTestId('danger-title').textContent).toBe(
      'Replay “Before UAT” into UAT, marked Staging?',
    );
    expect(screen.getByRole('dialog').textContent).toContain(
      'UAT is marked Staging: it may hold real data. The replay creates 2,412 records there',
    );
    // Closed, it replays nothing.
    fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
    expect(host.current?.sent('frozen:load')).toEqual([]);

    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'UA' } });
    expect(screen.getByTestId('danger-confirm-btn')).toBeDisabled();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'UAT' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(host.current?.lastPayload('frozen:load')).toMatchObject({
      targetOrgId: 'org-uat',
      replay: { organizationId: SOURCE, checkpointId: ID, confirmStaging: 'UAT' },
      maxRecords: 2412,
    });
  });

  it('keeps the keyboard on the replay under way and on its Stop, then puts it on its result', () => {
    renderReplay();
    pressFromTheKeyboard(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    expect(keyboardOn()).toBe('checkpoint-replay-simulate');
    pressFromTheKeyboard(screen.getByTestId('checkpoint-replay-run'));
    expect(keyboardOn()).toBe('checkpoint-replay-running-line');
    // Read object by object, it stays where it is.
    act(() =>
      host.current?.push('frozen:load:progress', {
        phase: 'insert',
        objectName: 'Account',
        status: 'started',
        progress: 40,
        message: 'host words',
      }),
    );
    expect(keyboardOn()).toBe('checkpoint-replay-running-line');
    pressFromTheKeyboard(screen.getByTestId('checkpoint-replay-stop'));
    expect(keyboardOn()).toBe('checkpoint-replay-stop');
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', reportAnswer()));
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Replayed into DEV-SB' }),
    );
  });

  it('hands the keyboard of a name typed to the replay under way, then to why it was refused', async () => {
    useOrgStore.setState({ orgs: [DEV, QA, UAT], selectedOrgId: 'org-dev' });
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-target'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-target-option-org-uat'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    pressFromTheKeyboard(screen.getByTestId('checkpoint-replay-run'));
    await confirmFromTheKeyboard('UAT');
    expect(keyboardOn()).toBe('checkpoint-replay-running-line');
    act(() =>
      host.current?.answer('frozen:load', 'frozen:load:error', {
        code: 'REPLAY_STAGING_UNCONFIRMED',
        message: 'host words',
        retryable: false,
        params: { target: 'UAT' },
      }),
    );
    expect(keyboardOn()).toBe('checkpoint-replay-error');
  });

  it('says a replay into a sandbox marked Staging refused for want of its name in its own words', () => {
    useOrgStore.setState({ orgs: [DEV, QA, UAT], selectedOrgId: 'org-dev' });
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-target'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-target-option-org-uat'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'UAT' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    act(() =>
      host.current?.answer('frozen:load', 'frozen:load:error', {
        code: 'REPLAY_STAGING_UNCONFIRMED',
        message: 'host words',
        retryable: false,
        params: { target: 'UAT' },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-error').textContent).toContain(
      'UAT is marked Staging, which may hold real data: a replay goes into it once its name is typed to confirm it. Nothing was read or written.',
    );
  });

  it('replays only after a simulation of the same choices, and asks for another once one changes', () => {
    renderReplay();
    expect(screen.getByTestId('checkpoint-replay-run')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('checkpoint-replay-hint').textContent).toBe(
      'Simulate first: nothing is written to DEV-SB until a simulation of these choices says what the replay does.',
    );

    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    expect(host.current?.lastPayload('frozen:load:preview')).toEqual({
      targetOrgId: 'org-dev',
      replay: {
        organizationId: SOURCE,
        checkpointId: ID,
        choices: {
          owners: 'same',
          customSettings: false,
          mask: false,
          contactPoints: 'neutralized',
          objects: [],
          excluded: [],
          link: [],
        },
      },
    });
    answerPlan();
    expect(screen.getByTestId('checkpoint-replay-run')).not.toHaveAttribute('aria-disabled');
    expect(screen.getByTestId('checkpoint-replay-plan-line-records').textContent).toBe(
      'Creates copies of 2,412 of its records in DEV-SB, parents first, with new Ids; nothing DEV-SB holds is changed or deleted.',
    );
    expect(screen.getByTestId('checkpoint-replay-plan-line-files-left').textContent).toContain(
      'Quote.pdf (ContentDocument)',
    );
    expect(screen.getByTestId('checkpoint-replay-plan-object-Contact').textContent).toBe(
      'Contact2,012010',
    );

    fireEvent.click(screen.getByTestId('checkpoint-replay-owners-me'));
    expect(screen.getByTestId('checkpoint-replay-run')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('checkpoint-replay-hint').textContent).toBe(
      'The choices changed since the simulation: simulate again before replaying into DEV-SB.',
    );
    expect(screen.queryByTestId('checkpoint-replay-plan')).toBeNull();
    expect(host.current?.sent('frozen:load')).toEqual([]);
  });

  it('holds the replay to the records its simulation counted, follows it, and says what it did', () => {
    const { onChanged } = renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-object-Contact'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-mute-toggle'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));

    expect(host.current?.lastPayload('frozen:load')).toEqual({
      targetOrgId: 'org-dev',
      replay: {
        organizationId: SOURCE,
        checkpointId: ID,
        choices: expect.objectContaining({ excluded: ['Contact'] }),
      },
      muteAutomation: true,
      maxRecords: 2412,
    });
    act(() =>
      host.current?.push('frozen:load:progress', {
        phase: 'insert',
        objectName: 'Account',
        status: 'started',
        progress: 40,
        message: 'host words',
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-running').textContent).toContain(
      'Replaying into DEV-SB…',
    );
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', reportAnswer()));
    expect(screen.getByTestId('checkpoint-replay-result-status').textContent).toBe(
      'The replay wrote what it was to.',
    );
    expect(screen.getByTestId('checkpoint-replay-result-object-Contact').textContent).toBe(
      'Contact2,01200',
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it('says which relations of emails it would leave out, their email going in without their address', () => {
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    const plan = planAnswer();
    plan.plan.perObject.push({
      ...plan.plan.perObject[0],
      objectApiName: 'EmailMessageRelation',
      fromFiles: 4,
      toInsert: 1,
      notSent: 3,
      emailRelationsWithoutAddress: 2,
      emailRelationsTiedToNobody: 1,
    });
    answerPlan(plan);

    expect(screen.getByTestId('checkpoint-replay-plan-email-relations').textContent).toMatch(
      /^Email relations not written, .*: 2\. /,
    );
    expect(
      screen.getByTestId('checkpoint-replay-plan-relations-tied-to-nobody').textContent,
    ).toMatch(/no match being found in the target.*1/);
  });

  it('says what the replay would give the relations the other org makes with their contact, and what it refused', () => {
    // Ended with errors for a role the other org refused, a replay whose
    // table counted no refusal named none.
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    const plan = planAnswer();
    plan.plan.perObject.push({
      ...plan.plan.perObject[0],
      objectApiName: 'AccountContactRelation',
      fromFiles: 3,
      toInsert: 0,
      writtenByThePlatform: 3,
      relationsToGive: { records: 2, fields: ['IsActive', 'Roles'] },
    });
    answerPlan(plan);
    expect(screen.getByTestId('forge-results-direct-relations').textContent).toContain(
      "Would be given the source's fields they lack (IsActive, Roles): 2.",
    );

    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    const answer = reportAnswer();
    answer.report.status = 'completed-with-errors';
    answer.report.perObject.push({
      objectApiName: 'AccountContactRelation',
      fromFiles: 3,
      inserted: 0,
      reused: 3,
      skippedDuplicates: [],
      failed: [],
      directRelations: {
        records: 3,
        given: 2,
        without: { records: 1, fields: ['Roles'], refusal: 'bad value for Roles' },
      },
    });
    answer.report.perObject.push({
      objectApiName: 'Task',
      fromFiles: 2,
      inserted: 0,
      reused: 2,
      writtenByThePlatform: 2,
      skippedDuplicates: [],
      failed: [],
      linkedWithout: [
        { field: 'Status', records: 1, why: 'refused', refusal: 'bad value: Waiting' },
      ],
    });
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', answer));
    expect(
      within(screen.getByTestId('checkpoint-replay-result-objects')).getByTestId(
        'forge-results-direct-relations',
      ).textContent,
    ).toContain('without Roles, which the target refused');
    expect(
      within(screen.getByTestId('checkpoint-replay-result-objects')).getByTestId('linked-without')
        .textContent,
    ).toContain('bad value: Waiting');
  });

  it('offers no mute into a target whose user the org says cannot assign permission sets, says why, and replays unmuted', () => {
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-mute-toggle'));
    expect(host.current?.lastPayload('org:assign-right')).toEqual({ orgId: 'org-dev' });

    act(() =>
      host.current?.answer('org:assign-right', 'org:assign-right:response', {
        orgId: 'org-dev',
        cannotAssign: true,
      }),
    );

    expect(screen.queryByTestId('checkpoint-replay-mute-toggle')).toBeNull();
    expect(screen.getByTestId('checkpoint-replay-mute-no-right').textContent).toMatch(
      /^Muting isn't offered: it assigns permission sets to the user the run writes as in DEV-SB/,
    );
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    expect(host.current?.lastPayload('frozen:load')).not.toHaveProperty('muteAutomation');
  });

  it('says a refusal for real data in its own words, and the box that lifts it masks the next simulation', () => {
    renderReplay(refreshedEntry(sandboxCheckpoint(5120)));
    // Ticked for the person: unticked, the extension refuses it.
    expect(screen.getByTestId('checkpoint-replay-mask')).toBeChecked();
    expect(screen.getByTestId('checkpoint-replay-mask-why').textContent).toBe(
      'This checkpoint is of a Partial Copy or Full sandbox (5,120 MB of data storage): it may hold real data, and goes into another org masked only.',
    );
    fireEvent.click(screen.getByTestId('checkpoint-replay-mask'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    act(() =>
      host.current?.answer('frozen:load:preview', 'frozen:load:preview:error', {
        code: 'REPLAY_REAL_DATA',
        message: 'host words',
        retryable: false,
        params: { checkpoint: 'Before UAT', target: 'DEV-SB', why: 'storage', mb: 5120 },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-refused').textContent).toContain(
      'This checkpoint is of a Partial Copy or Full sandbox (5,120 MB of data storage): it may hold real data, goes into another org masked only, and nothing was written. Tick Mask personal data, then simulate again.',
    );
    fireEvent.click(screen.getByTestId('checkpoint-replay-mask'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    expect(
      (host.current?.lastPayload('frozen:load:preview')?.replay as { choices: { mask: boolean } })
        .choices.mask,
    ).toBe(true);
  });

  it('says beside the fields the other org requires every other refusal the simulation found, as the command line does', () => {
    // Only the fields were said: the storage the replay would then meet was
    // found by the next simulation, once they were filled.
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    act(() =>
      host.current?.answer('frozen:load:preview', 'frozen:load:preview:error', {
        code: 'LOAD_CONFIG',
        message: 'host words',
        retryable: false,
        gaps: ['Account.Region__c'],
        refusedBeside: [
          {
            code: 'FROZEN_STORAGE_EXCEEDED',
            message: 'host words of the storage',
            orgId: 'org-dev',
            storage: { estimateMB: 13, remainingMB: 5, maxMB: 5 },
          },
          {
            code: 'SOME_LATER_GATE',
            message: 'The replay would be refused for a gate this page has no words of.',
          },
        ],
      }),
    );

    expect(screen.getByTestId('checkpoint-replay-refused').textContent).toContain(
      'Account.Region__c',
    );
    const beside = screen.getByTestId('checkpoint-replay-refused-beside');
    expect(beside.textContent).toContain('Beside those fields, the replay would be refused for:');
    expect(
      screen.getAllByTestId('checkpoint-replay-refused-beside-item').map((li) => li.textContent),
    ).toEqual([
      'The checkpoint’s records take about 13 MB of data storage, and DEV-SB has 5 MB left of 5 MB: the replay would stop part way through, and nothing was written. Untick some objects, or free data storage in DEV-SB.',
      'The replay would be refused for a gate this page has no words of.',
    ]);
  });

  it('says a replay refused for a call an earlier one left open in the language of the page', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      renderReplay();
      fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
      act(() =>
        host.current?.answer('frozen:load:preview', 'frozen:load:preview:error', {
          code: 'FROZEN_EARLIER_LOAD_OPEN',
          message:
            'The calls the earlier loads of this sas into DEV-SB were under way when they stopped ' +
            'could not be read (EACCES: permission denied): one of them may have left records in ' +
            'DEV-SB that no file names, which this load would write a second time. Nothing was ' +
            'written.',
          retryable: false,
        }),
      );
      await waitFor(() =>
        expect(screen.getByTestId('checkpoint-replay-refused').textContent).toContain(
          'Les appels que les chargements précédents de ce sas dans DEV-SB faisaient à leur arrêt ' +
            "n'ont pas pu être lus (EACCES: permission denied)",
        ),
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('holds Replay until each box about what DataOps masked and erased since is ticked, sends them with the replay, and says in its result what went', () => {
    const maskedSince = { fields: ['Contact.Email'], at: '2026-10-22T14:09:00.000Z' };
    const erasedSince = { objects: ['Contact'], at: '2026-10-23T08:00:00.000Z' };
    const answered = planAnswer();
    answered.replay.changedSince = {
      maskedSince,
      erasedSince,
      refusal: { code: 'REWIND_PREDATES_ERASURE', message: 'refused' },
    };
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan(answered);

    const run = screen.getByTestId('checkpoint-replay-run');
    expect(run).toHaveAttribute('aria-disabled', 'true');
    expect(run).toHaveAccessibleDescription(
      'The replay is refused until you accept what it sets up again: tick each box about DataOps below.',
    );
    fireEvent.click(run);
    fireEvent.click(screen.getByTestId('checkpoint-replay-accept-unmask'));
    fireEvent.click(run);
    expect(host.current?.sent('frozen:load')).toEqual([]);
    fireEvent.click(screen.getByTestId('checkpoint-replay-accept-erased'));
    expect(screen.queryByTestId('checkpoint-replay-hint')).toBeNull();

    // Another simulation is another question: its boxes start unticked.
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    expect(
      Object.keys(host.current?.lastPayload('frozen:load:preview')?.replay as object),
    ).not.toContain('acceptUnmask');
    answerPlan(answered);
    expect(screen.getByTestId('checkpoint-replay-accept-unmask')).not.toBeChecked();
    expect(screen.queryByTestId('checkpoint-replay-unmask-unticked')).toBeNull();
    fireEvent.click(screen.getByTestId('checkpoint-replay-accept-unmask'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-accept-erased'));

    fireEvent.click(run);
    expect(host.current?.lastPayload('frozen:load')).toMatchObject({
      replay: {
        checkpointId: ID,
        acceptUnmask: true,
        maskedShownAt: maskedSince.at,
        acceptErased: true,
        erasedShownAt: erasedSince.at,
      },
      maxRecords: 2412,
    });
    const report = reportAnswer();
    report.replay.changedSince = { maskedSince: { ...maskedSince, givenBack: true }, erasedSince };
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', report));
    expect(screen.getByTestId('checkpoint-replay-result-line-masked-since').textContent).toContain(
      'the replay gave its records in DEV-SB the values from before the masking.',
    );
    expect(screen.getByTestId('checkpoint-replay-result-line-erased-since')).toBeInTheDocument();
  });

  it('says a replay refused for a masking made after its simulation in its own words, and that another simulation asks for it', () => {
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    expect(screen.queryByTestId('checkpoint-replay-since')).toBeNull();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    expect(Object.keys(host.current?.lastPayload('frozen:load')?.replay as object)).not.toContain(
      'acceptUnmask',
    );
    act(() =>
      host.current?.answer('frozen:load', 'frozen:load:error', {
        code: 'REWIND_PREDATES_ERASURE',
        message: 'host words',
        retryable: false,
        params: { target: 'DEV-SB', fields: 'Contact.Email' },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-error').textContent).toContain(
      'the replay would set DEV-SB up with the values from before the masking. Nothing was written. Simulate again, then tick the box about it',
    );
    // The simulation that did not list it is gone: Replay waits for the next.
    expect(screen.queryByTestId('checkpoint-replay-plan')).toBeNull();
    expect(screen.getByTestId('checkpoint-replay-run')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('checkpoint-replay-hint')).toHaveTextContent('Simulate');
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    expect(screen.getByTestId('checkpoint-replay-plan')).toBeInTheDocument();
  });

  it('says a masking that ended after the simulation accepted came after its list, and beside its box why it is unticked', () => {
    const answeredWith = (at: string, ...fields: string[]) => {
      const answered = planAnswer();
      answered.replay.changedSince = {
        maskedSince: { fields, at },
        refusal: { code: 'REWIND_PREDATES_ERASURE', message: 'refused' },
      };
      return answered;
    };
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan(answeredWith('2026-10-22T14:09:00.000Z', 'Contact.Email'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-accept-unmask'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    act(() =>
      host.current?.answer('frozen:load', 'frozen:load:error', {
        code: 'REWIND_PREDATES_ERASURE',
        message: 'host words',
        retryable: false,
        params: { target: 'DEV-SB', fields: 'Contact.Phone', maskedAfterList: 1 },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-error').textContent).toContain(
      'the values from before the masking. That came after the list you accepted, which says nothing of it. Nothing was written.',
    );

    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan(answeredWith('2026-10-22T15:00:00.000Z', 'Contact.Email', 'Contact.Phone'));
    const box = screen.getByTestId('checkpoint-replay-accept-unmask');
    expect(box).not.toBeChecked();
    expect(screen.getByTestId('checkpoint-replay-unmask-unticked')).toHaveTextContent(
      'what DataOps masked has changed since you ticked it',
    );
    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(screen.queryByTestId('checkpoint-replay-unmask-unticked')).toBeNull();
  });

  it('says under the error of a replay that failed what it had written per object before it', () => {
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    act(() =>
      host.current?.answer('frozen:load', 'frozen:load:error', {
        code: 'LOAD_CANCELLED',
        message: 'host words',
        retryable: false,
        writtenPerObject: [
          {
            objectApiName: 'Account',
            inserted: 2,
            placeholders: 0,
            failed: 1,
            deleted: 0,
            deactivated: 0,
          },
        ],
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-error')).toBeInTheDocument();
    const written = screen.getByTestId('checkpoint-replay-error-written');
    expect(written).toHaveTextContent('Before the replay stopped, it had written this:');
    const account = within(written).getByText('Account').closest('tr');
    expect(
      within(account as HTMLElement)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['Account', '2', '1']);

    // Another simulation, another run to come: the failed one's counts go with its error.
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    expect(screen.queryByTestId('checkpoint-replay-error-written')).toBeNull();
  });

  it('says of a replay, ended or stopped, the permission set its mute left assigned and the checkpoint it took first', () => {
    // Ticked on this page, both were said by the command line alone.
    const mutedAutomation = {
      state: 'muted',
      assigned: ['Data_Load'],
      held: [],
      permissions: ['Bypass_Flows'],
      silenced: [],
      stillRan: [],
      released: false,
      notTakenBack: ['Data_Load'],
    };
    const checkpointTaken = {
      state: 'taken',
      checkpointId: 'ck-20261023-090000-a1b2',
      name: 'Before checkpoint replay',
      takenAt: '2026-10-23T09:00:00.000Z',
      expiresAt: null,
      objects: ['Account'],
      records: 3,
      bytes: 2_048,
      requests: 8,
      added: [],
      notHeld: [],
    };
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    act(() =>
      host.current?.answer('frozen:load', 'frozen:load:error', {
        code: 'LOAD_CANCELLED',
        message: 'host words',
        retryable: false,
        mutedAutomation,
        checkpoint: checkpointTaken,
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-muted')).toHaveTextContent('Data_Load');
    expect(screen.getByTestId('checkpoint-replay-first-checkpoint-taken')).toHaveTextContent(
      'Before checkpoint replay',
    );

    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    expect(screen.queryByTestId('checkpoint-replay-muted')).toBeNull();
    const ended = reportAnswer();
    act(() =>
      host.current?.answer('frozen:load', 'frozen:load:response', {
        ...ended,
        report: { ...ended.report, mutedAutomation, checkpoint: checkpointTaken },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-muted')).toHaveTextContent('Data_Load');
    fireEvent.click(screen.getByTestId('checkpoint-replay-first-checkpoint-action'));
    expect(useAppStore.getState().navigationIntent).toMatchObject({
      previewCheckpointId: 'ck-20261023-090000-a1b2',
      targetOrgId: 'org-dev',
      previewMuted: true,
    });
  });

  it('names the org a replay went into, and its verdict was read of, once another is picked', () => {
    renderReplay();
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', reportAnswer()));
    act(() =>
      host.current?.answer('frozen:load', 'frozen:verify:result', {
        verdict: { status: 'failed', checks: [], attempts: 1, measuredAt: 'x' },
      }),
    );
    const said = () => [
      screen.getByRole('heading', { name: /^Replayed into/ }).textContent,
      screen.getByTestId('checkpoint-replay-verdict').textContent,
    ];
    const ofTheReplay = said();
    expect(ofTheReplay[0]).toBe('Replayed into DEV-SB');

    fireEvent.click(screen.getByTestId('checkpoint-replay-target'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-target-option-org-qa'));

    // Said of QA, which nothing was replayed into.
    expect(said()).toEqual(ofTheReplay);
    fireEvent.click(screen.getByTestId('checkpoint-replay-verify'));
    expect(host.current?.lastPayload('frozen:verify')).toMatchObject({ targetOrgId: 'org-dev' });
  });

  it('lets a sandbox’s checkpoint that does not say go unmasked on the person’s word, which it sends', () => {
    renderReplay(refreshedEntry(sandboxCheckpoint()));
    expect(screen.getByTestId('checkpoint-replay-mask')).toBeChecked();
    expect(screen.queryByTestId('checkpoint-replay-no-real-data')).toBeNull();
    fireEvent.click(screen.getByTestId('checkpoint-replay-mask'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-no-real-data'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    expect(
      (
        host.current?.lastPayload('frozen:load:preview')?.replay as {
          choices: Record<string, unknown>;
        }
      ).choices,
    ).toMatchObject({ mask: false, noRealData: true });
  });

  it('masks by default in the mode everything, and sends the mode with the masking', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    try {
      renderReplay();
      expect(screen.getByTestId('checkpoint-replay-mask')).toBeChecked();
      fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
      expect(
        (
          host.current?.lastPayload('frozen:load:preview')?.replay as {
            choices: Record<string, unknown>;
          }
        ).choices,
      ).toMatchObject({ mask: true, anonymizationMode: 'everything' });
    } finally {
      useAnonymizationModeStore.setState({ setting: undefined });
    }
  });

  it('never offers the org a checkpoint still rewinds, and a refusal for its own org leads to Rewind…', () => {
    const onRewind = vi.fn();
    renderReplay(listEntry(sandboxCheckpoint(200)) as Entry, { onRewind });
    expect(screen.getByTestId('checkpoint-replay-own').textContent).toBe(
      'DEV-SB is not offered: this checkpoint is of it, and Rewind brings it back to that moment.',
    );
    expect(screen.getByTestId('checkpoint-replay-simulate')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByTestId('checkpoint-replay-target'));
    expect(screen.getByTestId('checkpoint-replay-target-option-org-dev')).toBeDisabled();
    fireEvent.click(screen.getByTestId('checkpoint-replay-target-option-org-qa'));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    expect(host.current?.lastPayload('frozen:load:preview')?.targetOrgId).toBe('org-qa');
    act(() =>
      host.current?.answer('frozen:load:preview', 'frozen:load:preview:error', {
        code: 'REPLAY_SAME_ORG',
        message: 'host words',
        retryable: false,
        params: { checkpoint: 'Before UAT', target: 'QA' },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-refused').textContent).toContain(
      'QA is the org this checkpoint was taken of',
    );
    fireEvent.click(screen.getByTestId('checkpoint-replay-rewind-instead'));
    expect(onRewind).toHaveBeenCalledTimes(1);
  });

  it('lists the checkpoint’s replays, and takes back the one in the org picked from its own mapping', () => {
    const entry = refreshedEntry(sandboxCheckpoint(200), {
      replays: [
        {
          target: { organizationId: '00D000000000044EAA', name: 'DEV-SB', orgId: 'org-dev' },
          replayedAt: '2026-10-22T10:00:00.000Z',
          inPlace: 2412,
          records: {
            orgId: 'org-dev',
            loadedAt: '2026-10-22T10:00:00.000Z',
            created: [
              { objectApiName: 'Contact', count: 2012 },
              { objectApiName: 'Account', count: 400 },
            ],
            linked: 0,
            recorded: true,
          },
        },
      ],
    });
    renderReplay(entry);
    expect(screen.getByTestId('checkpoint-replay-replays-00D000000000044EAA').textContent).toBe(
      'DEV-SB, replayed on Oct 22, 2026: 2,412 records still there.',
    );
    expect(screen.getByTestId('checkpoint-replay-replace')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SB' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(host.current?.lastPayload('frozen:remove')).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: '2026-10-22T10:00:00.000Z',
      replay: { organizationId: SOURCE, checkpointId: ID },
    });
  });

  it('says of a replay deleted from this page that its records are gone, and verifies it no more', () => {
    const left = (created: Array<{ objectApiName: string; count: number }>) =>
      refreshedEntry(sandboxCheckpoint(200), {
        replays: [
          {
            target: { organizationId: '00D000000000044EAA', name: 'DEV-SB', orgId: 'org-dev' },
            replayedAt: '2026-10-22T14:07:08.000Z',
            inPlace: created.reduce((sum, { count }) => sum + count, 0),
            removed: true as const,
            records: {
              orgId: 'org-dev',
              loadedAt: '2026-10-22T14:07:08.000Z',
              created,
              linked: 0,
              recorded: true,
              removed: {
                removedAt: '2026-10-22T15:00:00.000Z',
                deleted: 400,
                alreadyGone: 0,
                kept: 0,
                refused: 0,
              },
            },
          },
        ],
      });
    const page = (entry: Entry) => (
      <ReplayCheckpoint org={DEV} entry={entry} onClose={vi.fn()} onChanged={vi.fn()} />
    );
    const { rerender } = render(page(refreshedEntry(sandboxCheckpoint(200))));
    fireEvent.click(screen.getByTestId('checkpoint-replay-simulate'));
    answerPlan();
    fireEvent.click(screen.getByTestId('checkpoint-replay-run'));
    act(() => host.current?.answer('frozen:load', 'frozen:load:response', reportAnswer()));
    act(() =>
      host.current?.answer('frozen:load', 'frozen:verify:result', {
        verdict: { status: 'passed', checks: [], attempts: 1, measuredAt: 'x' },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-verdict')).toBeInTheDocument();
    expect(screen.queryByTestId('checkpoint-replay-result-deleted')).toBeNull();

    rerender(page(left([{ objectApiName: 'Contact', count: 2 }])));
    expect(screen.getByTestId('checkpoint-replay-result-deleted').textContent).toContain(
      'Part of the records this replay created were deleted since',
    );
    expect(screen.getByTestId('checkpoint-replay-verify')).toBeInTheDocument();

    rerender(page(left([])));
    expect(screen.getByTestId('checkpoint-replay-result-deleted').textContent).toContain(
      'The records this replay created were deleted since',
    );
    // "Verified: DEV-SB holds every record the replay says it wrote."
    expect(screen.queryByTestId('checkpoint-replay-verdict')).toBeNull();
    expect(screen.queryByTestId('checkpoint-replay-verify')).toBeNull();
  });

  it('shows beside it the replay a call alone is left of, whose word names the checkpoint', () => {
    const at = '2026-10-23T10:00:00.000Z';
    const records = { orgId: 'org-dev', linked: 0, recorded: true };
    renderReplay(
      refreshedEntry(sandboxCheckpoint(200), {
        replays: [
          {
            target: { organizationId: '00D000000000044EAA', name: 'DEV-SB', orgId: 'org-dev' },
            inPlace: 1,
            records: {
              ...records,
              loadedAt: '2026-10-22T10:00:00.000Z',
              created: [{ objectApiName: 'Account', count: 1 }],
            },
            callRecords: {
              ...records,
              loadedAt: at,
              created: [],
              forItsCall: true,
              inFlightCall: { objectApiName: 'Contact', rows: 150, at, datable: false },
            },
          },
        ],
      }),
    );
    expect(screen.getAllByTestId('frozen-removal')).toHaveLength(2);

    fireEvent.click(screen.getByTestId('frozen-removal-call-looked'));
    fireEvent.click(screen.getByTestId('frozen-removal-call-settle'));

    expect(host.current?.lastPayload('frozen:remove:accept-call')).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: at,
      objectApiName: 'Contact',
      at,
      replay: { organizationId: SOURCE, checkpointId: ID },
    });
  });

  it('verifies the last replay into the org picked, against its own contract', () => {
    renderReplay(
      refreshedEntry(sandboxCheckpoint(200), {
        replays: [
          {
            target: { organizationId: '00D000000000044EAA', name: 'DEV-SB', orgId: 'org-dev' },
            inPlace: 1,
            records: {
              orgId: 'org-dev',
              loadedAt: '2026-10-22T10:00:00.000Z',
              created: [{ objectApiName: 'Account', count: 1 }],
              linked: 0,
              recorded: true,
            },
          },
        ],
      }),
    );
    fireEvent.click(screen.getByTestId('checkpoint-replay-verify'));
    expect(host.current?.lastPayload('frozen:verify')).toEqual({
      targetOrgId: 'org-dev',
      replay: { organizationId: SOURCE, checkpointId: ID },
    });
    act(() =>
      host.current?.answer('frozen:verify', 'frozen:verify:result', {
        verdict: {
          status: 'passed',
          checks: [],
          attempts: 1,
          measuredAt: '2026-10-22T10:01:00.000Z',
        },
      }),
    );
    expect(screen.getByTestId('checkpoint-replay-verdict').textContent).toBe(
      'Verified: DEV-SB holds every record the replay says it wrote.',
    );
  });
});
