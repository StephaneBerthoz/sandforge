import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import ja from '../../i18n/locales/ja.json';
import type { ForgeChangeEvents } from '@sandforge/shared';
import { ChangeEventsLine } from './ChangeEventsLine';

const PUBLISHING: ForgeChangeEvents = {
  published: ['Account', 'Contact'],
  subscribers: [
    { objectApiName: 'Account', kind: 'trigger', name: 'AccountCdc', event: 'AccountChangeEvent' },
    {
      objectApiName: 'Contact',
      kind: 'flow',
      name: 'Contact sync',
      event: 'ContactChangeEvent',
    },
  ],
};

describe('ChangeEventsLine', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says what the org publishes as the run writes, what subscribes to it inside, and that the mute reaches neither', () => {
    render(<ChangeEventsLine changeEvents={PUBLISHING} org="TGT-DEV" testId="cdc" />);

    expect(screen.getByTestId('cdc-published').textContent).toBe(
      'Change Data Capture: TGT-DEV publishes a change event as a record of Account and Contact ' +
        'is created, updated, deleted or undeleted, whoever writes it. What subscribes to them ' +
        'outside TGT-DEV may receive this run’s, and no permission set keeps them in.',
    );
    expect(screen.getByTestId('cdc-subscribers').textContent).toBe(
      'What subscribes to them in TGT-DEV: Apex trigger AccountCdc on AccountChangeEvent and ' +
        'Flow “Contact sync” on ContactChangeEvent. Each may run once the write is committed, as ' +
        'the Automated Process user, which the mute does not reach.',
    );
    expect(screen.queryByTestId('cdc-unread')).toBeNull();
  });

  it('shows nothing when nothing applies, nor once every object it names is left out', () => {
    const { container, rerender } = render(
      <ChangeEventsLine changeEvents={undefined} org="TGT-DEV" testId="cdc" />,
    );
    expect(container.innerHTML).toBe('');

    rerender(
      <ChangeEventsLine
        changeEvents={PUBLISHING}
        org="TGT-DEV"
        leftOut={new Set(['Account', 'Contact'])}
        testId="cdc"
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('drops what is said of an object left out since the read', () => {
    render(
      <ChangeEventsLine
        changeEvents={PUBLISHING}
        org="TGT-DEV"
        leftOut={new Set(['Contact'])}
        testId="cdc"
      />,
    );

    expect(screen.getByTestId('cdc-published').textContent).toContain('a record of Account is');
    expect(screen.getByTestId('cdc-subscribers').textContent).not.toContain('Contact sync');
  });

  it('says what could not be read, as a warning', () => {
    render(
      <ChangeEventsLine
        changeEvents={{
          published: [],
          subscribers: [],
          unread: 'INVALID_TYPE: not supported',
          flowsUnread: 'INVALID_FIELD: no such column',
        }}
        org="TGT-DEV"
        testId="cdc"
      />,
    );

    expect(screen.getByTestId('cdc-unread').textContent).toBe(
      'Whether TGT-DEV publishes change events of these objects could not be read: ' +
        'INVALID_TYPE: not supported',
    );
    expect(screen.getByTestId('cdc-flows-unread').textContent).toBe(
      'The flows change events start in TGT-DEV could not be read: INVALID_FIELD: no such column',
    );
    expect(screen.queryByTestId('cdc-published')).toBeNull();
  });

  it('names an org 組織 in Japanese', async () => {
    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    await i18n.changeLanguage('ja');
    render(<ChangeEventsLine changeEvents={PUBLISHING} org="TGT-DEV" testId="cdc" />);

    expect(screen.getByTestId('cdc-published').textContent).toContain('組織');
  });
});
