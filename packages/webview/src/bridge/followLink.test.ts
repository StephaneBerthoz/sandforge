import { beforeEach, describe, expect, it } from 'vitest';
import '../i18n';
import { followLink } from './followLink';
import { useAppStore } from '../stores/useAppStore';
import { useNotificationStore } from '../stores/useNotificationStore';

const TEMPLATE = 'prebuilt-service-cloud-starter';

describe('followLink', () => {
  const said = () =>
    useNotificationStore.getState().notifications.map(({ title, message }) => ({ title, message }));

  beforeEach(() => {
    // The notice of the test before is let go of by a link that is followed.
    useAppStore.setState({ currentRoute: 'seed', navigationIntent: null });
    followLink('seed');
    useNotificationStore.setState({ notifications: [] });
  });

  it('opens the template a link names on a panel that shows Seed, with no org', () => {
    followLink('seed', TEMPLATE);

    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedMode: 'quick-seed',
      seedTemplateId: TEMPLATE,
    });
    expect(said()).toEqual([]);
  });

  it('leaves the page a link names as it is when the panel shows it', () => {
    useAppStore.setState({ currentRoute: 'forge' });

    followLink('forge');

    expect(useAppStore.getState()).toMatchObject({ currentRoute: 'forge', navigationIntent: null });
    expect(said()).toEqual([]);
  });

  it.each([
    ['seed', TEMPLATE],
    ['seed', undefined],
    ['forge', undefined],
  ] as const)(
    'never leaves another page for %s: it stays, and the panel says how to follow the link',
    (route, template) => {
      useAppStore.setState({ currentRoute: 'checkpoint' });

      followLink(route, template);

      expect(useAppStore.getState()).toMatchObject({
        currentRoute: 'checkpoint',
        navigationIntent: null,
      });
      const page = route === 'seed' ? 'Seed' : 'Forge';
      expect(said()).toEqual([
        {
          title: `A link asks for ${page}`,
          message: `Checkpoints is open here, and stays. When you are done with it, go to ${page} from the command palette (Ctrl+K), then open the link again.`,
        },
      ]);
    },
  );

  it('keeps one notice whatever the number of links, and drops it once one is followed', () => {
    const other = useNotificationStore
      .getState()
      .addNotification({ level: 'error', title: 'A run failed', message: 'Its reason' });
    useAppStore.setState({ currentRoute: 'checkpoint' });
    for (let sent = 0; sent < 20; sent += 1) followLink('seed', TEMPLATE);

    expect(useNotificationStore.getState().notifications).toHaveLength(2);

    useAppStore.setState({ currentRoute: 'seed' });
    followLink('seed', TEMPLATE);
    expect(useNotificationStore.getState().notifications.map(({ id }) => id)).toEqual([other]);
  });
});
