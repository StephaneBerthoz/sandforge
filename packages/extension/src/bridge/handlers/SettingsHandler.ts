import type {
  AnonymizationModeSetting,
  BaseMessage,
  ForgeGraphView,
  RunAnonymizationMode,
} from '@sandforge/shared';
import { anonymizationModeSettingOf, forgeGraphViewSchema, runModeOf } from '@sandforge/shared';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { buildResponse } from './HandlerTypes.js';
import {
  validatePayload,
  settingsUpdatePayloadSchema,
  telemetryTogglePayloadSchema,
} from '../validatePayload.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';

/**
 * The `sandforge.forge.graphView` setting as the panels are told it: what the
 * editor holds when it is one of the three values the setting offers, `auto`
 * otherwise. VS Code hands back whatever a settings.json edited by hand says.
 */
function forgeGraphViewOf(deps: HandlerDeps): ForgeGraphView {
  const held = forgeGraphViewSchema.safeParse(
    deps.services?.getSandforgeSetting?.<unknown>('forge.graphView', 'auto'),
  );
  return held.success ? held.data : 'auto';
}

/** The `sandforge.anonymization.mode` setting, as the panels and the runs read it. */
function anonymizationModeOf(deps: HandlerDeps): AnonymizationModeSetting {
  return anonymizationModeSettingOf(
    deps.services?.getSandforgeSetting?.<unknown>('anonymization.mode', 'ask'),
  );
}

/** Message types handled by SettingsHandler. */
const SETTINGS_TYPES = new Set([
  'settings:get',
  'settings:update',
  'telemetry:status',
  'telemetry:toggle',
  'anonymization:mode:ask',
]);

/**
 * Domain handler for settings and telemetry webview-to-extension messages.
 *
 * Groups all configuration operations into a single cohesive handler. The
 * end of the welcome tour is no longer reported: what it recorded, nothing
 * read.
 */
export class SettingsHandler implements DomainHandler {
  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {}

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SETTINGS_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'settings:get':
        this.handleSettingsGet(msg);
        return true;
      case 'settings:update':
        this.handleSettingsUpdate(msg);
        return true;
      case 'telemetry:status':
        this.handleTelemetryStatus(msg);
        return true;
      case 'telemetry:toggle':
        await this.handleTelemetryToggle(msg);
        return true;
      case 'anonymization:mode:ask':
        await this.handleAnonymizationModeAsk(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * Tell every panel the settings again, with no request behind them: the
   * `sandforge.forge.graphView` setting changed in the editor, and a panel
   * reads it only as it opens otherwise. Each panel takes the message by its
   * type; a request waiting for its own answer lets it pass.
   */
  postSettings(): void {
    this.deps.broker.postToWebview({
      id: this.deps.nextId(),
      type: 'settings:response',
      timestamp: Date.now(),
      payload: this.settingsPayload(),
    } as BaseMessage);
  }

  /**
   * What every `settings:response` carries: the blob the panels save, and the
   * editor setting the blob does not hold that the Forge screens read.
   */
  private settingsPayload(): {
    settings: Record<string, unknown>;
    forgeGraphView: ForgeGraphView;
    anonymizationMode: AnonymizationModeSetting;
  } {
    return {
      settings: this.deps.configStore.getByCategory('settings'),
      forgeGraphView: forgeGraphViewOf(this.deps),
      anonymizationMode: anonymizationModeOf(this.deps),
    };
  }

  /**
   * The question a run started from a panel asks while
   * `sandforge.anonymization.mode` is `ask`: "Anonymize everything by
   * default?". The answer goes in the setting, at the user's level, and the
   * run goes in it; the panels are told the setting again. Closed
   * unanswered, the setting stays `ask` and the run goes `standard`. A
   * setting answered meanwhile — in another panel, or in Settings — is not
   * asked about again: the run goes as it says.
   */
  private async handleAnonymizationModeAsk(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const answer = (mode: RunAnonymizationMode, kept: boolean): void => {
      const response = buildResponse(this.deps, msg, 'anonymization:mode:ask:response', {
        mode,
        setting: anonymizationModeOf(this.deps),
        kept,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} mode=${mode} kept=${String(kept)}`);
    };
    const held = anonymizationModeOf(this.deps);
    const ask = this.deps.services?.askAnonymizationMode;
    if (held !== 'ask' || !ask) {
      answer(runModeOf(held), false);
      return;
    }
    let chosen: RunAnonymizationMode | undefined;
    try {
      chosen = await ask();
    } catch (err: unknown) {
      this.deps.log(`[WARN] anonymization:mode:ask: ${extractErrorMessage(err)}`);
    }
    if (chosen === undefined) {
      answer('standard', false);
      return;
    }
    let kept = false;
    if (this.deps.services?.setSandforgeSetting) {
      try {
        await this.deps.services.setSandforgeSetting('anonymization.mode', chosen);
        kept = true;
      } catch (err: unknown) {
        this.deps.log(
          `[WARN] anonymization:mode:ask: the answer was not kept: ${extractErrorMessage(err)}`,
        );
      }
    }
    // The run goes in the answer, kept or not: it is what the user said.
    answer(chosen, kept);
    if (kept) this.postSettings();
  }

  private handleSettingsGet(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const response = buildResponse(this.deps, msg, 'settings:response', this.settingsPayload());
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  private handleSettingsUpdate(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(settingsUpdatePayloadSchema, msg, 'settings:error', this.deps);
    if (!parsed) return;
    const payload = parsed;

    this.deps.configStore.set(payload.key, payload.value, 'settings');

    const response = buildResponse(this.deps, msg, 'settings:response', this.settingsPayload());
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  private handleTelemetryStatus(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const enabled = this.deps.services?.getSandforgeSetting?.('telemetry', false) ?? false;
    const eventCount = this.deps.services?.telemetry.getTelemetryEventCount() ?? 0;
    const response = buildResponse(this.deps, msg, 'telemetry:status:response', {
      enabled,
      eventCount,
    });
    this.deps.broker.postToWebview(response);
  }

  /**
   * Persist the telemetry opt-in to the `sandforge.telemetry` setting
   * (Global scope). Responds with the value actually persisted; when the
   * settings backend is unavailable (partial Services in tests), answers
   * honestly with success: false instead of pretending the toggle worked.
   */
  private async handleTelemetryToggle(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(telemetryTogglePayloadSchema, msg, 'settings:error', this.deps);
    if (!parsed) return;
    const { enabled } = parsed;

    if (!this.deps.services?.setSandforgeSetting) {
      const response = buildResponse(this.deps, msg, 'telemetry:toggle:response', {
        success: false,
        enabled: this.deps.services?.getSandforgeSetting?.('telemetry', false) ?? false,
        error: 'Settings backend not available — telemetry preference was not persisted.',
      });
      this.deps.broker.postToWebview(response);
      return;
    }

    try {
      await this.deps.services.setSandforgeSetting('telemetry', enabled);
      const persisted = this.deps.services.getSandforgeSetting?.('telemetry', enabled) ?? enabled;
      const response = buildResponse(this.deps, msg, 'telemetry:toggle:response', {
        success: true,
        enabled: persisted,
      });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      this.deps.log(`[ERR] telemetry:toggle: ${extractErrorMessage(err)}`);
      const response = buildResponse(this.deps, msg, 'telemetry:toggle:response', {
        success: false,
        enabled: this.deps.services.getSandforgeSetting?.('telemetry', false) ?? false,
        error: extractErrorMessage(err),
      });
      this.deps.broker.postToWebview(response);
    }
  }
}
