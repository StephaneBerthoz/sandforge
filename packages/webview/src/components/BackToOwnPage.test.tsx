import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import '../i18n';
import { ALL_ROUTES, useAppStore } from '../stores/useAppStore';
import { BackToOwnPage } from './BackToOwnPage';

describe('BackToOwnPage', () => {
  beforeEach(() => {
    useAppStore.setState({ currentRoute: 'checkpoint', navigationIntent: null });
  });

  it('shows nothing on the page of the panel itself', () => {
    render(<BackToOwnPage moduleId="recovery" route="recovery" />);

    expect(screen.queryByTestId('panel-away')).toBeNull();
  });

  it('says which page the tab shows and leads back to its own', () => {
    render(<BackToOwnPage moduleId="recovery" route="checkpoint" />);

    expect(screen.getByTestId('panel-away').textContent).toContain(
      'The Back into service tab shows Checkpoints.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back to Back into service' }));

    expect(useAppStore.getState()).toMatchObject({
      currentRoute: 'recovery',
      navigationIntent: null,
    });
  });

  it.each(ALL_ROUTES.filter((route) => route !== 'home'))(
    'offers the way back over %s',
    (route) => {
      render(<BackToOwnPage moduleId="home" route={route} />);

      expect(screen.getByRole('button', { name: 'Back to Home' })).toBeDefined();
    },
  );
});
