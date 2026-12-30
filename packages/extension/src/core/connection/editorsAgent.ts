/**
 * What the proxy agent of VS Code leaves out when it gets no way through.
 *
 * VS Code sends each call of an extension by an agent of its own
 * (`@vscode/proxy-agent`), whichever one jsforce gave it, through the proxy of
 * its settings. A proxy that takes no connection, or hangs up before it says
 * yes or no, whose name is not found or whose certificate is not trusted: each
 * fails the call with one sentence, "Failed to establish a socket connection
 * to proxies: PROXY …", and no code. jsforce sends a read again by the code,
 * and the rest is sent again (`sentAgain.ts`) by what the failure says: a
 * network cut for a few seconds failed the calls of the panel at once, where a
 * command line waited for it.
 *
 * The agent says what failed first, on the call itself, by an event of its own
 * (`proxy`). It is put back in the place of the sentence, and read, and said,
 * as what the agent of jsforce says of the same proxy. A proxy that answers, to
 * refuse the call or to say that it does not reach the org, is no failure to
 * this agent: it plays the answer to the call, as jsforce's does
 * (`whoAnswered.ts`).
 */

import { NO_WAY_THROUGH_WORDS, PROXY_HUNG_UP_WORDS } from '../common/orgNotReached.js';

/** What is read of a call as Node makes it, and of the agent it is given. */
export interface CallThroughAnAgent {
  once(event: 'proxy', listener: (became: { error?: unknown }) => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
}

/** The code of a connection never made, for a failure that carries none. */
const NEVER_MADE = 'ECONNREFUSED';

/**
 * Have the error of `request`, when VS Code's agent found no way through its
 * proxy, say what failed, and carry its code. One whose agent said nothing of
 * it keeps its words, with the code of a connection never made. To be called
 * as Node makes the call: whoever hears its error after that finds it so.
 */
export function sayingWhatItsAgentMet(request: CallThroughAnAgent): void {
  let met: unknown;
  request.once('proxy', ({ error }) => (met = error));
  request.once('error', (err: Error & { code?: unknown }) => {
    if (err.code !== undefined || !err.message.startsWith(NO_WAY_THROUGH_WORDS)) return;
    if (!(met instanceof Error)) {
      err.code = NEVER_MADE;
      return;
    }
    const { message, code } = met as { message: string; code?: unknown };
    err.message = message;
    if (typeof code === 'string') err.code = code;
    // The proxy closed the connection without an answer: the call never went.
    else if (message === PROXY_HUNG_UP_WORDS) err.code = NEVER_MADE;
  });
}
