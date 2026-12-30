import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ConflictRecord } from './ConflictRecord';

describe('ConflictRecord', () => {
  it('names the record as the target does, its Id beside', () => {
    render(
      <ConflictRecord conflict={{ recordId: '00QSOURCE0000001AA', recordName: 'Jane Doe' }} />,
    );

    expect([...screen.getByTestId('conflict-record').children].map((c) => c.textContent)).toEqual([
      'Jane Doe',
      '00QSOURCE0000001AA',
    ]);
  });

  it('gives the Id alone of a record the target did not name', () => {
    render(<ConflictRecord conflict={{ recordId: '00QSOURCE0000001AA' }} />);

    expect(screen.getByTestId('conflict-record').textContent).toBe('00QSOURCE0000001AA');
  });
});
