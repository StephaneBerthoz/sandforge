/**
 * The links that open SandForge in the editor,
 * `<scheme>://<extension id>/<page>`: written here once for the extension,
 * which reads them, and for the pages, which copy them.
 */

/** The parameter by which a Seed link names a built-in template. */
export const LINK_TEMPLATE_PARAM = 'template';

/**
 * What every link starts with.
 *
 * @param uriScheme - The editor's own scheme, `vscode.env.uriScheme`.
 * @param extensionId - The extension's id, publisher and name.
 */
export function editorLinkBase(uriScheme: string, extensionId: string): string {
  return `${uriScheme}://${extensionId}`;
}

/** The link that opens Seed on the confirmation of a built-in template. */
export function seedTemplateLink(base: string, templateId: string): string {
  return `${base}/seed?${LINK_TEMPLATE_PARAM}=${encodeURIComponent(templateId)}`;
}
