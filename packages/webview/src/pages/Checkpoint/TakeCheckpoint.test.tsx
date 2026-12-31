import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { actNote, type OrgCheckpoint } from '@sandforge/shared';
import {
  CHATTER_LEFT_OUT,
  LEFT_OUT_DETAIL,
  LEFT_OUT_FOR_ACCESS,
  developerOrg,
  fakeHost,
  perObjectScope,
  readyCheckpoint,
  scopeAnswer,
} from './testing/checkpointFixtures';

const host = vi.hoisted(() => ({
  current: null as null | import('./testing/checkpointFixtures').FakeHost,
}));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { formatNumber } from '../../utils/formatters';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { TakeCheckpoint } from './TakeCheckpoint';

/** The take of the Developer Edition org, with spies for what it tells its page. */
function renderTake(asked: { name?: string; keepDays?: number } = {}) {
  const onClose = vi.fn();
  const onTaken = vi.fn();
  render(<TakeCheckpoint org={developerOrg()} onClose={onClose} onTaken={onTaken} {...asked} />);
  return { onClose, onTaken };
}

/** Answer the scope of everything people work in. */
function answerScope(overrides: Parameters<typeof scopeAnswer>[0] = {}): void {
  act(() =>
    host.current?.answer('checkpoint:scope', 'checkpoint:scope:response', scopeAnswer(overrides)),
  );
}

/** The checkpoint a take keeps. */
function taken(overrides: Partial<OrgCheckpoint> = {}): OrgCheckpoint {
  return readyCheckpoint(overrides);
}

describe('TakeCheckpoint', () => {
  beforeEach(() => {
    host.current = fakeHost();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    // 2 PM on this machine's clock, whatever its zone: the default name is written in it.
    vi.setSystemTime(new Date(2026, 9, 22, 14, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks the scope of everything people work in, and holds the button until it answers', () => {
    renderTake();
    expect(host.current?.lastPayload('checkpoint:scope')).toEqual({
      orgId: 'org-dev',
      mode: 'everything',
    });
    expect(screen.getByTestId('checkpoint-scope-reading').textContent).toBe(
      'Reading what DEV-SB holds…',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
    // Nothing is taken before it is asked for.
    expect(host.current?.sent('checkpoint:take')).toEqual([]);
  });

  it('names the take after the date and time, or after a chip, and the baseline chip keeps it', () => {
    renderTake();
    const field = screen.getByTestId('checkpoint-take-name');
    expect(field).toHaveValue('Oct 22, 2026, 2:00 PM');
    fireEvent.click(screen.getByTestId('checkpoint-chip-before-uat'));
    expect(field).toHaveValue('Before UAT');
    expect(screen.getByTestId('checkpoint-take-keep')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('checkpoint-chip-clean-baseline'));
    expect(field).toHaveValue('Clean baseline');
    expect(screen.getByTestId('checkpoint-take-keep')).toBeChecked();
  });

  it('offers the names a sandbox refresh asks for, each kept until it is deleted', () => {
    renderTake();
    const field = screen.getByTestId('checkpoint-take-name');
    fireEvent.click(screen.getByTestId('checkpoint-chip-before-refresh'));
    expect(field).toHaveValue('Before refresh');
    expect(screen.getByTestId('checkpoint-take-keep')).toBeChecked();
    fireEvent.click(screen.getByTestId('checkpoint-take-keep'));
    fireEvent.click(screen.getByTestId('checkpoint-chip-testers-start'));
    expect(field).toHaveValue("Testers' start");
    expect(screen.getByTestId('checkpoint-take-keep')).toBeChecked();
  });

  it('opens on the name it is asked to, kept until it is deleted when asked for 0 days', () => {
    renderTake({ name: "Testers' start", keepDays: 0 });
    answerScope();
    expect(screen.getByTestId('checkpoint-take-name')).toHaveValue("Testers' start");
    expect(screen.getByTestId('checkpoint-take-keep')).toBeChecked();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toMatchObject({
      name: "Testers' start",
      keepDays: 0,
    });
  });

  it('keeps a take the days it is asked to, and says until when', () => {
    renderTake({ keepDays: 7 });
    answerScope();
    expect(screen.getByTestId('checkpoint-take-keep')).not.toBeChecked();
    expect(screen.getByTestId('checkpoint-cost').textContent).toContain('kept until Oct 29, 2026');
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toMatchObject({ keepDays: 7 });
  });

  it('says what everything people work in holds: objects with records, empty ones, a package’s', () => {
    renderTake();
    answerScope();
    expect(screen.getByTestId('checkpoint-scope-summary').textContent).toBe(
      '5 objects · about 2,424 records',
    );
    const facts = screen.getByTestId('checkpoint-scope-facts');
    expect(
      within(facts)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      '3 hold records',
      '2 are empty: what is created there later is caught too',
      '1 belongs to the vlocity_cmt package',
    ]);
    // The objects holding the most records come first.
    const rows = within(screen.getByTestId('checkpoint-object-list')).getAllByRole('listitem');
    expect(rows[0].textContent).toBe('Contact2,012 records');
    // Files are held now: what stays out of them is the Documents tab.
    expect(
      screen.getByText(
        'Left out: users, permissions, setup, custom settings unless you pick them, Chatter, history and log objects, the documents of the Documents tab.',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('checkpoint-left-out')).getByText(
        /Chatter posts, comments and feeds are left out/,
      ),
    ).toBeInTheDocument();
  });

  it('gives the org’s words when it would not say whether the user views the encrypted fields', () => {
    renderTake();
    answerScope({
      objects: (scopeAnswer().objects ?? []).map((object) => ({
        ...object,
        leftOutFields: object.leftOutFields.map((left) =>
          left.reason === 'encrypted' ? { ...left, unread: 'ECONNRESET' } : left,
        ),
      })),
    });

    expect(screen.getByTestId('checkpoint-encrypted').textContent).toBe(
      'Contact.SSN__c: encrypted, and whether admin@example.com can view encrypted data could ' +
        'not be read (ECONNRESET). The checkpoint will not hold their values, so Rewind will not ' +
        'touch them. Read again once the org answers.',
    );
  });

  it('says before it runs what the take costs, holds and cannot keep', () => {
    renderTake();
    answerScope();
    expect(screen.getByTestId('checkpoint-cost').textContent).toBe(
      'About 1min · about 250 API requests of the 14,997 left today · about 2.3 MB on this machine, kept until Nov 21, 2026',
    );
    const card = screen.getByTestId('checkpoint-before-it-runs');
    expect(
      within(card).getByText("It holds the records' values unencrypted, readable by you alone."),
    ).toBeInTheDocument();
    expect(
      within(card).getByText('Ask people to stop working in DEV-SB while it is taken.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('checkpoint-with-parent').textContent).toBe(
      'Deleted records of OpportunityLineItem come back only with their parent record.',
    );
    expect(screen.getByTestId('checkpoint-encrypted').textContent).toBe(
      'Contact.SSN__c is encrypted and admin@example.com cannot view encrypted data: the checkpoint cannot hold its values, so Rewind will not touch it.',
    );
    expect(screen.getByTestId('checkpoint-hidden').textContent).toBe(
      '2 fields are left out, as admin@example.com may not write them: Salesforce sets them itself, or ' +
        'admin@example.com has no edit access to them. Rewind will not put them back.',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeEnabled();
  });

  it('says before it runs the files it keeps with the records, what it keeps of them and what it leaves', () => {
    renderTake();
    answerScope({ files: { held: true, queryAllFiles: true, addedToPicked: [] } });
    expect(screen.getByTestId('checkpoint-files-held').textContent).toBe(
      "Files: it keeps which files are attached to the records it holds — Salesforce Files and classic attachments — and each file's latest version, not its content. A rewind deletes the files attached to them since, brings back those deleted since, and leaves as it is a file attached to no record it holds, a user's own or a library's.",
    );
    // A user with Query All Files sees every file: no blind spot to say.
    expect(screen.queryByTestId('checkpoint-files-blind-spot')).toBeNull();
    expect(screen.queryByTestId('checkpoint-files-added')).toBeNull();
    expect(screen.queryByTestId('checkpoint-files-not-held')).toBeNull();
  });

  it('says what a user without Query All Files cannot see of other users’ files, by the user’s name', () => {
    renderTake();
    answerScope({ files: { held: true, queryAllFiles: false, addedToPicked: [] } });
    expect(screen.getByTestId('checkpoint-files-blind-spot').textContent).toBe(
      "admin@example.com doesn't have Query All Files: the files of other users that no record of the checkpoint is attached to — in a library admin@example.com isn't a member of, say — aren't seen. The files attached to its records are seen all the same.",
    );
  });

  it('names the objects of files added to the ones picked, without which a rewind would leave the files attached since', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    fireEvent.click(screen.getByTestId('checkpoint-pick-Account'));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    act(() =>
      host.current?.answer('checkpoint:scope', 'checkpoint:scope:response', {
        ...scopeAnswer({ mode: 'picked' }),
        objects: scopeAnswer().objects.slice(0, 1),
        files: {
          held: true,
          queryAllFiles: true,
          addedToPicked: ['ContentDocument', 'Attachment'],
        },
      }),
    );
    expect(screen.getByTestId('checkpoint-files-added').textContent).toBe(
      'ContentDocument and Attachment are added to the objects you picked: without them, a rewind would leave the files attached since as they are.',
    );
  });

  it('says a scope that holds no file keeps none, with no blind spot to say', () => {
    renderTake();
    answerScope({ files: { held: false, queryAllFiles: false, addedToPicked: [] } });
    expect(screen.getByTestId('checkpoint-files-not-held').textContent).toBe(
      'Files are not kept: a rewind leaves the files attached since as they are.',
    );
    expect(screen.queryByTestId('checkpoint-files-blind-spot')).toBeNull();
    expect(screen.queryByTestId('checkpoint-files-held')).toBeNull();
  });

  it('says nothing of files when the scope does not say what it holds of them', () => {
    renderTake();
    answerScope();
    expect(screen.queryByTestId('checkpoint-files-not-held')).toBeNull();
    expect(screen.queryByTestId('checkpoint-files-held')).toBeNull();
  });

  it('says a checkpoint kept until it is deleted is kept so', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-keep'));
    expect(screen.getByTestId('checkpoint-cost').textContent).toContain('kept until you delete it');
  });

  it('says the refusal the take would meet, and offers no take', () => {
    renderTake();
    answerScope({
      refusal: {
        code: 'API_BUDGET',
        message: 'This take takes about 250 API requests; DEV-SB has 120 left today.',
      },
    });
    expect(screen.getByTestId('checkpoint-refusal').textContent).toBe(
      'This take takes about 250 API requests; DEV-SB has 120 left today.',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
  });

  it('holds the take to Records at most, asks its scope under the limit typed, and words a take past it with the field', () => {
    renderTake();
    answerScope();
    const field = screen.getByTestId('checkpoint-take-limit');
    expect(field).toHaveValue(500_000);
    fireEvent.change(field, { target: { value: '1000' } });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(host.current?.lastPayload('checkpoint:scope')).toEqual({
      orgId: 'org-dev',
      mode: 'everything',
      maxTotal: 1000,
    });
    answerScope({
      refusal: {
        code: 'TOO_MANY_RECORDS',
        message:
          'The objects this checkpoint would keep hold 2424 records in DEV-SB, past its limit of ' +
          '1000: pick fewer objects. No record was read.',
      },
    });
    // The extension's English said "raise the limit", and the page had nothing to raise.
    expect(screen.getByTestId('checkpoint-refusal').textContent).toBe(
      'The objects this checkpoint would keep hold 2,424 records, past Records at most (1,000): ' +
        'pick fewer objects, or raise it, up to 1,000,000. No record was read.',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();

    fireEvent.change(field, { target: { value: '2000000' } });
    expect(screen.getByText('A whole number of records, from 1 to 1,000,000.')).toBeInTheDocument();
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
  });

  it('offers no higher Records at most where none, up to a million, holds the take', () => {
    // At a million, the page still said "raise it, up to 1,000,000".
    renderTake();
    answerScope();
    fireEvent.change(screen.getByTestId('checkpoint-take-limit'), {
      target: { value: '1000000' },
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    answerScope({
      refusal: {
        code: 'TOO_MANY_RECORDS',
        message:
          'The objects this checkpoint would keep hold 2424 records in DEV-SB, past its limit of ' +
          '1000000: pick fewer objects. No record was read.',
        holdingLimit: 1_200_000,
      },
    });
    expect(screen.getByTestId('checkpoint-refusal').textContent).toBe(
      'The objects this checkpoint would keep hold 2,424 records, past Records at most ' +
        '(1,000,000), and no limit up to 1,000,000 holds them: pick fewer objects. No record was ' +
        'read.',
    );
  });

  it('takes under the limit typed', () => {
    renderTake();
    fireEvent.change(screen.getByTestId('checkpoint-take-limit'), {
      target: { value: '750000' },
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toMatchObject({ maxTotal: 750_000 });
  });

  it('names what holds an object past the limit, and says frankly that none holds one past a million', () => {
    renderTake();
    answerScope({
      leftOut: [
        {
          objectApiName: 'Account',
          code: 'pastTheLimit',
          records: 600_000,
          limit: 500_000,
          reason: 'Account has 600000 records, past the limit.',
        },
        {
          objectApiName: 'Task',
          code: 'pastTheLimit',
          records: 2_000_000,
          limit: 1_000_000,
          reason: 'Task has 2000000 records, past the limit.',
        },
      ],
    });
    const rows = within(screen.getByTestId('checkpoint-left-out'))
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    // The limit that holds it with the rest the take keeps, 2,424 records:
    // "600,000 or more" was refused for the 602,424 of them all.
    expect(rows).toEqual([
      "Account — Account has 600,000 records, past the checkpoint's limit of 500,000 for one " +
        'object: left out of the checkpoint, as part of it would be taken for all of it. Records ' +
        'at most set to 602,424 or more holds it.',
      'Task — Task has 2,000,000 records, more than any checkpoint holds of one object ' +
        '(1,000,000): left out of the checkpoint, and a rewind to it does not touch Task. Data ' +
        'Export, in Setup, or a Bulk API query keeps a copy of it.',
    ]);
  });

  it('names the limit that holds an object with the rest, as the command line does, and says when none does', () => {
    // Run on an org of 3,542 contacts and their 7,360 account relations, the
    // page said "Records at most set to 3,542 or more holds it" of Contact:
    // raised so, the take kept the relations too and was refused for all of
    // them, where the command line now names the limit that holds them.
    renderTake();
    answerScope({
      leftOut: [
        {
          objectApiName: 'Contact',
          code: 'pastTheLimit',
          records: 600_000,
          limit: 500_000,
          reason: 'Contact has 600000 records, past the limit.',
        },
        {
          objectApiName: 'AccountContactRelation',
          code: 'pastTheLimit',
          records: 700_000,
          limit: 500_000,
          reason: 'AccountContactRelation has 700000 records, past the limit.',
        },
      ],
    });
    const rows = within(screen.getByTestId('checkpoint-left-out'))
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    expect(rows).toEqual([
      "Contact — Contact has 600,000 records, past the checkpoint's limit of 500,000 for one " +
        'object: left out of the checkpoint, as part of it would be taken for all of it. Records ' +
        'at most set to 602,424 holds it.',
      'AccountContactRelation — AccountContactRelation has 700,000 records, past the ' +
        "checkpoint's limit of 500,000 for one object: left out of the checkpoint, as part of it " +
        'would be taken for all of it. With it, every object no larger is kept too, more than ' +
        '1,000,000 records in all, past any Records at most: pick fewer objects.',
    ]);
  });

  it('says the refusal alone of a take refused before its scope is read, and no cost of it', () => {
    // As a Standard User, the page said "about 0 API requests of the 0 left
    // today" and "0 objects · about 0 records" with the refusal, an estimate
    // of nothing read as a take that would cost nothing.
    renderTake();
    answerScope({
      objects: [],
      leftOut: [],
      estimate: { records: 0, apiRequests: 0, apiRequestsLeft: 0, seconds: 0, bytes: 0 },
      refusal: {
        code: 'PERMISSIONS',
        message: 'A checkpoint needs a user with View All Data and Modify All Data.',
      },
    });

    const card = screen.getByTestId('checkpoint-before-it-runs');
    expect(within(card).getByRole('alert')).toHaveTextContent(
      'A checkpoint needs a user with View All Data and Modify All Data.',
    );
    expect(screen.queryByTestId('checkpoint-cost')).not.toBeInTheDocument();
    expect(card.textContent).not.toMatch(/API requests|unencrypted|Ask people/);
    expect(screen.queryByTestId('checkpoint-scope-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('checkpoint-see-objects')).not.toBeInTheDocument();
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
  });

  it('says a scope that failed, and asks it again on Retry', () => {
    renderTake();
    act(() =>
      host.current?.fail('checkpoint:scope', {
        message: 'The org did not answer.',
        code: 'NETWORK',
      }),
    );
    expect(screen.getByTestId('checkpoint-scope-error')).toHaveTextContent(
      'The org did not answer.',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
    fireEvent.click(screen.getByTestId('checkpoint-scope-retry'));
    expect(host.current?.sent('checkpoint:scope')).toHaveLength(2);
  });

  it('says in place of the list that the objects to pick from are being read, until they come', () => {
    renderTake();
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));

    // In the scope's own box, where the list will stand.
    const scope = within(screen.getByTestId('checkpoint-scope'));
    expect(scope.getByTestId('checkpoint-objects-reading').textContent).toBe(
      'Reading the objects of DEV-SB to pick from. On an org of hundreds of objects, this can take a minute.',
    );
    expect(scope.getByTestId('checkpoint-objects-reading')).toHaveAttribute('role', 'status');
    // Nothing asks to pick from what is not there.
    expect(screen.queryByText('Pick the objects the checkpoint keeps.')).toBeNull();
    expect(screen.getByTestId('checkpoint-cost-later').textContent).toBe(
      'What it costs is said here once the objects are read and you have picked some.',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();

    answerScope();
    expect(screen.queryByTestId('checkpoint-objects-reading')).toBeNull();
    expect(screen.queryByTestId('checkpoint-cost-later')).toBeNull();
    expect(screen.getByTestId('checkpoint-object-list')).toBeInTheDocument();
    expect(screen.getAllByText('Pick the objects the checkpoint keeps.')).toHaveLength(2);
  });

  it('says it once with everything people work in: before it runs, never in place of a list', () => {
    renderTake();
    expect(screen.queryByTestId('checkpoint-objects-reading')).toBeNull();
    expect(screen.getByTestId('checkpoint-scope-reading')).toBeInTheDocument();
  });

  it('says in place of the list why the objects to pick from could not be read, and reads them again on Retry', () => {
    renderTake();
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    act(() =>
      host.current?.fail('checkpoint:scope', {
        message: 'The org did not answer.',
        code: 'NETWORK',
      }),
    );

    const scope = within(screen.getByTestId('checkpoint-scope'));
    expect(scope.getByTestId('checkpoint-scope-error')).toHaveTextContent(
      'The org did not answer.',
    );
    expect(screen.getAllByTestId('checkpoint-scope-error')).toHaveLength(1);
    expect(screen.queryByTestId('checkpoint-objects-reading')).toBeNull();
    expect(screen.queryByText('Pick the objects the checkpoint keeps.')).toBeNull();

    fireEvent.click(scope.getByTestId('checkpoint-scope-retry'));
    expect(host.current?.sent('checkpoint:scope')).toHaveLength(2);
    expect(scope.getByTestId('checkpoint-objects-reading')).toBeInTheDocument();
    expect(screen.queryByTestId('checkpoint-scope-error')).toBeNull();
    answerScope();
    expect(screen.getByTestId('checkpoint-pick-Account')).toBeInTheDocument();
  });

  it('says the objects to pick from are read again under another limit, and why when they could not be, over the ones it holds', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    fireEvent.change(screen.getByTestId('checkpoint-take-limit'), { target: { value: '900000' } });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByTestId('checkpoint-objects-reading')).toBeInTheDocument();
    expect(screen.getByTestId('checkpoint-pick-Account')).toBeInTheDocument();

    act(() =>
      host.current?.fail('checkpoint:scope', {
        message: 'The org did not answer.',
        code: 'NETWORK',
      }),
    );
    expect(screen.getByTestId('checkpoint-scope-error')).toHaveTextContent(
      'The org did not answer.',
    );
    expect(screen.getByTestId('checkpoint-pick-Account')).toBeInTheDocument();
  });

  it('says the refusal of a take with no object to pick from, never to pick one', () => {
    renderTake();
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    const message =
      'DEV-SB is a production org: a checkpoint is taken of a sandbox, a scratch org or a ' +
      'Developer Edition org only.';
    answerScope({ objects: [], leftOut: [], refusal: { code: 'PRODUCTION', message } });
    expect(screen.getByTestId('checkpoint-refusal').textContent).toBe(message);
    expect(screen.queryByText('Pick the objects the checkpoint keeps.')).toBeNull();
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
  });

  it('says the scope of everything failed when there is nothing to pick from', () => {
    renderTake();
    act(() =>
      host.current?.fail('checkpoint:scope', {
        message: 'The org did not answer.',
        code: 'NETWORK',
      }),
    );
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    expect(screen.getByTestId('checkpoint-scope-error')).toHaveTextContent(
      'The org did not answer.',
    );
    fireEvent.click(screen.getByTestId('checkpoint-scope-retry'));
    expect(host.current?.lastPayload('checkpoint:scope')).toEqual({
      orgId: 'org-dev',
      mode: 'everything',
    });
  });

  it('takes everything people work in for 30 days under the name typed', () => {
    renderTake();
    answerScope();
    fireEvent.change(screen.getByTestId('checkpoint-take-name'), {
      target: { value: '  Before UAT ' },
    });
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toEqual({
      orgId: 'org-dev',
      name: 'Before UAT',
      mode: 'everything',
      keepDays: 30,
    });
  });

  it('takes a baseline kept until it is deleted', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-chip-clean-baseline'));
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toMatchObject({
      name: 'Clean baseline',
      keepDays: 0,
    });
  });

  it('refuses a blank name before anything is sent', () => {
    renderTake();
    answerScope();
    fireEvent.change(screen.getByTestId('checkpoint-take-name'), { target: { value: '  ' } });
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
    expect(
      screen.getByText('A name is one line of text, of 120 characters at most.'),
    ).toBeInTheDocument();
  });

  it('asks the scope of the objects picked once the picks settle, and takes only those', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    expect(screen.getByTestId('checkpoint-picked').textContent).toBe(
      'Pick the objects the checkpoint keeps.',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();

    fireEvent.click(screen.getByTestId('checkpoint-pick-Account'));
    fireEvent.click(screen.getByTestId('checkpoint-pick-Contact'));
    expect(screen.getByTestId('checkpoint-picked').textContent).toBe('2 objects picked');
    // Each click does not ask the org: the picks are asked for once they rest.
    expect(host.current?.sent('checkpoint:scope')).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(host.current?.lastPayload('checkpoint:scope')).toEqual({
      orgId: 'org-dev',
      mode: 'picked',
      objects: ['Account', 'Contact'],
    });
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
    act(() =>
      host.current?.answer('checkpoint:scope', 'checkpoint:scope:response', {
        ...scopeAnswer({ mode: 'picked' }),
        objects: scopeAnswer().objects.slice(0, 2),
        estimate: {
          records: 2412,
          apiRequests: 40,
          apiRequestsLeft: 14_997,
          seconds: 20,
          bytes: 2_000_000,
        },
      }),
    );
    expect(screen.getByTestId('checkpoint-cost').textContent).toMatch(
      /^About 20s · about 40 API requests/,
    );
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toMatchObject({
      mode: 'picked',
      objects: ['Account', 'Contact'],
    });
  });

  it('holds the take while a pick has not been estimated', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    fireEvent.click(screen.getByTestId('checkpoint-pick-Account'));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    act(() =>
      host.current?.answer(
        'checkpoint:scope',
        'checkpoint:scope:response',
        scopeAnswer({ mode: 'picked' }),
      ),
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeEnabled();
    // Another pick: the estimate on screen is the last pick's, not this one's.
    fireEvent.click(screen.getByTestId('checkpoint-pick-Contact'));
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
  });

  it('shows the take’s progress by its own request, and stops it on Stop', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    const requestId = host.current?.sent('checkpoint:take')[0].id;
    expect(screen.getByTestId('checkpoint-take-step').textContent).toBe('Starting…');

    act(() =>
      host.current?.push('operation:progress', {
        operationId: 'another-run',
        percentage: 90,
        processedRecords: 900,
        totalRecords: 1000,
        currentStep: 'Another run',
      }),
    );
    expect(screen.getByTestId('checkpoint-take-step').textContent).toBe('Starting…');
    act(() =>
      host.current?.push('operation:progress', {
        operationId: requestId,
        percentage: 50,
        processedRecords: 1200,
        totalRecords: 2400,
        currentStep: 'Reading Contact (5 of 38)',
      }),
    );
    expect(screen.getByTestId('checkpoint-take-step').textContent).toBe(
      'Reading Contact (5 of 38) — 1,200 / 2,400',
    );

    fireEvent.click(screen.getByTestId('checkpoint-take-stop'));
    expect(host.current?.lastPayload('execution:abort')).toEqual({ operationId: requestId });
    expect(screen.getByText('Stopping: a stopped take is not kept.')).toBeInTheDocument();
  });

  it('says the step the take is at in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    try {
      await act(() => i18n.changeLanguage('fr'));
      act(() =>
        host.current?.push('operation:progress', {
          operationId: host.current?.sent('checkpoint:take')[0].id,
          percentage: 90,
          processedRecords: 0,
          totalRecords: 0,
          currentStep: 'Indexing the snapshot',
        }),
      );
      expect(screen.getByTestId('checkpoint-take-step').textContent).toBe(
        'Indexation de la copie conservée',
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('keeps the keyboard on the title that names the take while it reads, on Stop once pressed, then on the title above what it kept', () => {
    renderTake();
    answerScope();
    pressFromTheKeyboard(screen.getByTestId('checkpoint-take-start'));
    const title = screen.getByRole('heading', { level: 2 });
    expect(document.activeElement).toBe(title);
    expect(title.textContent).toContain('Taking');
    pressFromTheKeyboard(screen.getByTestId('checkpoint-take-stop'));
    expect(keyboardOn()).toBe('checkpoint-take-stop');
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken(),
        operationId: host.current?.sent('checkpoint:take')[0].id,
      }),
    );
    expect(document.activeElement).toBe(title);
  });

  it('says a stopped take kept nothing, and offers the take again', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    act(() =>
      host.current?.fail('checkpoint:take', {
        message: 'The take was stopped.',
        code: 'CANCELLED',
      }),
    );
    expect(screen.getByTestId('checkpoint-take-stopped').textContent).toBe(
      'Stopped: nothing was kept.',
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeEnabled();
  });

  it('says why a take was refused', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    act(() =>
      host.current?.fail('checkpoint:take', {
        message: 'A SandForge run is writing to DEV-SB: take the checkpoint once it has ended.',
        code: 'RUN_WRITING',
      }),
    );
    expect(screen.getByTestId('checkpoint-take-error')).toHaveTextContent(
      'A SandForge run is writing to DEV-SB. Take the checkpoint once that has ended.',
    );
    expect(screen.queryByTestId('checkpoint-take-stopped')).toBeNull();
  });

  it('says which objects it could not tell the changes of while it read them', async () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    const untold =
      'What changed in Contact while the checkpoint was taken could not be told (QUERY_TIMEOUT): ' +
      'it holds these records as they were read, and a rewind treats what changed there ' +
      'meanwhile as changed since.';
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken(),
        operationId: host.current?.sent('checkpoint:take')[0].id,
        notices: [actNote(untold)],
      }),
    );
    // The part that says it is loaded then: a wait of the machine's own time.
    vi.useRealTimers();
    expect((await screen.findByTestId('checkpoint-take-notes')).textContent).toContain(untold);
  });

  it('says what it kept, has the list read again, and closes on Done', () => {
    const { onClose, onTaken } = renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken(),
        operationId: host.current?.sent('checkpoint:take')[0].id,
      }),
    );
    expect(screen.getByTestId('checkpoint-taken').textContent).toBe(
      '“Before UAT” taken — 2,412 records in 2 objects, 2.3 MB',
    );
    expect(screen.getByTestId('checkpoint-taken-objects').textContent).toBe(
      'Contact: 2,012 · Account: 400',
    );
    expect(screen.queryByTestId('checkpoint-moved')).toBeNull();
    // Its scope held no file: nothing of files to say.
    expect(screen.queryByTestId('checkpoint-taken-files')).toBeNull();
    expect(onTaken).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('checkpoint-take-done'));
    expect(onClose).toHaveBeenCalled();
  });

  it('says the files it kept attached to its records, by how many links, and the objects whose links it read by lists of Ids', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken({
          files: { documents: 9, links: 14, anchored: 7, readByIds: ['Case', 'Contact'] },
        }),
        operationId: 'op',
      }),
    );
    expect(screen.getByTestId('checkpoint-taken-files').textContent).toBe(
      '7 files are attached to its records (14 links): a rewind deletes what is attached to them since. The links of Case and Contact were read by lists of record Ids: DEV-SB refused one query, or answered too late.',
    );
  });

  it('says nothing of files when none is attached to its records: "0 files are attached (0 links)"', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken({ files: { documents: 4, links: 0, anchored: 0 } }),
        operationId: 'op',
      }),
    );
    expect(screen.getByTestId('checkpoint-taken')).toBeInTheDocument();
    expect(screen.queryByTestId('checkpoint-taken-files')).toBeNull();
  });

  it('lists the objects under a line to open when it holds many', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    const [account] = readyCheckpoint().objects;
    if (!account) throw new Error('the fixture holds an object');
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken({
          objects: Array.from({ length: 7 }, (_, at) => ({
            ...account,
            objectApiName: `Object${at}__c`,
            records: at + 1,
          })),
        }),
        operationId: 'op',
      }),
    );
    const objects = screen.getByTestId('checkpoint-taken-objects');
    expect(objects).not.toHaveAttribute('open');
    expect(within(objects).getAllByRole('listitem', { hidden: true })[0]).toHaveTextContent(
      'Object6__c: 7',
    );
  });

  it('says one file kept by one link in the singular', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken({ files: { documents: 1, links: 1, anchored: 1 } }),
        operationId: 'op',
      }),
    );
    expect(screen.getByTestId('checkpoint-taken-files').textContent).toBe(
      '1 file is attached to its records (1 link): a rewind deletes what is attached to them since.',
    );
  });

  it('warns of the records that moved while it was taken', () => {
    renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    act(() =>
      host.current?.answer('checkpoint:take', 'checkpoint:take:response', {
        checkpoint: taken({ movedWhileTaken: { changed: 1, deleted: 1, created: 1 } }),
        operationId: 'op',
      }),
    );
    expect(screen.getByTestId('checkpoint-moved').textContent).toBe(
      '3 records changed while it was being taken; a rewind treats them as changed since.',
    );
  });

  it('goes back to the list from ← Checkpoints above its heading, before anything is taken', () => {
    const { onClose } = renderTake();
    const back = screen.getByTestId('checkpoint-take-cancel');
    expect(back).toHaveAccessibleName('Checkpoints');
    // Over the heading, where the preview and the replay put theirs.
    expect(
      back.compareDocumentPosition(screen.getByRole('heading', { level: 2 })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.click(back);
    expect(onClose).toHaveBeenCalled();
    expect(host.current?.sent('checkpoint:take')).toEqual([]);
  });

  it('keeps the take in view while it runs: its ← Checkpoints goes nowhere until it ends', () => {
    const { onClose } = renderTake();
    answerScope();
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    const back = screen.getByTestId('checkpoint-take-cancel');
    expect(back).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(back);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('TakeCheckpoint — custom settings', () => {
  const OFFERED = [
    { objectApiName: 'App_Switches__c', label: 'Switches', kind: 'hierarchy' as const, records: 3 },
    { objectApiName: 'Endpoints__c', label: 'Endpoints', kind: 'list' as const, records: 1 },
    { objectApiName: 'acme__Hidden__c', label: 'acme__Hidden__c' },
  ];

  beforeEach(() => {
    host.current = fakeHost();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(2026, 9, 22, 14, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Let the boxes ticked rest, as the picks do before their scope is asked. */
  const settle = (): void =>
    act(() => {
      vi.advanceTimersByTime(600);
    });

  it('offers the org’s custom settings folded, none ticked, each with its kind and rows, and offers nothing for an org that has none', () => {
    renderTake();
    answerScope({ customSettings: OFFERED });

    const list = screen.getByTestId('checkpoint-custom-settings');
    expect(list).not.toHaveAttribute('open');
    expect(within(list).getByText('Custom settings (3)')).toBeInTheDocument();
    const rows = within(screen.getByTestId('checkpoint-custom-setting-list')).getAllByRole(
      'listitem',
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      'SwitchesApp_Switches__cHierarchy3 records',
      'EndpointsEndpoints__cList1 record',
      'acme__Hidden__c',
    ]);
    for (const setting of OFFERED) {
      expect(
        screen.getByTestId(`checkpoint-custom-setting-${setting.objectApiName}`),
      ).not.toBeChecked();
    }
    expect(screen.getByTestId('checkpoint-custom-settings-all')).not.toBeChecked();
  });

  it('offers no custom setting when the scope lists none', () => {
    renderTake();
    answerScope({ customSettings: [] });
    expect(screen.queryByTestId('checkpoint-custom-settings')).toBeNull();
    answerScope();
    expect(screen.queryByTestId('checkpoint-custom-settings')).toBeNull();
  });

  it('asks the scope of everything with the custom settings ticked once they rest, and takes them', () => {
    renderTake();
    answerScope({ customSettings: OFFERED });

    fireEvent.click(screen.getByTestId('checkpoint-custom-setting-Endpoints__c'));
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
    // The sentence of what stays out no longer names custom settings.
    expect(screen.getByTestId('checkpoint-left-out-always').textContent).toBe(
      'Left out: users, permissions, setup, Chatter, history and log objects, the documents of the Documents tab.',
    );
    expect(host.current?.sent('checkpoint:scope')).toHaveLength(1);
    settle();
    expect(host.current?.lastPayload('checkpoint:scope')).toEqual({
      orgId: 'org-dev',
      mode: 'everything',
      customSettings: ['Endpoints__c'],
    });
    answerScope({ customSettings: OFFERED });
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toEqual({
      orgId: 'org-dev',
      name: 'Oct 22, 2026, 2:00 PM',
      mode: 'everything',
      customSettings: ['Endpoints__c'],
      keepDays: 30,
    });
  });

  it('ticks every custom setting at once, and untick them all to take none, which sends no custom setting', () => {
    renderTake();
    answerScope({ customSettings: OFFERED });

    fireEvent.click(screen.getByTestId('checkpoint-custom-settings-all'));
    for (const setting of OFFERED) {
      expect(
        screen.getByTestId(`checkpoint-custom-setting-${setting.objectApiName}`),
      ).toBeChecked();
    }
    settle();
    expect(host.current?.lastPayload('checkpoint:scope')).toMatchObject({
      customSettings: ['App_Switches__c', 'Endpoints__c', 'acme__Hidden__c'],
    });

    fireEvent.click(screen.getByTestId('checkpoint-custom-settings-all'));
    settle();
    // The scope of everything, answered already, is the choice's again.
    expect(screen.getByTestId('checkpoint-take-start')).toBeEnabled();
    expect(screen.getByTestId('checkpoint-left-out-always').textContent).toMatch(
      /custom settings unless you pick them/,
    );
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).not.toHaveProperty('customSettings');
  });

  it('asks the scope of the objects picked with the custom settings ticked', () => {
    renderTake();
    answerScope({ customSettings: OFFERED });
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    fireEvent.click(screen.getByTestId('checkpoint-pick-Account'));
    fireEvent.click(screen.getByTestId('checkpoint-custom-setting-App_Switches__c'));
    settle();

    expect(host.current?.lastPayload('checkpoint:scope')).toEqual({
      orgId: 'org-dev',
      mode: 'picked',
      objects: ['Account'],
      customSettings: ['App_Switches__c'],
    });
    act(() =>
      host.current?.answer(
        'checkpoint:scope',
        'checkpoint:scope:response',
        scopeAnswer({ mode: 'picked', customSettings: OFFERED }),
      ),
    );
    fireEvent.click(screen.getByTestId('checkpoint-take-start'));
    expect(host.current?.lastPayload('checkpoint:take')).toMatchObject({
      mode: 'picked',
      objects: ['Account'],
      customSettings: ['App_Switches__c'],
    });
  });

  it('says the refusal of a user without Customize Application, offers no take, and keeps the boxes to untick', () => {
    renderTake();
    answerScope({ customSettings: OFFERED });
    fireEvent.click(screen.getByTestId('checkpoint-custom-setting-Endpoints__c'));
    settle();
    const message =
      "admin@example.com needs Customize Application to keep and rewind custom settings, and doesn't have it: View All Custom Settings lets a user read them, never write them. Leave the custom settings out of the checkpoint, or give the user Customize Application. No record was read or written.";
    act(() =>
      host.current?.answer('checkpoint:scope', 'checkpoint:scope:response', {
        orgId: 'org-dev',
        mode: 'everything',
        objects: [],
        leftOut: [],
        estimate: { records: 0, apiRequests: 0, apiRequestsLeft: 0, seconds: 0, bytes: 0 },
        refusal: { code: 'PERMISSIONS', message },
      }),
    );

    expect(screen.getByTestId('checkpoint-refusal').textContent).toBe(message);
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
    fireEvent.click(screen.getByTestId('checkpoint-custom-setting-Endpoints__c'));
    settle();
    expect(screen.getByTestId('checkpoint-take-start')).toBeEnabled();
  });
});

describe('TakeCheckpoint — View All and Modify All per object', () => {
  beforeEach(() => {
    host.current = fakeHost();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(2026, 9, 22, 14, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Let the boxes ticked rest, as they do before their scope is asked. */
  const settle = (): void =>
    act(() => {
      vi.advanceTimersByTime(600);
    });

  it('says before it runs that a user without View All Data and Modify All Data holds only what they hold whole, per object, and what their rewind leaves', () => {
    renderTake();
    answerScope(perObjectScope());
    expect(screen.getByTestId('checkpoint-access-per-object').textContent).toBe(
      "admin@example.com doesn't have View All Data and Modify All Data: the checkpoint holds only the objects admin@example.com has View All and Modify All on, per object — or, for an object with no permissions of its own, on every record it hangs from — and leaves out the others, tasks and events, products and price books, files and custom settings always. A rewind by admin@example.com leaves what another user deleted since in the recycle bin.",
    );
    // Within the card the take is asked from, before its button.
    expect(
      within(screen.getByTestId('checkpoint-before-it-runs')).getByTestId(
        'checkpoint-access-per-object',
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('checkpoint-take-start')).toBeEnabled();
  });

  it('says nothing of permissions per object to a user with View All Data and Modify All Data', () => {
    renderTake();
    const [account] = scopeAnswer().objects;
    answerScope({ objects: [{ ...account, access: 'org' }] });
    expect(screen.queryByTestId('checkpoint-access-per-object')).toBeNull();
    expect(screen.queryByTestId('checkpoint-left-out-access')).toBeNull();
  });

  it('lists the objects left out for the user’s permissions apart, each with why, and what any checkpoint leaves out under its own summary', () => {
    renderTake();
    answerScope(perObjectScope());
    const access = screen.getByTestId('checkpoint-left-out-access');
    expect(access.querySelector('summary')?.textContent).toBe(
      'See the 5 objects left out for the permissions of admin@example.com, and why',
    );
    expect(
      within(access)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      `Task — ${LEFT_OUT_FOR_ACCESS.activities}`,
      `Event — ${LEFT_OUT_FOR_ACCESS.activities}`,
      `Opportunity — ${LEFT_OUT_FOR_ACCESS.noModifyAll}`,
      `OpportunityLineItem — ${LEFT_OUT_FOR_ACCESS.parentNotSeen} (${LEFT_OUT_DETAIL})`,
      `Product2 — ${LEFT_OUT_FOR_ACCESS.catalog}`,
    ]);
    const others = screen.getByTestId('checkpoint-left-out');
    expect(others.querySelector('summary')?.textContent).toBe('See the object left out, and why');
    expect(
      within(others)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([`FeedItem — ${CHATTER_LEFT_OUT}`]);
  });

  it('says why an object is left out in the interface’s language, whatever words the extension kept', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(() => i18n.changeLanguage('fr'));
    try {
      renderTake();
      answerScope(
        scopeAnswer({
          leftOut: [
            { objectApiName: 'FeedItem', code: 'chatter', reason: CHATTER_LEFT_OUT },
            {
              objectApiName: 'Lead',
              code: 'unreadable',
              reason: 'Left out: the org refuses to read it whole (OPERATION_TOO_LARGE).',
              detail: 'OPERATION_TOO_LARGE',
            },
            {
              objectApiName: 'Case',
              code: 'pastTheLimit',
              reason:
                "Case has 600000 records, past the checkpoint's limit of 500000 for one object: " +
                'left out of the checkpoint, as part of it would be taken for all of it.',
              records: 600_000,
              limit: 500_000,
            },
          ],
        }),
      );
      const items = within(screen.getByTestId('checkpoint-left-out'))
        .getAllByRole('listitem')
        .map((item) => item.textContent);
      expect(items[0]).toBe(`FeedItem — ${fr.checkpointNotes.leftOut.chatter}`);
      // The org's own words stay as it said them.
      expect(items[1]).toBe(
        `Lead — ${fr.checkpointNotes.leftOut.unreadable} (OPERATION_TOO_LARGE)`,
      );
      expect(items[2]).toContain(`Case a ${formatNumber(600_000)} enregistrements`);
      expect(items[2]).toContain(`la limite de ${formatNumber(500_000)}`);
      // The limit that holds the cases with the 2,424 records the take keeps.
      expect(items[2]).toContain(`« Enregistrements au plus » à ${formatNumber(602_424)} ou plus`);
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('says in the extension’s words why an object is left out when its entry names no code', () => {
    renderTake();
    answerScope(
      scopeAnswer({
        leftOut: [{ objectApiName: 'FeedItem', reason: 'Chatter posts are left out.' }],
      }),
    );
    expect(
      within(screen.getByTestId('checkpoint-left-out')).getByRole('listitem').textContent,
    ).toBe('FeedItem — Chatter posts are left out.');
  });

  it('names an object the user’s permissions leave out, looked for by name among the objects to pick, with why it can’t be picked', () => {
    renderTake();
    answerScope(perObjectScope());
    fireEvent.click(screen.getByTestId('checkpoint-scope-picked'));
    // Not looked for, the list offers only what can be picked.
    expect(screen.queryByTestId('checkpoint-pick-not-held-Task')).toBeNull();

    fireEvent.change(screen.getByTestId('checkpoint-object-filter'), { target: { value: 'task' } });
    const task = screen.getByTestId('checkpoint-pick-not-held-Task');
    expect(task.textContent).toBe(`Task — can't be picked${LEFT_OUT_FOR_ACCESS.activities}`);
    // Named, never offered: there is no box to tick for it.
    expect(within(task).queryByRole('checkbox')).toBeNull();
    expect(screen.queryByTestId('checkpoint-pick-Task')).toBeNull();
    expect(screen.queryByText('No object matches.')).toBeNull();

    // An object the org has none of is still said not to match.
    fireEvent.change(screen.getByTestId('checkpoint-object-filter'), { target: { value: 'zzz' } });
    expect(screen.getByText('No object matches.')).toBeInTheDocument();

    // What any checkpoint leaves out is not named so: it is no object to pick.
    fireEvent.change(screen.getByTestId('checkpoint-object-filter'), { target: { value: 'feed' } });
    expect(screen.queryByTestId('checkpoint-pick-not-held-FeedItem')).toBeNull();
  });

  it('says before a custom setting is ticked that one refuses the take of a user without View All Data and Modify All Data, and names it before Start once ticked', () => {
    const offered = [
      { objectApiName: 'Endpoints__c', label: 'Endpoints', kind: 'list' as const, records: 1 },
    ];
    renderTake();
    answerScope(perObjectScope({ customSettings: offered }));
    const note = screen.getByTestId('checkpoint-custom-settings-per-object');
    expect(note.textContent).toBe(
      "admin@example.com doesn't have View All Data and Modify All Data: a custom setting ticked refuses the take, as no permission on an object proves who sees and writes every row.",
    );
    // Read with each box, as its hint is.
    const box = screen.getByTestId('checkpoint-custom-setting-Endpoints__c');
    expect(box.getAttribute('aria-describedby')?.split(' ')).toContain(note.id);
    expect(screen.getByTestId('checkpoint-custom-settings-all')).toHaveAccessibleDescription(
      expect.stringContaining('a custom setting ticked refuses the take'),
    );

    fireEvent.click(box);
    settle();
    const message =
      "admin@example.com doesn't have View All Data and Modify All Data, and the checkpoint can't hold Endpoints__c, asked for by name. Endpoints__c: Without View All Data and Modify All Data, custom settings are left out: no permission on an object proves the user sees and writes every row. Leave it out, or give the user View All Data and Modify All Data. No record was read.";
    answerScope(
      perObjectScope({ customSettings: offered, refusal: { code: 'PERMISSIONS', message } }),
    );
    // Why no permission holds a custom setting is under the box, said above.
    expect(screen.getByTestId('checkpoint-refusal').textContent).toBe(
      "admin@example.com doesn't have View All Data and Modify All Data, and the checkpoint can't hold Endpoints__c, asked for by name. Leave these objects out, or give the user View All Data and Modify All Data. No record was read.",
    );
    expect(screen.getByTestId('checkpoint-take-start')).toBeDisabled();
    expect(host.current?.sent('checkpoint:take')).toEqual([]);
  });

  it('says no such thing of custom settings to a user with View All Data and Modify All Data', () => {
    renderTake();
    answerScope({
      customSettings: [{ objectApiName: 'Endpoints__c', label: 'Endpoints', kind: 'list' }],
    });
    expect(screen.queryByTestId('checkpoint-custom-settings-per-object')).toBeNull();
    expect(
      screen.getByTestId('checkpoint-custom-setting-Endpoints__c').getAttribute('aria-describedby'),
    ).not.toContain(' ');
  });
});
