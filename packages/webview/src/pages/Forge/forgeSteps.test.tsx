import { Suspense } from 'react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/**
 * When the Forge steps past the input load. Each stand-in notes when its
 * module is evaluated: the page imported all five up front, so every panel
 * showing Forge parsed review, execution and the results before its input.
 */
const evaluated = new Set<string>();

function stand(name: string) {
  evaluated.add(name);
  return { [name]: () => <div data-testid={`step-${name}`}>{name}</div> };
}

/*
 * Each test starts as a panel does, none of them in yet: a module comes once
 * for as long as its registry lasts, so each has a registry of its own.
 */
let steps: typeof import('./forgeSteps');
beforeEach(async () => {
  vi.resetModules();
  evaluated.clear();
  vi.doMock('./ForgeDiscovery', () => stand('ForgeDiscovery'));
  vi.doMock('./ForgeReview', () => stand('ForgeReview'));
  vi.doMock('./ForgeExecution', () => stand('ForgeExecution'));
  vi.doMock('./ForgeResults', () => stand('ForgeResults'));
  vi.doMock('../../components/ui/OrgRibbon', () => stand('OrgRibbon'));
  steps = await import('./forgeSteps');
});

describe('forgeSteps', () => {
  it('loads no step until the run reaches it, then that step only', async () => {
    expect([...evaluated]).toEqual([]);

    const { ForgeExecution } = steps as unknown as Record<string, React.FC>;
    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <ForgeExecution />
      </Suspense>,
    );

    expect(screen.getByTestId('loading')).toBeDefined();
    expect(await screen.findByTestId('step-ForgeExecution')).toBeDefined();
    expect([...evaluated]).toEqual(['ForgeExecution']);
  });

  it('fetches the ribbon of the two orgs with Review, no sooner: the input does not draw it', async () => {
    expect(evaluated.has('OrgRibbon')).toBe(false);
    steps.preloadStepsAfter('input');
    expect(evaluated.has('OrgRibbon')).toBe(false);

    steps.preloadStepsAfter('discovery');
    await vi.waitFor(() => expect(evaluated.has('OrgRibbon')).toBe(true));
  });

  it('loads each step under its own name', async () => {
    for (const name of ['ForgeDiscovery', 'ForgeReview', 'ForgeResults']) {
      const Step = (steps as unknown as Record<string, React.FC>)[name];
      const { unmount } = render(
        <Suspense fallback={null}>
          <Step />
        </Suspense>,
      );
      expect(await screen.findByTestId(`step-${name}`)).toBeDefined();
      unmount();
    }
  });
});
