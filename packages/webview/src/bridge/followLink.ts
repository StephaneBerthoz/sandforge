import i18n from 'i18next';
import { useAppStore, type ModuleRoute } from '../stores/useAppStore';
import { useNotificationStore } from '../stores/useNotificationStore';

/** The notice of the last link not followed: the next takes its place, so that links in a row push no other notice out. */
let notice: string | undefined;

/**
 * Follow a link to a page of SandForge, `route`, on the panel it reached.
 *
 * A link comes from anyone, and leaving a page drops what it holds: the Stop
 * of a run under way, a key shown once, a draft. So a link changes no page. On
 * a panel that shows the page it names, it opens its template, or nothing; on
 * one that went on to another page, that page stays, and a notice says what
 * the link asks for and how to follow it. It has no button to go there: a
 * click meant for the page could land on it.
 *
 * @param seedTemplateId - The built-in template a link to Seed names.
 */
export function followLink(route: ModuleRoute, seedTemplateId?: string): void {
  const { currentRoute, navigate } = useAppStore.getState();
  const { addNotification, removeNotification } = useNotificationStore.getState();
  if (notice !== undefined) removeNotification(notice);
  notice = undefined;
  if (currentRoute === route) {
    // No org comes with a link's template, whatever the message holds.
    if (seedTemplateId) navigate(route, { seedMode: 'quick-seed', seedTemplateId });
    return;
  }
  const page = i18n.t(`nav.${route}`);
  notice = addNotification({
    level: 'info',
    title: i18n.t('bridge.linkKept.title', { page }),
    message: i18n.t('bridge.linkKept.message', { shown: i18n.t(`nav.${currentRoute}`), page }),
  });
}
