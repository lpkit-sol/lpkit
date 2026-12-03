import type { TokenProgramKind } from "@lpkit-sol/core";

/**
 * Whether a mint can be used in a new DLMM Pro pool.
 * - `supported`: accepted without review.
 * - `supported-with-token-badge`: has extensions that need a token badge, and the badge exists.
 * - `requires-token-badge`: has extensions that need a token badge, and none exists (or it was not checked).
 *   Dynamic configs with the "create pool without mint validation" permission skip this check.
 * - `unsupported`: always rejected (the Token-2022 native mint).
 */
export type TokenCompatibilityStatus =
  "supported" | "supported-with-token-badge" | "requires-token-badge" | "unsupported";

export interface TokenExtension {
  /** Numeric extension type from the Token-2022 program. */
  type: number;
  /** Extension name as in the Token-2022 source, or `unknown(<type>)`. */
  name: string;
  /** True when DLMM Pro accepts this extension without a token badge. */
  allowedWithoutBadge: boolean;
}

export interface TransferFeeInfo {
  /** Fee in effect before `newerEpoch`. */
  olderBps: number;
  olderMaximumFee: string;
  /** Fee in effect from `newerEpoch` onwards. */
  newerBps: number;
  newerMaximumFee: string;
  newerEpoch: string;
  /** Fee for the epoch passed in, or null when no epoch was given. */
  activeBps: number | null;
}

/** Readable description of how a mint fits DLMM Pro. */
export interface DlmmProTokenCompatibility {
  protocol: "meteora-dlmm-pro";
  mint: string;
  tokenProgram: TokenProgramKind;
  /** Whether the mint can be token X or token Y of a new pool. */
  status: TokenCompatibilityStatus;
  /** One line per reason behind the results, in English. */
  reasons: string[];
  /**
   * Whether the mint can be token Y of a pool that collects fees only in token Y
   * (`only-token-b`): SOL, USDC or a mint with a token badge. Null when the badge was not checked.
   */
  feeTokenForOnlyTokenB: boolean | null;
  /**
   * Whether a pool creator can use the mint as a liquidity mining reward. Rewards also reject
   * a freeze authority unless the mint is SOL, USDC or badged. Null when the badge was not checked.
   */
  creatorRewardMint: boolean | null;
  /** Mint extensions (empty for SPL Token mints). */
  extensions: TokenExtension[];
  tokenBadge: {
    /** Token badge PDA in Meteora's access registry program. */
    address: string;
    /** Whether the badge account exists, or null when it was not checked. */
    exists: boolean | null;
  };
  /** Present when the mint charges a transfer fee: pool amounts will differ from transfer amounts. */
  transferFee: TransferFeeInfo | null;
  /** Present when the mint has a transfer hook extension. Null fields mean no hook program or authority is set. */
  transferHook: { programId: string | null; authority: string | null } | null;
  decimals: number;
  mintAuthority: string | null;
  /** A freeze authority can freeze token accounts, including pool vaults. */
  freezeAuthority: string | null;
}
