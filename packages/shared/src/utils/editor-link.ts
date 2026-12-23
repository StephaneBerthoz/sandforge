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

/** The page that sends a browser on to the editor, and the schemes it does so for. */
const REDIRECT_PAGE = 'https://vscode.dev/redirect';
const REDIRECTED_SCHEMES = ['vscode', 'vscode-insiders'];

/**
 * A link of the editor, `link`, as a page on the web can carry it: GitHub
 * removes a link that is not `https://`, and others may. A fork's link stays
 * as it is, since that page sends to VS Code and VS Code Insiders alone.
 */
export function clickableLink(link: string): string {
  return REDIRECTED_SCHEMES.includes(link.slice(0, link.indexOf(':')))
    ? `${REDIRECT_PAGE}?url=${encodeURIComponent(link)}`
    : link;
}
