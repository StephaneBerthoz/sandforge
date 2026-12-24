import * as z from 'zod';
import { PREBUILT_SEED_TEMPLATES, type NavigationIntentMessage } from '@sandforge/shared';

/**
 * A page asked for by a link (`editorLink.ts`), and on Seed the template
 * SandForge ships it names. A closed list: a link comes from anyone, and an id
 * outside it is refused here, whoever runs the command. The page is told it is
 * a link that asks, so that a panel showing something else stays on it.
 */
export const linkIntentSchema = z
  .object({
    fromLink: z.literal(true),
    seedTemplateId: z.enum(PREBUILT_SEED_TEMPLATES.map((template) => template.id)).optional(),
  })
  .strict();

/** What a page is told when a link asks for it. */
export type LinkIntent = z.infer<typeof linkIntentSchema>;

/**
 * What a `sandforge.open*` command may be asked to start on the page it
 * opens. The launcher's first card, shown while no org is registered, opens
 * Organizations on an import from the Salesforce CLI or on the browser
 * sign-in. Its hero, with one org to fill connected alone, opens Seed on the
 * fill of that org: on the org's own objects that hold no record, else on
 * CRM Starter's confirmation, or on the gallery for a fill again — the
 * launcher cannot read the org, and Seed does. Its row under
 * Fill an org opens Seed on its test data for an Agentforce agent, which sat
 * under the template gallery with nothing outside Seed naming it. Its hero of
 * an org whose session ended opens Organizations on the Reconnect of that org,
 * which it named and left to be clicked again on its card. A link opens a
 * page, and Seed on a template. A command can be run from anywhere with any
 * argument, so anything else is refused: the page opens as it always does.
 */
export const moduleIntentSchema = z.union([
  z.object({ orgAction: z.enum(['import-cli', 'login-web']) }).strict(),
  z.object({ reconnectOrgId: z.string().min(1).max(128) }).strict(),
  z
    .object({
      seedMode: z.literal('fill'),
      targetOrgId: z.string().min(1).max(128),
      // Fill again: the org was filled, and the gallery is what to choose from.
      fillAgain: z.literal(true).optional(),
    })
    .strict(),
  z.object({ seedSection: z.enum(['scenario']) }).strict(),
  linkIntentSchema,
]);

/** A start the page is asked for, as the schema lets it through. */
export type ModuleIntent = z.infer<typeof moduleIntentSchema>;

/**
 * The message that hands a page what it was asked to start, or undefined when
 * the command was run without one, or with an argument the schema refuses.
 *
 * @param moduleId - The page the command opens.
 * @param argument - Whatever the command was run with.
 * @param id - The message id.
 */
export function intentMessageFor(
  moduleId: string,
  argument: unknown,
  id: string,
): NavigationIntentMessage | undefined {
  if (argument === undefined) return undefined;
  const intent = moduleIntentSchema.safeParse(argument);
  if (!intent.success) return undefined;
  return {
    id,
    type: 'navigation:intent',
    timestamp: Date.now(),
    payload: { route: moduleId, ...intent.data },
  };
}

/**
 * The message that brings a panel back to its own page, with nothing to start
 * there: the page opens as on any visit.
 *
 * @param moduleId - The page the command opens.
 * @param id - The message id.
 */
export function backToPageMessage(moduleId: string, id: string): NavigationIntentMessage {
  return { id, type: 'navigation:intent', timestamp: Date.now(), payload: { route: moduleId } };
}

/**
 * Whether a message from a new panel's page says React has mounted it, so a
 * start or What's New posted now reaches a listener: the enveloped
 * `panel:route` the panel sends from an effect of its first commit, the
 * commit in which the bridge's listeners for `navigation:intent` and
 * `whats-new:show` subscribe. A message sent earlier proves only that the
 * bundle is parsing: on an editor in another language than English, the
 * language request leaves while the i18n module loads, before the first
 * render. Self-contained and free of any `vscode` import, so the panel's
 * browser tests post on the very test the extension makes.
 *
 * @param raw - A message as `onDidReceiveMessage` hands it, envelope included.
 */
export function isPageMountedMessage(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false;
  const payload = (raw as { payload?: unknown }).payload;
  return (
    typeof payload === 'object' &&
    payload !== null &&
    (payload as { type?: unknown }).type === 'panel:route'
  );
}
