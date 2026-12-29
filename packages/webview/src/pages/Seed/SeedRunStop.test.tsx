import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import ja from '../../i18n/locales/ja.json';
import { refusalsOf, SeedStoppedByFile } from './SeedRunStop';

const WHY =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';

describe('refusalsOf', () => {
  it('leaves out why the file stopped the run, which refused no record, and nothing else', () => {
    const refused = 'REQUIRED_FIELD_MISSING: Required fields are missing: [Name]';
    expect(refusalsOf({ errors: [refused, WHY] }, WHY)).toEqual([refused]);
    expect(refusalsOf({ errors: [refused, WHY] }, undefined)).toEqual([refused, WHY]);
  });
});

describe('SeedStoppedByFile', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says what gives the file its place back, what to do with the last records, and what the disk said', () => {
    render(<SeedStoppedByFile result={{ stoppedByFile: WHY }} testId="stop" />);

    const said = [...screen.getByTestId('stop').querySelectorAll('p')].map((p) => p.textContent);
    expect(said).toHaveLength(3);
    expect(said[0]).toContain('Free some disk space, or restore the right to write there.');
    expect(said[1]).toContain('delete its records there with “Sweep first” ticked');
    expect(said[2]).toBe(
      'The call of Contact was not sent, nor any after it: the file on this machine that keeps ' +
        'what the run writes took no more lines. The disk is full (ENOSPC).',
    );
  });

  it('says it in Japanese', async () => {
    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    await i18n.changeLanguage('ja');
    render(<SeedStoppedByFile result={{ stoppedByFile: WHY }} testId="stop" />);

    const said = screen.getByTestId('stop').textContent;
    expect(said).toContain('ディスクの空き容量を増やすか');
    expect(said).toContain('Contact の呼び出しも');
    expect(said).not.toContain("The run's file");
  });

  it('says nothing of a seed its file did not stop', () => {
    render(<SeedStoppedByFile result={{}} testId="stop" />);

    expect(screen.queryByTestId('stop')).toBeNull();
  });
});
