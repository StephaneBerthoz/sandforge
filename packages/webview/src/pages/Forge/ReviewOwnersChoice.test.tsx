import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ForgeConfig } from '@sandforge/shared';
import '../../i18n';
import { ReviewOwnersChoice, defaultOwnersOf } from './ReviewOwnersChoice';

const RECORD: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

const TABLES: ForgeConfig = {
  ...RECORD,
  inputMode: 'soql',
  recordId: undefined,
  soqlQuery: 'SELECT Id FROM Account',
};

describe('defaultOwnersOf', () => {
  it('gives a clone of a record or of a query’s records the user it writes as, and keeps the owners of a clone of tables', () => {
    expect(defaultOwnersOf(RECORD)).toBe('me');
    expect(defaultOwnersOf({ ...TABLES, queryScope: 'records' })).toBe('me');
    expect(defaultOwnersOf(TABLES)).toBe('same');
  });
});

describe('ReviewOwnersChoice', () => {
  it('checks the default of a clone of a record and marks it, then says what the same user is for it', () => {
    render(<ReviewOwnersChoice config={RECORD} onChoose={() => undefined} />);

    const me = screen.getByRole('radio', { name: /user the run writes as \(default\)/ });
    expect((me as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('controls-owners-choice-hint').textContent).toContain(
      'by username without the sandbox name',
    );
  });

  it('checks the choice the config holds, and hands over the one picked', () => {
    const onChoose = vi.fn();
    render(<ReviewOwnersChoice config={{ ...TABLES, owners: 'me' }} onChoose={onChoose} />);

    expect((screen.getByTestId('controls-owners-me') as HTMLInputElement).checked).toBe(true);
    // The default of a clone of tables is the same owner, marked as such.
    expect(screen.getByRole('radio', { name: /same user or queue .*\(default\)/ })).toBeDefined();
    expect(screen.getByTestId('controls-owners-choice-hint').textContent).toContain('under its id');

    fireEvent.click(screen.getByTestId('controls-owners-same'));
    expect(onChoose).toHaveBeenCalledWith('same');
  });
});
