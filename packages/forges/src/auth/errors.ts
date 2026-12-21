import type { ForgeKind } from '@kanbai/core';

/**
 * Why a token could not be obtained:
 * - `cli-missing`: `gh` / `glab` is not installed or not on the `PATH`;
 * - `not-logged-in`: the CLI has no token for the host;
 * - `timeout`: the CLI did not answer in time;
 * - `cli-failed`: the CLI failed for another reason;
 * - `no-token-variable`: in Docker (`KANBAI_DOCKER=1`), no `KANBAI_TOKEN_<HOST>` for the host.
 */
export type TokenErrorCode =
  'cli-missing' | 'not-logged-in' | 'timeout' | 'cli-failed' | 'no-token-variable';

/**
 * Authentication error with an actionable message. The message never contains a token, and the
 * error carries no `cause`: the underlying `execFile` error holds the CLI output, which may.
 */
export class TokenError extends Error {
  override readonly name = 'TokenError';
  /** Forge and host the token was asked for. */
  readonly forge: ForgeKind;
  readonly host: string;

  constructor(
    readonly code: TokenErrorCode,
    message: string,
    target: { readonly forge: ForgeKind; readonly host: string },
  ) {
    super(message);
    this.forge = target.forge;
    this.host = target.host;
  }
}
