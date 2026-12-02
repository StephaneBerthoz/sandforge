import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { CopiedAsHeldNotice } from './CopiedAsHeldNotice';

describe('CopiedAsHeldNotice', () => {
  beforeEach(() => {
    useAnonymizationModeStore.setState({ setting: undefined });
  });

  it('says, in the mode everything, that the module copies the personal data as held, and the ways that do not', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    render(<CopiedAsHeldNotice module="sync" testId="notice" />);

    const said = screen.getByTestId('notice').textContent ?? '';
    expect(said).toContain('Sync does not anonymize');
    expect(said).toContain('A Forge clone anonymizes');
    expect(said).toContain('Every personal field');
  });

  it('says nothing in any other mode, which promised no such thing', () => {
    for (const setting of [undefined, 'ask', 'standard'] as const) {
      useAnonymizationModeStore.setState({ setting });
      const { unmount } = render(<CopiedAsHeldNotice module="seedClone" testId="notice" />);
      expect(screen.queryByTestId('notice')).toBeNull();
      unmount();
    }
  });
});
