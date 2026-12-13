import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '../../i18n';
import type { InventoryRow, OrgInventory } from '@sandforge/shared';

import { InThisOrg } from './InThisOrg';

/*
 * "In this org" of a Frozen load killed during its first call, before it
 * named a record it created: listed by that call alone, with no end. No
 * removal or sweep reads it; said with the words of a call a sweep settles,
 * the tab sent the user to a --sweep-list that shows nothing of it.
 */

const SAS = '/home/someone/.sandforge-sas';

const loadOf = (over: Partial<InventoryRow>): InventoryRow => ({
  kind: 'frozen',
  module: 'frozen',
  runId: '2026-12-04T10:00:00.000Z',
  startedAt: '2026-12-04T10:00:00.000Z',
  state: 'unfinished',
  objects: [],
  inFlightCall: { objectApiName: 'Contact', rows: 150, at: '2026-12-04T10:01:00.000Z' },
  takeBack: {
    command: {
      tool: 'frozen',
      words: [
        'remove',
        '--config',
        '<frozen.json>',
        '--sas-dir',
        SAS,
        '--target',
        'TGT',
        '--preview',
      ],
    },
  },
  ...over,
});

const inventory = (rows: InventoryRow[]): OrgInventory => ({
  readAt: '2026-12-04T12:00:00.000Z',
  rows,
  notTracked: [],
  unread: [],
  panelRead: true,
  organizationIdKnown: true,
});

const show = (rows: InventoryRow[]) =>
  render(
    <InThisOrg
      org="TGT"
      inventory={inventory(rows)}
      loading={false}
      onRetry={vi.fn()}
      recountRequests={0}
      maxRequests={50}
      recounting={false}
      onRecount={vi.fn()}
      onExport={vi.fn()}
      onOpen={vi.fn()}
    />,
  );

describe('InThisOrg, a Frozen load killed during its first call', () => {
  it('names the call, and says no removal or sweep reads it and what ends its naming, never --sweep-list', () => {
    show([loadOf({})]);

    const text = within(screen.getByTestId('in-this-org-kind-frozen')).getByTestId(
      'in-this-org-row-frozen-in-flight',
    ).textContent;
    expect(text).toContain('Stopped during a call of Contact — rows: 150, sent 2026-12-04 10:01.');
    expect(text).toContain(
      'It stopped before it named a record it created: no removal or sweep reads the call.',
    );
    expect(text).not.toContain('--sweep-list');
    expect(text).not.toContain('Nothing in the panel settles it');
  });

  it('keeps for the call of a load that named records the words of a call its removal settles', () => {
    show([
      loadOf({
        endedAt: '2026-12-04T10:05:00.000Z',
        state: 'ended',
        objects: [{ objectApiName: 'Account', left: 1 }],
      }),
    ]);

    const text = within(screen.getByTestId('in-this-org-kind-frozen')).getByTestId(
      'in-this-org-row-frozen-in-flight',
    ).textContent;
    expect(text).toContain("Its removal's --sweep-list shows what the run's user created then");
    expect(text).not.toContain('before it named a record');
  });
});
