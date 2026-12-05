import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import type { CliOrgChoice } from '@sandforge/shared';
import { CliOrgPicker, cliOrgChoicesOf, tickedAtFirst } from './CliOrgPicker';

const SCRATCH: CliOrgChoice = {
  username: 'scratch@acme.test',
  alias: 'feature-x',
  host: 'fresh-dev-ed.scratch.my.salesforce.com',
  presumed: 'scratch',
  registered: false,
};
const SANDBOX: CliOrgChoice = {
  username: 'qa@acme.test.qa',
  host: 'acme--qa.sandbox.my.salesforce.com',
  presumed: 'sandbox',
  registered: false,
};
const DEVELOPER: CliOrgChoice = {
  username: 'dev@acme.test',
  alias: 'dev-ed',
  host: 'acme-dev-ed.develop.my.salesforce.com',
  presumed: 'developer',
  registered: false,
};
const PRODUCTION: CliOrgChoice = {
  username: 'admin@client.test',
  alias: 'client-prod',
  host: 'client.my.salesforce.com',
  presumed: 'production',
  registered: false,
};
const HELD: CliOrgChoice = { ...DEVELOPER, username: 'held@acme.test', registered: true };

const ALL = [SCRATCH, SANDBOX, DEVELOPER, PRODUCTION, HELD];

/** Whether the box of `org` is ticked. */
const isTicked = (org: CliOrgChoice): boolean =>
  (screen.getByTestId(`cli-org-option-${org.username}`) as HTMLInputElement).checked;

describe('CliOrgPicker', () => {
  it('starts with scratch orgs, sandboxes and Developer Editions ticked, production never', () => {
    render(<CliOrgPicker orgs={ALL} onImport={vi.fn()} onCancel={vi.fn()} />);

    expect(isTicked(SCRATCH)).toBe(true);
    expect(isTicked(SANDBOX)).toBe(true);
    expect(isTicked(DEVELOPER)).toBe(true);
    expect(isTicked(PRODUCTION)).toBe(false);
    // Already held: not imported again unless ticked.
    expect(isTicked(HELD)).toBe(false);
    expect(screen.getByTestId('cli-org-picker')).toHaveTextContent('Already in SandForge');
  });

  it('names each org by its alias, its user and its host, with what it is taken for', () => {
    render(<CliOrgPicker orgs={[PRODUCTION, SANDBOX]} onImport={vi.fn()} onCancel={vi.fn()} />);

    const list = screen.getByTestId('cli-org-picker');
    expect(list).toHaveTextContent('client-prod');
    expect(list).toHaveTextContent('admin@client.test · client.my.salesforce.com');
    expect(list).toHaveTextContent('PROD');
    // No alias: the user names it, the host under it.
    expect(list).toHaveTextContent('qa@acme.test.qa');
    expect(list).toHaveTextContent('acme--qa.sandbox.my.salesforce.com');
    expect(list).toHaveTextContent('The Salesforce CLI holds 2 orgs');
  });

  it('imports the orgs ticked and no other', () => {
    const onImport = vi.fn();
    render(<CliOrgPicker orgs={ALL} onImport={onImport} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByTestId(`cli-org-option-${SANDBOX.username}`));
    fireEvent.click(screen.getByTestId(`cli-org-option-${PRODUCTION.username}`));
    fireEvent.click(screen.getByTestId('cli-org-picker-import'));

    expect(onImport).toHaveBeenCalledWith([
      SCRATCH.username,
      DEVELOPER.username,
      PRODUCTION.username,
    ]);
  });

  it('holds its Import while nothing is ticked, and counts what is', () => {
    render(<CliOrgPicker orgs={[PRODUCTION, HELD]} onImport={vi.fn()} onCancel={vi.fn()} />);

    const button = screen.getByTestId('cli-org-picker-import');
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByTestId(`cli-org-option-${HELD.username}`));
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('Import 1 org');
  });

  it('takes the focus to its title, and Cancel imports nothing', () => {
    const onImport = vi.fn();
    const onCancel = vi.fn();
    render(<CliOrgPicker orgs={ALL} onImport={onImport} onCancel={onCancel} />);

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: /Choose the orgs/ }));
    fireEvent.click(screen.getByTestId('cli-org-picker-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onImport).not.toHaveBeenCalled();
  });
});

describe('tickedAtFirst', () => {
  it('ticks an org not yet held unless it is taken for production', () => {
    expect([SCRATCH, SANDBOX, DEVELOPER, PRODUCTION, HELD].map(tickedAtFirst)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe('cliOrgChoicesOf', () => {
  it('reads the list the host sends', () => {
    expect(cliOrgChoicesOf({ orgs: ALL })).toEqual(ALL);
  });

  it.each([
    ['no list', {}],
    ['an org with no user', { orgs: [{ ...SCRATCH, username: '' }] }],
    ['an org of an unknown kind', { orgs: [{ ...SCRATCH, presumed: 'trial' }] }],
    ['an org that does not say whether it is held', { orgs: [{ ...SCRATCH, registered: 'no' }] }],
  ])('reads nothing of %s', (_what, payload) => {
    expect(cliOrgChoicesOf(payload)).toBeUndefined();
  });
});
