import type { BaseMessage } from './base.messages.js';

/**
 * Bridge control messages — emitted by the MessageBroker itself (or by the
 * webview's ProtocolMismatchBanner for the reload round-trip), not by any
 * domain handler. See `packages/extension/src/bridge/MessageBroker.ts`.
 */

/**
 * Posted back when an inbound envelope fails Zod validation (message dropped).
 *
 * `correlationId` carries the id of the message that failed, when the envelope
 * was intact enough to read it. Without it this was a bare broadcast, and the
 * only way a waiting hook could claim it was to guess from timing — which
 * meant every request younger than the guess window claimed an unrelated
 * rejection as its own. The request that was actually dropped waited out its
 * full 30 s timeout instead, and showed the user the raw timeout string.
 *
 * It stays optional: a payload malformed enough that no id can be read still
 * produces a bridge:error, and that one is genuinely un-attributable.
 */
export interface BridgeErrorMessage extends BaseMessage {
  type: 'bridge:error';
  payload: { reason: string; details: string };
}

/** Posted when the webview's protocol version differs from the extension's. */
export interface BridgeProtocolMismatchMessage extends BaseMessage {
  type: 'bridge:protocol-mismatch';
  payload: { serverVersion: number; clientVersion: number };
}

/** Posted after too many consecutive protocol mismatches — asks the user to reload. */
export interface BridgeReloadBannerMessage extends BaseMessage {
  type: 'bridge:reload-banner';
  payload: { reason: string };
}

/**
 * Posted to one panel when VS Code shows or hides it. Every panel keeps its
 * page running while hidden (`retainContextWhenHidden`), timers included: the
 * Monitor's auto-refresh went on reading the org every 30 s from a tab nobody
 * was looking at.
 */
export interface PanelVisibilityMessage extends BaseMessage {
  type: 'panel:visibility';
  payload: { visible: boolean };
}

/**
 * Sent by a panel's page when what it shows changes: the module it routes to
 * (the shortcuts, the command palette and a page's own links route inside the
 * panel, away from the module it was opened on), and whether an overlay such
 * as the welcome tour is open. A panel rebuilt when hidden (Help, Reports) is
 * released only while its page shows its own module and no overlay: any other
 * page could be holding a run's progress or an edit.
 */
export interface PanelRouteMessage extends BaseMessage {
  type: 'panel:route';
  payload: { moduleId: string; route: string; overlay: boolean };
}

/**
 * Sent by a panel's page when part of it could not be loaded: the extension
 * sets the panel's shell again, a new document that fetches every file
 * afresh. React keeps a part whose file failed to load failed for as long as
 * the document lives, so nothing short of a new one brings it back.
 */
export interface PanelReloadRequest extends BaseMessage {
  type: 'panel:reload';
  payload: { moduleId: string };
}

/** What a page opened from the launcher's first card starts: an import from the CLI, or a browser sign-in. */
export type OrgPageAction = 'import-cli' | 'login-web';

/**
 * Posted to one panel by the command that opened it, when whoever ran the
 * command named what the page should start. The launcher's first card, shown
 * while no org is registered, opens Organizations on an import from the
 * Salesforce CLI or on the browser sign-in: it opened nothing, and the way to
 * connect was the last entry of the org list's dropdown. Its "Reconnect" hero
 * opens Organizations on the Reconnect of the org it names.
 *
 * With its `route` alone, it starts nothing: the module's command brings its
 * panel back from Settings or Organizations, where the page had sent its user
 * for the AI key or an org.
 */
export interface NavigationIntentMessage extends BaseMessage {
  type: 'navigation:intent';
  payload: {
    route: string;
    orgAction?: OrgPageAction;
    /** The org whose Reconnect Organizations runs as it opens. */
    reconnectOrgId?: string;
    /**
     * Seed asked to fill the org `targetOrgId` names, as the launcher's hero
     * asks it: on the org's own objects that hold no record, else from its
     * gallery.
     */
    seedMode?: 'fill';
    targetOrgId?: string;
    /** With the fill, its Fill again: Seed opens on its gallery, not on CRM Starter. */
    fillAgain?: true;
    /** The part of Seed the launcher's row under Fill an org opens it on. */
    seedSection?: 'scenario';
    /**
     * The page is asked for by a link of a guide or a post, which anyone can
     * write: a panel that shows another page stays on it, and says so.
     */
    fromLink?: true;
    /**
     * With `fromLink`, the built-in template whose confirmation Seed opens on.
     * No org comes with it: the page proposes the one it would have proposed on
     * a click of the template's Use this.
     */
    seedTemplateId?: string;
  };
}

/**
 * Sent by the ProtocolMismatchBanner's Reload button; the extension answers by
 * executing `workbench.action.reloadWindow`. No payload.
 */
export interface WorkbenchReloadRequest extends BaseMessage {
  type: 'workbench:reload';
}

/**
 * Sent by a page that needs a SandForge setting changed: the extension opens
 * VS Code's Settings editor on it: a Forge notice names
 * `sandforge.forge.maxRoots`, which no page can change itself.
 */
export interface WorkbenchOpenSettingRequest extends BaseMessage {
  type: 'workbench:open-setting';
  /** A `sandforge.*` setting id; the extension refuses anything else. */
  payload: { setting: string };
}

/**
 * Sent by Settings' Diagnostics: the extension shows its log, the SandForge
 * output channel, where the errors Diagnostics records are written. No
 * payload.
 */
export interface WorkbenchOpenLogRequest extends BaseMessage {
  type: 'workbench:open-log';
}

/**
 * Crash report posted by the webview's ErrorBoundary when a render throws.
 * The extension logs it to the output channel — before the broker envelope
 * existed this fire-and-forget message was silently dropped.
 */
export interface ErrorBoundaryReport extends BaseMessage {
  type: 'error:boundary';
  payload: {
    message: string;
    stack?: string;
    componentStack?: string;
  };
}
