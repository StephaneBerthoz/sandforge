import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { keyboardOn, keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { USERS_MAX, actNote, type RecoveryUser } from '@sandforge/shared';
import {
  appliedAna,
  fakeHost,
  planOfAna,
  usersList,
  type FakeHost,
} from './testing/recoveryFixtures';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { RecoveryUsers, USERS_PER_RUN } from './RecoveryUsers';

const ANA = 'ana.tester@example.com.uat';
const BO = 'bo.qa@example.com.uat';

/** Draw the step, its users listed. */
function open(
  props: Partial<React.ComponentProps<typeof RecoveryUsers>> = {},
  list = usersList(),
): ReturnType<typeof vi.fn> {
  const onChanged = vi.fn();
  render(<RecoveryUsers orgId="org-uat" alias="UAT" onChanged={onChanged} {...props} />);
  act(() => host.current?.answer('recovery:users:list', 'recovery:users:list:response', list));
  return onChanged;
}

/** Choose Ana and simulate: the plan answered asks for the email to her. */
function simulateAna(plan = planOfAna()): void {
  fireEvent.click(screen.getByTestId(`recovery-user-${ANA}`));
  fireEvent.click(screen.getByTestId('recovery-users-simulate'));
  act(() =>
    host.current?.answer('recovery:users:plan', 'recovery:users:plan:response', {
      orgId: 'org-uat',
      plan,
    }),
  );
}

beforeEach(() => {
  host.current = fakeHost();
});

describe('RecoveryUsers', () => {
  it('runs at most as many users as sandforge users takes', () => {
    expect(USERS_PER_RUN).toBe(USERS_MAX);
  });

  it('reads the users to bring back, a box each with what the sandbox says of them, none chosen', () => {
    render(<RecoveryUsers orgId="org-uat" alias="UAT" onChanged={vi.fn()} />);
    expect(screen.getByTestId('recovery-users-loading')).toHaveTextContent(
      'Reading the users of UAT…',
    );
    expect(host.current?.lastPayload('recovery:users:list')).toEqual({ orgId: 'org-uat' });
    act(() =>
      host.current?.answer('recovery:users:list', 'recovery:users:list:response', usersList()),
    );

    const ana = screen.getByRole('checkbox', { name: ANA });
    expect(ana).not.toBeChecked();
    const list = screen.getByTestId('recovery-users-list');
    expect(list).toHaveTextContent('address under .invalid');
    expect(list).toHaveTextContent('inactive');
    expect(list).toHaveTextContent('frozen');
    expect(screen.getByTestId('recovery-users-chosen')).toHaveTextContent('0 users chosen.');
    expect(screen.getByTestId('recovery-users-simulate')).toBeDisabled();
    expect(screen.getByTestId('recovery-users-apply')).toBeDisabled();
  });

  it('starts from the list kept for the sandbox, its users chosen', () => {
    open(
      {},
      usersList({
        saved: { config: { users: [{ username: BO }] }, savedAt: '2026-11-10T09:00:00.000Z' },
      }),
    );
    expect(screen.getByTestId(`recovery-user-${BO}`)).toBeChecked();
    expect(screen.getByTestId(`recovery-user-${ANA}`)).not.toBeChecked();
    expect(screen.getByTestId('recovery-users-list')).toHaveTextContent('as the saved list says');
  });

  it('simulates the users chosen with no acceptance, replacing the run before', () => {
    open({ lastRun: { run: 2, at: '2026-11-18T08:30:00.000Z', status: 'success' } });
    expect(screen.getByTestId('recovery-users-chosen')).toHaveTextContent(
      'The run replaces run 2: it converges from what that one set up.',
    );
    fireEvent.click(screen.getByTestId(`recovery-user-${ANA}`));
    fireEvent.click(screen.getByTestId('recovery-users-simulate'));
    expect(host.current?.lastPayload('recovery:users:plan')).toEqual({
      orgId: 'org-uat',
      config: { users: [{ username: ANA, email: 'restore' }] },
      acceptUserEmails: false,
      acceptEmails: false,
      acceptAutomation: false,
      replaces: 2,
    });
  });

  it('says the run before was taken back, and that the run sets the users up from where the org stands', () => {
    // A run whose removal put the users back: "it converges from what that
    // one set up" named a set-up the org no longer holds.
    open({
      lastRun: { run: 2, at: '2026-11-18T08:30:00.000Z', status: 'success', takenBack: true },
    });
    const chosen = screen.getByTestId('recovery-users-chosen');
    expect(chosen).toHaveTextContent(
      'The run replaces run 2, which its removal undid: it sets the users up from what UAT holds now.',
    );
    expect(chosen).not.toHaveTextContent('converges from what that one set up');
  });

  it('keeps Apply closed until the person accepts, for this run, the emails the plan counts', () => {
    open();
    expect(screen.queryByTestId('recovery-users-plan')).toBeNull();
    simulateAna();

    expect(screen.getByTestId('recovery-users-plan')).toHaveTextContent(
      `${ANA}: address asked back, awaiting its owner's confirmation`,
    );
    const apply = screen.getByTestId('recovery-users-apply');
    expect(apply).toBeDisabled();
    const accept = screen.getByRole('checkbox', {
      name: 'Let Salesforce email 1 person the link that confirms the address asked back, for this run only.',
    });
    fireEvent.click(accept);
    expect(apply).toBeEnabled();
  });

  it('closes Apply again when the choice changes after the simulation', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    expect(screen.getByTestId('recovery-users-apply')).toBeEnabled();

    fireEvent.click(screen.getByTestId(`recovery-user-${BO}`));
    expect(screen.getByTestId('recovery-users-apply')).toBeDisabled();
    expect(screen.getByTestId('recovery-users-simulate-first')).toBeInTheDocument();
    expect(screen.queryByTestId('recovery-users-plan')).toBeNull();
  });

  it('applies with the acceptance said, follows its progress, and stops it on request', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    expect(host.current?.lastPayload('recovery:users:apply')).toEqual({
      orgId: 'org-uat',
      config: { users: [{ username: ANA, email: 'restore' }] },
      acceptUserEmails: true,
      acceptEmails: false,
      acceptAutomation: false,
    });

    const applyId = host.current?.sent('recovery:users:apply')[0]?.id;
    act(() =>
      host.current?.push(
        'recovery:users:progress',
        { orgId: 'org-uat', done: 0, total: 1 },
        'another',
      ),
    );
    expect(screen.getByTestId('recovery-users-progress')).toHaveTextContent(
      'Setting the users of UAT up…',
    );
    act(() =>
      host.current?.push(
        'recovery:users:progress',
        { orgId: 'org-uat', done: 1, total: 1 },
        applyId,
      ),
    );
    expect(screen.getByTestId('recovery-users-progress')).toHaveTextContent('Users: 1 of 1');

    fireEvent.click(screen.getByTestId('recovery-users-stop'));
    expect(host.current?.lastPayload('recovery:users:cancel')).toEqual({ orgId: 'org-uat' });
  });

  it('says an address asked back awaits its owner, never that it is restored, and reads the status again', () => {
    const onChanged = open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna(),
      }),
    );

    const result = screen.getByTestId('recovery-users-result');
    expect(result).toHaveTextContent('Run 1: the users are set up as asked.');
    expect(result).toHaveTextContent(
      'Salesforce emailed 1 person the link that confirms the address.',
    );
    expect(result).toHaveTextContent('awaiting confirmation');
    expect(result.textContent).not.toMatch(/restored/i);
    expect(onChanged).toHaveBeenCalledTimes(1);
    // The simulation was spent by the run: another run waits for another one.
    expect(screen.getByTestId('recovery-users-apply')).toBeDisabled();
  });

  it('says what was read of the calls the run it replaces got no answer of, before the run and after it', async () => {
    const notices = [
      'run 1 was stopped as it asked the address of ana@maple.com.uat back: Salesforce may have ' +
        'mailed each a link, which nothing takes back',
      'ana@maple.com.uat: frozen: run 1 was stopped as it wrote it; the org does not hold it, and ' +
        'may still be at it until 2026-12-08T08:20:00Z: a removal after that reads it again',
    ].map(actNote);
    open();
    fireEvent.click(screen.getByTestId(`recovery-user-${ANA}`));
    fireEvent.click(screen.getByTestId('recovery-users-simulate'));
    act(() =>
      host.current?.answer('recovery:users:plan', 'recovery:users:plan:response', {
        orgId: 'org-uat',
        plan: planOfAna(),
        notices,
      }),
    );
    const before = await screen.findByTestId('recovery-users-plan-notes');
    expect(before.textContent).toContain('asked the address of ana@maple.com.uat back');
    expect(before.textContent).toContain('ana@maple.com.uat, freeze');

    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna(),
        notices,
      }),
    );
    const after = await screen.findByTestId('recovery-users-result-notes');
    expect(after.textContent).toContain('Salesforce may have mailed each a link');
  });

  it('says the users written were not read again, and to simulate again, never that the org refused something nor its raw words', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna({ status: 'partial', notReadBack: 'socket hang up' }),
      }),
    );

    const result = screen.getByTestId('recovery-users-result');
    expect(result).toHaveTextContent(
      'Run 1 wrote what was asked, but the users of UAT could not be read again after it: each ' +
        'change is shown as the org answered it. Simulate again to read where the users stand.',
    );
    expect(result).not.toHaveTextContent('what UAT refused is named');
    expect(result).not.toHaveTextContent('socket hang up');
    // The way out it names is open.
    expect(screen.getByTestId('recovery-users-simulate')).toBeEnabled();
  });

  it('says both of a run the org refused part of and whose users were not read again', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    const ana = appliedAna().users[0]!;
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna({
          status: 'partial',
          notReadBack: 'socket hang up',
          users: [
            {
              ...ana,
              refused: [
                { change: { what: 'frozen', from: true, to: false }, code: 'NO', message: 'no' },
              ],
            },
          ],
        }),
      }),
    );

    const result = screen.getByTestId('recovery-users-result');
    expect(result).toHaveTextContent('what UAT refused is named under each user.');
    expect(result).toHaveTextContent('The users could not be read again after the run');
    expect(result).not.toHaveTextContent('wrote what was asked');
  });

  it('says what a run stopped part way wrote and did not, per kind, and the two ways on', () => {
    const onChanged = open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    const ana = appliedAna().users[0]!;
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna({
          status: 'partial',
          emailsToPeople: 0,
          users: [
            {
              ...ana,
              done: [
                { what: 'permissionSet', name: 'Kit_1', to: 'added' },
                { what: 'permissionSet', name: 'Kit_2', to: 'added' },
              ],
              address: 'invalid',
            },
          ],
          stopped: {
            cause: 'session',
            reason: 'INVALID_SESSION_ID: Session expired or invalid',
            left: [
              { what: 'group', count: 10 },
              { what: 'email', count: 1 },
            ],
          },
        }),
      }),
    );

    expect(screen.queryByTestId('recovery-users-apply-error')).not.toBeInTheDocument();
    const result = screen.getByTestId('recovery-users-result');
    expect(result).toHaveTextContent(
      'Run 1 stopped part way: the session of UAT ended. Reconnect UAT on the Organizations page.',
    );
    expect(result).not.toHaveTextContent('what UAT refused is named');
    expect(result).not.toHaveTextContent('INVALID_SESSION_ID');
    expect(screen.getByTestId('recovery-users-written')).toHaveTextContent(
      'Written in UAT before it stopped: permission sets (2).',
    );
    expect(screen.getByTestId('recovery-users-left')).toHaveTextContent(
      'Not written: groups and queues (10), addresses asked back (1).',
    );
    expect(result).toHaveTextContent('the next run takes over from run 1 and writes what is left');
    expect(screen.getByTestId('recovery-users-take-back')).toHaveTextContent(
      'npx sandforge users remove --org UAT --run 1',
    );
    // The step's status is read again: the next run then names run 1.
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('recovery-users-simulate')).toBeEnabled();
  });

  /** Ten permission sets given by a call no answer came back for. */
  const TEN_UNANSWERED = Array.from({ length: 10 }, (_, i) => ({
    change: { what: 'permissionSet' as const, name: `Kit_${i + 1}`, to: 'added' as const },
    code: 'REQUEST_FAILED',
    message: 'socket hang up',
    unanswered: true as const,
  }));

  it('says what a call cut once out may have written, never that nothing was written nor that the org refused it', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    const ana = appliedAna().users[0]!;
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna({
          status: 'partial',
          emailsToPeople: 0,
          users: [{ ...ana, done: [], address: 'invalid', refused: TEN_UNANSWERED }],
          stopped: {
            cause: 'org',
            reason: 'getaddrinfo ENOTFOUND',
            left: [{ what: 'group', count: 10 }],
          },
        }),
      }),
    );

    const result = screen.getByTestId('recovery-users-result');
    expect(result).toHaveTextContent('Run 1 stopped part way: UAT stopped answering.');
    expect(screen.getByTestId('recovery-users-maybe-written')).toHaveTextContent(
      'May have been written in UAT, no answer came back: permission sets (10).',
    );
    expect(result).not.toHaveTextContent('Nothing was written');
    expect(result).not.toHaveTextContent('nothing changed');
    expect(result).not.toHaveTextContent('refused');
    expect(screen.getByTestId('recovery-users-result-user')).toHaveTextContent(
      'permission set Kit_1 given: no answer came back from UAT, it may have been done',
    );
    expect(screen.getByTestId('recovery-users-left')).toHaveTextContent(
      'Not written: groups and queues (10).',
    );
    expect(result).toHaveTextContent('the next run takes over from run 1 and writes what is left');
    expect(result).toHaveTextContent(
      'To undo what it wrote or may have written, run this in a terminal',
    );
    expect(screen.getByTestId('recovery-users-take-back')).toHaveTextContent(
      'npx sandforge users remove --org UAT --run 1',
    );
  });

  it('says the same of a run that went on to its end after that call, and names a set not sent for it', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    const ana = appliedAna().users[0]!;
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna({
          status: 'partial',
          emailsToPeople: 0,
          users: [
            {
              ...ana,
              done: [{ what: 'frozen', from: true, to: false }],
              address: 'invalid',
              refused: [
                {
                  change: { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'added' },
                  code: 'REQUEST_FAILED',
                  message: 'socket hang up',
                  unanswered: true,
                },
                {
                  change: { what: 'permissionSet', name: 'Report_Builder', to: 'added' },
                  code: 'NOT_SENT',
                  message: 'not sent',
                },
              ],
            },
          ],
        }),
      }),
    );

    const result = screen.getByTestId('recovery-users-result');
    expect(result).toHaveTextContent(
      'Run 1 ended partial: no answer came back from UAT for what is named under each user, ' +
        'which it may have done.',
    );
    expect(result).not.toHaveTextContent('refused');
    // It came to its end: nothing is said of a stop.
    expect(result).not.toHaveTextContent('before it stopped');
    expect(screen.getByTestId('recovery-users-maybe-written')).toHaveTextContent(
      'permission set licenses (1)',
    );
    expect(screen.getByTestId('recovery-users-result-user')).toHaveTextContent(
      'permission set Report_Builder given: not sent, the call that gives its license got no answer',
    );
    expect(screen.getByTestId('recovery-users-take-back')).toBeInTheDocument();
  });

  it('gives no line to take back a run that stopped before it wrote', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    const ana = appliedAna().users[0]!;
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna({
          status: 'failure',
          emailsToPeople: 0,
          users: [{ ...ana, done: [], address: 'invalid' }],
          stopped: { cause: 'org', reason: 'socket hang up', left: [{ what: 'email', count: 1 }] },
        }),
      }),
    );
    const result = screen.getByTestId('recovery-users-result');
    expect(result).toHaveTextContent('Run 1 stopped part way: UAT stopped answering.');
    expect(result).toHaveTextContent('Nothing was written in UAT before it stopped.');
    expect(screen.queryByTestId('recovery-users-take-back')).not.toBeInTheDocument();
  });

  it('says what the run came to take back and found gone already, never that nothing changed', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    const ana = appliedAna().users[0];
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna({
          emailsToPeople: 0,
          users: [
            {
              ...ana,
              done: [],
              alreadyGone: [
                { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'removed' },
              ],
            },
          ],
        }),
      }),
    );

    const user = screen.getByTestId('recovery-users-result-user');
    expect(user).toHaveTextContent(
      'permission set license ReportBuilderPsl taken back: done already, UAT no longer held it',
    );
    expect(user).not.toHaveTextContent('nothing changed');
  });

  it('says the permission set license a set needs, given before it, and its seats apart from the user licenses', () => {
    open();
    simulateAna(
      planOfAna({
        users: [
          {
            username: ANA,
            userId: '005xx0000010001AAA',
            changes: [
              { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'added' },
              { what: 'permissionSet', name: 'Report_Builder', to: 'added' },
            ],
          },
        ],
        licenses: [
          { name: 'Report Builder', total: 2, used: 0, toUse: 1, permissionSetLicense: true },
        ],
        emailsToPeople: 0,
        refusals: [],
      }),
    );

    const plan = screen.getByTestId('recovery-users-plan');
    expect(screen.getByTestId('recovery-users-plan-user')).toHaveTextContent(
      'permission set license ReportBuilderPsl given · permission set Report_Builder given',
    );
    expect(plan).toHaveTextContent(
      'Permission set license Report Builder: 0 of 2 used, 1 more taken by this run.',
    );
    expect(plan).not.toHaveTextContent('License Report Builder');
  });

  it('words a refusal no acceptance lifts by its code, and keeps Apply closed', () => {
    open();
    simulateAna(
      planOfAna({
        refusals: [{ code: 'USERS_SELF', message: 'would lock itself out', username: ANA }],
        emailsToPeople: 0,
      }),
    );
    expect(screen.getByTestId('recovery-users-refusals')).toHaveTextContent(
      `${ANA} is the user SandForge is connected as, and the run would lock it out: leave it out, or connect as another.`,
    );
    expect(screen.getByTestId('recovery-users-refusals')).not.toHaveTextContent(
      'would lock itself out',
    );
    expect(screen.getByTestId('recovery-users-apply')).toBeDisabled();
  });

  it('lists under its acceptance what the automation would set off, by kind, and what could not be read', () => {
    open();
    simulateAna(
      planOfAna({
        emailsToPeople: 0,
        refusals: [
          {
            code: 'AUTOMATION_NOT_ACCEPTED',
            message: 'UAT runs automation as users are written: User: Apex trigger UserTrigger',
            automation: {
              fired: [
                { kind: 'trigger', name: 'UserTrigger', objectApiName: 'User', when: 'after' },
                {
                  kind: 'workflowRule',
                  name: 'Notify the manager',
                  objectApiName: 'User',
                  when: 'beforeAndAfter',
                },
              ],
              unread: ['flows'],
            },
          },
        ],
      }),
    );
    const listed = screen.getByTestId('recovery-users-automation');
    expect(listed).toHaveTextContent('Apex trigger UserTrigger on User, after save');
    expect(listed).toHaveTextContent(
      'Workflow rule Notify the manager on User, before and after save',
    );
    expect(listed).toHaveTextContent(
      'The flows of UAT could not be read: whether one starts as a user is written is not known.',
    );
    // The English of the extension is for its log.
    expect(listed).not.toHaveTextContent('runs automation as users are written');
    expect(screen.getByTestId('recovery-users-apply')).toBeDisabled();
    fireEvent.click(screen.getByTestId('recovery-users-acceptAutomation').querySelector('input')!);
    expect(screen.getByTestId('recovery-users-apply')).toBeEnabled();
  });

  it('says when nothing of what the org runs could be read, so nothing of it is known', () => {
    open();
    simulateAna(
      planOfAna({
        emailsToPeople: 0,
        refusals: [
          {
            code: 'AUTOMATION_NOT_ACCEPTED',
            message: 'What UAT runs as users are written could not be read (INVALID_SESSION_ID)',
            automation: { fired: [], notDeduced: true },
          },
        ],
      }),
    );
    expect(screen.getByTestId('recovery-users-automation')).toHaveTextContent(
      'What UAT runs as a user is written could not be read: what would fire is not known.',
    );
    expect(screen.getByTestId('recovery-users-automation')).not.toHaveTextContent(
      'INVALID_SESSION_ID',
    );
  });

  it('keeps the keyboard on the run and on its Stop, then puts it on what says how it ended', () => {
    // Apply closed for good with the run, and Stop left with it: the focus
    // fell to the page, minutes in for hundreds of users.
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    pressFromTheKeyboard(screen.getByTestId('recovery-users-apply'));
    expect(keyboardOn()).toBe('recovery-users-progress');
    expect(screen.getByRole('group', { name: 'Setting the users of UAT up…' })).toHaveFocus();
    pressFromTheKeyboard(screen.getByTestId('recovery-users-stop'));
    expect(keyboardOn()).toBe('recovery-users-stop');
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna(),
      }),
    );
    expect(keyboardOn()).toBe('recovery-users-result-end');
  });

  it('puts the keyboard on why the run was refused, and leaves it to who moved on meanwhile', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    pressFromTheKeyboard(screen.getByTestId('recovery-users-apply'));
    act(() =>
      host.current?.fail('recovery:users:apply', { code: 'ORG_CHANGED', message: 'changed' }),
    );
    expect(keyboardOn()).toBe('recovery-users-apply-error');

    fireEvent.click(screen.getByTestId('recovery-users-simulate'));
    act(() =>
      host.current?.answer('recovery:users:plan', 'recovery:users:plan:response', {
        orgId: 'org-uat',
        plan: planOfAna(),
      }),
    );
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    pressFromTheKeyboard(screen.getByTestId('recovery-users-apply'));
    act(() => screen.getByTestId('recovery-users-import').focus());
    act(() =>
      host.current?.answer('recovery:users:apply', 'recovery:users:apply:response', {
        orgId: 'org-uat',
        applied: appliedAna(),
      }),
    );
    expect(keyboardOn()).toBe('recovery-users-import');
  });

  it('asks again, by its words, an org that changed since the simulation', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    act(() =>
      host.current?.fail('recovery:users:apply', {
        code: 'ORG_CHANGED',
        message: 'the org changed since the plan',
      }),
    );
    expect(screen.getByTestId('recovery-users-apply-error')).toHaveTextContent(
      'UAT changed since the simulation: simulate again, then apply.',
    );
  });

  it('asks for a new simulation when the extension refuses the run after the one it had', () => {
    open();
    simulateAna();
    fireEvent.click(screen.getByTestId('recovery-users-acceptUserEmails').querySelector('input')!);
    fireEvent.click(screen.getByTestId('recovery-users-apply'));
    act(() =>
      host.current?.fail('recovery:users:apply', {
        code: 'FAILED',
        message: 'USERS_EMAILS_NOT_ACCEPTED: Salesforce would email 1 person',
      }),
    );
    const error = screen.getByTestId('recovery-users-apply-error');
    expect(error).toHaveTextContent(
      'The run did not go through: simulate again to read where the users stand, then apply.',
    );
    expect(error).not.toHaveTextContent('USERS_EMAILS_NOT_ACCEPTED');
    expect(screen.getByTestId('recovery-users-apply')).toBeDisabled();
  });

  it('names a user by its username, and by the name the sandbox gives when it gives one', () => {
    open(
      {},
      usersList({
        users: [
          { username: ANA, address: 'invalid', active: true, frozen: false, name: 'Ana Tester' },
          { username: BO, address: 'invalid', active: false, frozen: true },
        ],
      }),
    );
    expect(screen.getByRole('checkbox', { name: `Ana Tester ${ANA}` })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: BO })).toBeInTheDocument();
  });

  it('says how many users the sandbox has to bring back when it lists fewer', () => {
    open({}, usersList({ total: 7_000 }));
    expect(screen.getByTestId('recovery-users-capped')).toHaveTextContent(
      'Only 2 of the 7,000 users to bring back are listed: a users.json you import names the others.',
    );
  });

  it('says nothing of a cap when every user is listed', () => {
    open({}, usersList({ total: 2 }));
    expect(screen.queryByTestId('recovery-users-capped')).toBeNull();
  });

  it('reads a users.json, its users chosen and set up as it says', () => {
    open();
    fireEvent.click(screen.getByTestId('recovery-users-import'));
    expect(host.current?.lastPayload('recovery:users:config:import')).toEqual({ orgId: 'org-uat' });
    act(() =>
      host.current?.answer(
        'recovery:users:config:import',
        'recovery:users:config:import:response',
        {
          status: 'read',
          orgId: 'org-uat',
          fileName: 'users.json',
          config: { users: [{ username: ANA, profile: 'QA Profile' }] },
        },
      ),
    );
    expect(screen.getByTestId(`recovery-user-${ANA}`)).toBeChecked();
    expect(screen.getByTestId('recovery-users-imported')).toHaveTextContent(
      'users.json read: 1 user, set up as it says.',
    );
    fireEvent.click(screen.getByTestId('recovery-users-simulate'));
    expect(host.current?.lastPayload('recovery:users:plan')).toMatchObject({
      config: { users: [{ username: ANA, profile: 'QA Profile' }] },
    });
  });

  it('exports the list chosen as users.json, and keeps it for the next refresh', () => {
    const onChanged = open();
    fireEvent.click(screen.getByTestId(`recovery-user-${BO}`));
    fireEvent.click(screen.getByTestId('recovery-users-export'));
    expect(host.current?.lastPayload('recovery:users:config:export')).toEqual({
      orgId: 'org-uat',
      config: { users: [{ username: BO, email: 'restore', active: true, frozen: false }] },
    });
    act(() =>
      host.current?.answer(
        'recovery:users:config:export',
        'recovery:users:config:export:response',
        {
          status: 'saved',
          orgId: 'org-uat',
          fileName: 'users.json',
        },
      ),
    );
    expect(screen.getByTestId('recovery-users-exported')).toHaveTextContent(
      'Written to users.json.',
    );

    fireEvent.click(screen.getByTestId('recovery-users-save'));
    act(() =>
      host.current?.answer('recovery:users:config:save', 'recovery:users:config:save:response', {
        orgId: 'org-uat',
        savedAt: '2026-11-18T10:00:00.000Z',
      }),
    );
    expect(screen.getByTestId('recovery-users-saved')).toHaveTextContent(
      /^List saved for the next refresh, /,
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['save', 'recovery:users:config:save'],
    ['export', 'recovery:users:config:export'],
    ['import', 'recovery:users:config:import'],
  ])('keeps the keyboard on %s while the list is kept, written or read', (button, asks) => {
    open();
    fireEvent.click(screen.getByTestId(`recovery-user-${BO}`));

    pressFromTheKeyboard(screen.getByTestId(`recovery-users-${button}`));
    fireEvent.click(screen.getByTestId(`recovery-users-${button}`));

    expect(host.current?.sent(asks)).toHaveLength(1);
    expect(keyboardOn()).toBe(`recovery-users-${button}`);
  });

  it('says no user is to bring back when the sandbox lists none', () => {
    open({}, usersList({ users: [] }));
    expect(screen.getByTestId('recovery-users-none')).toHaveTextContent(
      'No user of UAT has an address under .invalid, nor is frozen or inactive.',
    );
  });

  it('refuses to simulate more users than a run takes', () => {
    const many: RecoveryUser[] = Array.from({ length: USERS_PER_RUN + 1 }, (_, index) => ({
      username: `tester${index}@example.com.uat`,
      name: `Tester ${index}`,
      address: 'invalid',
      active: true,
      frozen: false,
    }));
    open(
      {},
      usersList({
        users: many,
        saved: {
          config: {
            users: many.slice(0, USERS_PER_RUN).map((user) => ({ username: user.username })),
          },
          savedAt: '2026-11-10T09:00:00.000Z',
        },
      }),
    );
    // The list draws 200 rows: the last one is found by the filter.
    expect(screen.getByText(/^200 of 201 users shown/)).toBeInTheDocument();
    expect(screen.queryByTestId(`recovery-user-tester${USERS_PER_RUN}@example.com.uat`)).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter by name or username' }), {
      target: { value: `tester${USERS_PER_RUN}@` },
    });
    fireEvent.click(screen.getByTestId(`recovery-user-tester${USERS_PER_RUN}@example.com.uat`));
    expect(screen.getByTestId('recovery-users-simulate')).toBeDisabled();
    expect(screen.getByText(/A run sets up 200 users at most/)).toBeInTheDocument();
  });

  it('words a refused reading of the users by its code, and reads again on Try again', async () => {
    render(<RecoveryUsers orgId="org-uat" alias="UAT" onChanged={vi.fn()} />);
    act(() =>
      host.current?.fail('recovery:users:list', {
        code: 'NOT_A_DEVELOPMENT_ORG',
        message: 'a production org',
      }),
    );
    expect(screen.getByTestId('recovery-users-error')).toHaveTextContent(
      'UAT is not a sandbox, a scratch org or a Developer Edition org',
    );
    pressFromTheKeyboard(screen.getByTestId('recovery-users-error-retry'));
    expect(host.current?.sent('recovery:users:list')).toHaveLength(2);
    expect(await keyboardWentOnTo()).toBe('recovery-users-loading');
    act(() =>
      host.current?.answer('recovery:users:list', 'recovery:users:list:response', usersList()),
    );
    expect(await keyboardWentOnTo()).toBe(`recovery-user-${ANA}`);
  });
});
