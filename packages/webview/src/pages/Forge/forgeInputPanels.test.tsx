import { Suspense } from 'react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/**
 * When the input step's other panels load. Each stand-in notes when its
 * module is evaluated: the step imported them up front, so every panel showing
 * Forge parsed the past runs' removal and the Template and AI tabs before it
 * painted its Record ID field.
 */
const evaluated = new Set<string>();

function stand(name: string) {
  evaluated.add(name);
  return { [name]: () => <div data-testid={`panel-${name}`}>{name}</div> };
}

/*
 * Each test starts as a panel does, none of them in yet: a module comes once
 * for as long as its registry lasts, so each has a registry of its own.
 */
let panels: typeof import('./forgeInputPanels');
beforeEach(async () => {
  vi.resetModules();
  evaluated.clear();
  vi.doMock('./ForgeHistoryPanel', () => stand('ForgeHistoryPanel'));
  vi.doMock('./ForgeTemplatePanel', () => stand('ForgeTemplatePanel'));
  vi.doMock('./ForgeAIPanel', () => stand('ForgeAIPanel'));
  vi.doMock('./ForgeRecordAsApex', () => stand('ForgeRecordAsApex'));
  vi.doMock('../../components/ui/DangerConfirm', () => stand('DangerConfirm'));
  panels = await import('./forgeInputPanels');
});

describe('forgeInputPanels', () => {
  it('loads no panel until it is drawn, then that panel only', async () => {
    expect([...evaluated]).toEqual([]);

    const { ForgeAIPanel } = panels as unknown as Record<string, React.FC>;
    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <ForgeAIPanel />
      </Suspense>,
    );

    expect(screen.getByTestId('loading')).toBeDefined();
    expect(await screen.findByTestId('panel-ForgeAIPanel')).toBeDefined();
    expect([...evaluated]).toEqual(['ForgeAIPanel']);
  });

  it('loads the question asked before a template goes once it is drawn, under its own name', async () => {
    expect(evaluated.has('DangerConfirm')).toBe(false);
    const { TemplateDeleteQuestion } = panels as unknown as Record<string, React.FC>;

    render(
      <Suspense fallback={null}>
        <TemplateDeleteQuestion />
      </Suspense>,
    );

    expect(await screen.findByTestId('panel-DangerConfirm')).toBeDefined();
  });

  it('loads each panel under its own name', async () => {
    for (const name of ['ForgeHistoryPanel', 'ForgeTemplatePanel', 'ForgeRecordAsApex']) {
      const Panel = (panels as unknown as Record<string, React.FC>)[name];
      const { unmount } = render(
        <Suspense fallback={null}>
          <Panel />
        </Suspense>,
      );
      expect(await screen.findByTestId(`panel-${name}`)).toBeDefined();
      unmount();
    }
  });
});
