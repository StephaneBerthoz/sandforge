import * as z from 'zod';
import { LINK_TEMPLATE_PARAM } from '@sandforge/shared';
import { MODULE_COMMANDS } from './moduleCommands';
import { linkIntentSchema, type LinkIntent } from './moduleIntent';
import { SIDE_PANEL_COMMAND } from './startupOpen';

/** The longest path and query of a link that are read: past them, they name nothing. */
const LONGEST_PATH = 64;
const LONGEST_QUERY = 2_048;

/** The page a link names by its path, `/seed`; none for a link to SandForge itself. */
const pageSchema = z
  .string()
  .max(LONGEST_PATH)
  .transform((path) => path.replace(/^\/|\/$/g, ''))
  .pipe(z.enum(['', ...MODULE_COMMANDS.map((entry) => entry.moduleId)]));

/** The templates a link's query names: the one parameter that is read. */
const templatesSchema = z
  .string()
  .max(LONGEST_QUERY)
  .transform((query) => new URLSearchParams(query).getAll(LINK_TEMPLATE_PARAM));

/** What a link opens, as {@link landingOf} reads it. */
export interface LinkLanding {
  /** The command to run: a module's `sandforge.open*`, or the one that shows the launcher. */
  command: string;
  /** What a page's command is run with: that a link asks, and for Seed a template SandForge ships. */
  intent?: LinkIntent;
  /** What the link names that this version does not have. */
  unknown?: 'page' | 'template';
}

/**
 * What a link opens: `<scheme>://<extension id>/<page>`, and on Seed
 * `?template=<id>`.
 *
 * Anyone can write a link, a hostile page included, so nothing of it is
 * passed on: its path picks a command among those that open a page, its
 * template an id among those SandForge ships. An org, a record, an option or
 * a start it adds is not read, and the page opens as it does from the
 * launcher, told that a link asks: a panel that shows something else stays on
 * it. The rest of a query is left alone rather than refused: the addresses
 * that send a browser on to the editor add parameters of their own.
 *
 * @param link - The path and the query, decoded, as the editor hands them.
 */
export function landingOf(link: { readonly path: string; readonly query: string }): LinkLanding {
  const page = pageSchema.safeParse(link.path);
  if (!page.success) return { command: SIDE_PANEL_COMMAND, unknown: 'page' };
  const opened = MODULE_COMMANDS.find((entry) => entry.moduleId === page.data);
  if (!opened) return { command: SIDE_PANEL_COMMAND };
  const asked: LinkLanding = { command: opened.command, intent: { fromLink: true } };
  if (opened.moduleId !== 'seed') return asked;

  const templates = templatesSchema.safeParse(link.query);
  if (templates.success && templates.data.length === 0) return asked;
  const intent = linkIntentSchema.safeParse({
    fromLink: true,
    seedTemplateId: templates.data?.length === 1 ? templates.data[0] : '',
  });
  return intent.success
    ? { command: opened.command, intent: intent.data }
    : { command: opened.command, unknown: 'template' };
}
