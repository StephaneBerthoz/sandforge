import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { ForgeOtherPartsNote } from './ForgeOtherPartsNote';

describe('ForgeOtherPartsNote', () => {
  it('counts over the parts what they hold, and names the org', () => {
    render(
      <ForgeOtherPartsNote
        parts={[
          { forgeId: 'forge-cut', records: 1_180 },
          { forgeId: 'forge-resumed', records: 20 },
        ]}
        org="DEV-SANDBOX"
        testId="note"
      />,
    );

    expect(screen.getByTestId('note').textContent).toBe(
      'This run went in parts, one taking up or retrying another: the others still hold ' +
        '1,200 records in DEV-SANDBOX. Delete them from the part that wrote them, on its ' +
        'own line in the history.',
    );
  });

  it('says nothing while no other part holds a record', () => {
    const { container } = render(
      <ForgeOtherPartsNote parts={[]} org="DEV-SANDBOX" testId="note" />,
    );

    expect(container.firstChild).toBeNull();
  });
});
