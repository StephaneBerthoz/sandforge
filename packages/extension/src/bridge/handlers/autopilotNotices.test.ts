import { describe, expect, it, vi } from 'vitest';
import type { NotificationMessage } from '@sandforge/shared';
import { AUTOPILOT_NOTICES, sendAutopilotNotice, type AutopilotNotice } from './autopilotNotices';

/** What the panels are told. */
function told(code: AutopilotNotice, about?: Parameters<typeof sendAutopilotNotice>[2]) {
  const postToWebview = vi.fn();
  const deps = { broker: { postToWebview }, nextId: () => 'n-1', log: vi.fn() };
  sendAutopilotNotice(deps as unknown as Parameters<typeof sendAutopilotNotice>[0], code, about);
  return (postToWebview.mock.calls[0][0] as NotificationMessage).payload;
}

describe('sendAutopilotNotice', () => {
  it.each(AUTOPILOT_NOTICES)('gives %s its code, for the panel to say it', (code) => {
    expect(told(code)).toMatchObject({ code, title: 'Autopilot' });
  });

  it('gives why it failed apart from the English that opens it', () => {
    expect(told('AUTOPILOT_SCAN_FAILED', { error: new Error('socket hang up') })).toMatchObject({
      level: 'error',
      message: 'Schema scan failed: socket hang up',
      said: ['socket hang up'],
    });
  });

  it('names the object left out', () => {
    expect(told('AUTOPILOT_OBJECT_SKIPPED', { object: 'Case' })).toMatchObject({
      level: 'info',
      message: 'Skipped node: Case',
      params: { object: 'Case' },
    });
  });
});
