import { describe, expect, it } from 'vitest';

import { templateInUseMessage } from './templateInUse.js';

describe('templateInUse', () => {
  const set = { setId: 'set-1', orgName: 'Acme UAT' };

  it('names the set, its org and the two ways on', () => {
    const said = templateInUseMessage('Payroll', set, { resume: 'Resume', abandon: 'Abandon' });
    expect(said).toContain('Template "Payroll" was not deleted: set set-1');
    expect(said).toContain('still open on Acme UAT');
    expect(said).toContain('Resume it to its end (Resume), or give it up (Abandon)');
    expect(said).toContain('Then delete the template.');
  });

  it('gives the flags on the command line, --abandon with the id of the set', () => {
    const said = templateInUseMessage('Payroll', set);
    expect(said).toContain('(--resume)');
    expect(said).toContain('(--abandon set-1)');
    expect(said).not.toContain('Then delete the template');
  });
});
