import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { RunIdsFile } from './RunIdsFile';

afterEach(cleanup);

describe('RunIdsFile', () => {
  it('gives the file that names every record of the run by its Id, to delete them in the org', () => {
    render(<RunIdsFile runFile="/runs/run-1.ndjson" org="PRODUCTION" />);

    expect(screen.getByTestId('removal-run-ids-file').textContent).toBe(
      'This file, on this computer, names the Id of every record the run created, object by ' +
        'object: open each by its Id in PRODUCTION, and delete it there./runs/run-1.ndjson',
    );
  });

  it('says nothing of a run that keeps no file', () => {
    const { container } = render(<RunIdsFile runFile={undefined} org="PRODUCTION" />);

    expect(container.textContent).toBe('');
  });
});
