import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { buildResponse } from './HandlerTypes.js';
import { countSfInstalls, hasProxyVariable } from '../../core/connection/sfEnvironment.js';
import { OnboardingService } from '../../core/onboarding/OnboardingService.js';

/** Message types handled by ReportHandler. */
const REPORT_TYPES = new Set(['report:context', 'report:review:claim']);

/** The systems the bug form lists, by the platform Node names. */
const FORM_SYSTEMS: Readonly<Record<string, 'Windows' | 'macOS' | 'Linux'>> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

/**
 * The line `sf --version` prints of the CLI: its name and version first. The
 * panel checks the whole of it against the form's shape before it uses it.
 */
const SF_CLI_LINE = /^@salesforce\/cli\/\d[\w .-]{0,100}$/;

/** The global state slice the review's ask is recorded in. */
type GlobalStateSlice = ConstructorParameters<typeof OnboardingService>[0];

/** What the handler reads of the host, given in tests. */
export interface ReportHostFacts {
  /** The platform the extension host runs on, as Node names it. */
  platform: string;
  /** VS Code's version. */
  editorVersion: () => Promise<string | undefined>;
  /** The extension's version, recorded as the one that asked for the review. */
  extensionVersion: () => string | undefined;
  /**
   * The first line `sf --version` printed at the connection's last check of
   * the CLI, as the connection keeps it; undefined before any check.
   */
  keptCliLine: () => string | undefined;
  /** The connection's check of the CLI, which keeps the line it printed. */
  checkCli: () => Promise<unknown>;
  /** In how many folders of the window's PATH an `sf` is found; undefined when it could not look. */
  sfInstalls: () => Promise<number | undefined>;
  /** Whether a proxy variable is set where the extension runs. */
  proxySet: () => boolean;
  /** Where the review's ask is recorded on the machine; undefined when nowhere. */
  globalState: () => GlobalStateSlice | undefined;
}

/** The host as the extension runs in it, VS Code's API loaded on first use. */
function hostFactsOf(deps: HandlerDeps): ReportHostFacts {
  return {
    platform: process.platform,
    editorVersion: async () => {
      try {
        const vscode = await import('vscode');
        return vscode.version;
      } catch {
        return undefined;
      }
    },
    extensionVersion: () => {
      const version: unknown = deps.services?.context.extension.packageJSON?.version;
      return typeof version === 'string' ? version : undefined;
    },
    keptCliLine: () => deps.sfdxBridge.cliVersionLine(),
    checkCli: () => deps.sfdxBridge.isCliAvailable(),
    sfInstalls: () => countSfInstalls(),
    proxySet: () => hasProxyVariable(),
    globalState: () => deps.services?.context.globalState,
  };
}

/** Whether the request asks for more than the host says at once: the CLI's line, or a connection's facts. */
function asks(msg: InboundRequest, wanted: 'cli' | 'connection'): boolean {
  const payload = 'payload' in msg ? msg.payload : undefined;
  return typeof payload === 'object' && payload !== null && wanted in payload
    ? (payload as Record<string, unknown>)[wanted] === true
    : false;
}

/**
 * What a run's "Report this run" link and the one review line read of the
 * extension host.
 *
 * `report:context` says VS Code's version, the system the host runs on and
 * the CLI's version, which the bug form asks for and a person had to look
 * up. Nothing of an org, a path or a user: the panel checks each field
 * against the form's own list or shape again before it puts it in the
 * address, and nothing is published until the person submits the form.
 * Asked plainly, it answers at once, with the CLI's line only when the
 * connection has already read it; asked with `cli: true`, it waits for the
 * line. One answer waited for the CLI, which took 13 s to say its version on
 * a managed laptop: a click in the meantime opened the form without the
 * editor's version and the system, which it requires and the host knows.
 * Asked with `connection: true`, it adds how many `sf` the window's PATH
 * holds and whether a proxy variable is set, by a count and a yes or no.
 *
 * `report:review:claim` answers yes once on the machine — recorded in the
 * global state, which stays on it — and no ever after, from any window.
 */
export class ReportHandler implements DomainHandler {
  private readonly facts: ReportHostFacts;
  private cliCheck: Promise<void> | undefined;
  private onboarding: OnboardingService | undefined;

  /**
   * @param deps - Injected handler dependencies.
   * @param facts - What is read of the host; the running host's by default.
   */
  constructor(
    private readonly deps: HandlerDeps,
    facts?: Partial<ReportHostFacts>,
  ) {
    this.facts = { ...hostFactsOf(deps), ...facts };
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!REPORT_TYPES.has(msg.type)) return false;
    if (msg.type === 'report:context') await this.handleContext(msg);
    else await this.handleReviewClaim(msg);
    return true;
  }

  /** The CLI's line the connection kept, when it is one. */
  private knownCliLine(): string | undefined {
    try {
      const line = this.facts.keptCliLine()?.trim();
      return line !== undefined && SF_CLI_LINE.test(line) ? line : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The CLI's line. The connection's check, which reads it, runs at most
   * once for the window when the connection kept none: a report shown after
   * each failed run would start a process each time.
   */
  private async cliLine(): Promise<string | undefined> {
    const known = this.knownCliLine();
    if (known) return known;
    this.cliCheck ??= Promise.resolve()
      .then(() => this.facts.checkCli())
      .then(
        () => undefined,
        () => undefined,
      );
    await this.cliCheck;
    return this.knownCliLine();
  }

  /** What tells the causes of a failed connection apart; nothing of a search that could not run. */
  private async connectionFacts(): Promise<{ sfInstalls?: number; proxy?: boolean }> {
    const sfInstalls = await this.facts.sfInstalls().catch(() => undefined);
    return {
      ...(sfInstalls !== undefined ? { sfInstalls } : {}),
      proxy: this.facts.proxySet(),
    };
  }

  private async handleContext(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const [vscode, sfcli, connection] = await Promise.all([
      this.facts.editorVersion().catch(() => undefined),
      asks(msg, 'cli') ? this.cliLine() : this.knownCliLine(),
      asks(msg, 'connection') ? this.connectionFacts() : {},
    ]);
    const os = FORM_SYSTEMS[this.facts.platform];
    const response = buildResponse(this.deps, msg, 'report:context:response', {
      ...(vscode ? { vscode } : {}),
      ...(os ? { os } : {}),
      ...(sfcli ? { sfcli } : {}),
      ...connection,
    });
    this.deps.broker.replyToRequester(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  private async handleReviewClaim(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.onboarding) {
      const state = this.facts.globalState();
      this.onboarding = state ? new OnboardingService(state) : undefined;
    }
    const offer = this.onboarding
      ? await this.onboarding.claimReviewOffer(this.facts.extensionVersion() ?? 'unknown')
      : false;
    const response = buildResponse(this.deps, msg, 'report:review:claim:response', { offer });
    this.deps.broker.replyToRequester(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} offer=${String(offer)}`);
  }
}
