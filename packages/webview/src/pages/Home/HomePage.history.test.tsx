/**
 * Home's hero on the real bridge: the queries go out, and the answers come
 * back when the test sends them, as the extension sends them. The hero said
 * "Fill <alias> with demo data", and the org was counted for it, before what
 * the org had received was read; then it gave way to the checkpoint. A fake
 * bridge that answers in the first render could not show it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import type { AuditLogEntry, BaseMessage } from '@sandforge/shared';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { developerOrg, fakeHost } from '../Checkpoint/testing/checkpointFixtures';
import type { FakeHost } from '../Checkpoint/testing/checkpointFixtures';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

vi.mock('framer-motion', async () => {
  const React = await import('react');
  const MOTION_KEYS = new Set(['variants', 'initial', 'animate', 'exit', 'transition']);
  const motion = (tag: string) =>
    React.forwardRef<HTMLElement, Record<string, unknown>>((props, ref) =>
      React.createElement(tag, {
        ...Object.fromEntries(Object.entries(props).filter(([key]) => !MOTION_KEYS.has(key))),
        ref,
      }),
    );
  return {
    m: { div: motion('div'), button: motion('button'), tbody: motion('tbody'), tr: motion('tr') },
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { HomePage } from './HomePage';

/** A seed that wrote what it was asked into the org, as the trail keeps it. */
const SEEDED: AuditLogEntry = {
  id: 'e-seed',
  action: 'seed_execute',
  module: 'seed',
  orgId: 'org-dev',
  outcome: 'success',
  details: {},
  timestamp: new Date(Date.now() - 10 * 60_000).toISOString(),
};

/** Answer every request of `type` the page sent, each by its own id. */
function answerAll(type: string, answerType: string, payload: unknown): void {
  const asked = (host.current?.sent(type) ?? []) as BaseMessage[];
  act(() => {
    for (const request of asked) {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: `answer-${request.id}`,
            type: answerType,
            timestamp: Date.now(),
            payload,
            correlationId: request.id,
          },
        }),
      );
    }
  });
}

/** Answer the trail's reads with `entries`. */
function answerRuns(entries: AuditLogEntry[]): void {
  answerAll('reports:audit', 'reports:audit:response', {
    entries,
    total: entries.length,
    offset: 0,
    facets: { modules: [], orgs: [] },
  });
}

describe('Home’s hero while what the org received is read', () => {
  beforeEach(() => {
    host.current = fakeHost();
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    useOrgStore.setState({ orgs: [developerOrg()], selectedOrgId: 'org-dev' });
  });
  afterEach(() => {
    // Unmounted first: the page's reads still in flight end with it.
    cleanup();
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('says neither the fill nor its counts, nor counts the org, until both answers are in', () => {
    render(<HomePage />);

    expect(host.current?.sent('checkpoint:list').length).toBeGreaterThan(0);
    expect(screen.getByTestId('home-hero-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('fill-hero-card')).toBeNull();
    answerRuns([]);
    expect(screen.queryByTestId('fill-hero-card')).toBeNull();
    expect(host.current?.sent('smart-action:analyze')).toEqual([]);

    answerAll('checkpoint:list', 'checkpoint:list:response', { checkpoints: [] });
    expect(screen.getByTestId('fill-hero-card')).toBeInTheDocument();
    // Counted once the fill is the step, for the why under it.
    expect(host.current?.sent('smart-action:analyze')).toHaveLength(1);
  });

  it('never says the fill, nor counts the org, for an org it has filled', () => {
    render(<HomePage />);
    answerRuns([SEEDED]);
    answerAll('checkpoint:list', 'checkpoint:list:response', { checkpoints: [] });

    expect(screen.getByTestId('home-take-checkpoint-hero')).toBeInTheDocument();
    expect(screen.queryByTestId('fill-hero-card')).toBeNull();
    expect(host.current?.sent('smart-action:analyze')).toEqual([]);
  });

  it('offers the fill once a read failed, as the launcher does', () => {
    render(<HomePage />);
    answerRuns([SEEDED]);
    answerAll('checkpoint:list', 'checkpoint:error', {
      message: 'The store cannot be read.',
      retryable: false,
    });

    expect(screen.getByTestId('fill-hero-card')).toBeInTheDocument();
    expect(screen.queryByTestId('home-take-checkpoint-hero')).toBeNull();
  });
});
