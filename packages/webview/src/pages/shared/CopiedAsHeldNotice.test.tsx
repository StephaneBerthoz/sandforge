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
    render(<CopiedAsHeldNotice module="seedClone" testId="notice" />);

    const said = screen.getByTestId('notice').textContent ?? '';
    expect(said).toContain('a clone from an org does not anonymize');
    expect(said).toContain('A Forge clone anonymizes');
    expect(said).toContain('Recognized personal fields');
  });

  it('says of a sync unticked from the mode everything how to have it anonymize', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    render(<CopiedAsHeldNotice module="sync" testId="notice" />);

    const said = screen.getByTestId('notice').textContent ?? '';
    expect(said).toContain('this sync is unticked from it');
    expect(said).toContain('Tick Anonymize recognized personal fields');
    expect(said).toContain('Recognized personal fields (automatic)');
  });

  it('says that CSV Upload writes the file’s personal data as it holds it, and how to mask it', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    render(<CopiedAsHeldNotice module="seedCsv" testId="notice" />);

    const said = screen.getByTestId('notice').textContent ?? '';
    expect(said).toContain('CSV Upload does not anonymize');
    expect(said).toContain('as the file holds it');
    expect(said).toContain('Recognized personal fields (automatic)');
  });

  it('says that a real-time session writes each change’s personal data as the source holds it, and when to mask it', () => {
    useAnonymizationModeStore.setState({ setting: 'everything' });
    render(<CopiedAsHeldNotice module="realtime" testId="notice" />);

    const said = screen.getByTestId('notice').textContent ?? '';
    expect(said).toContain('a real-time session does not anonymize');
    expect(said).toContain('Once the session has stopped');
    expect(said).toContain('Recognized personal fields (automatic)');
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
