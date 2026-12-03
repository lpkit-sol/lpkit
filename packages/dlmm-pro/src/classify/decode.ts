import {
  createDlmmProProgram,
  decodePoolExtensionsFromData,
  type DecodedPoolExtensions,
  type Pool,
} from "@meteora-ag/dlmm-pro-sdk";
import type { Connection } from "@solana/web3.js";

/** A pool header and its decoded extension tail, the same shape as the SDK's `fetchPoolWithExtensions`. */
export interface DlmmProPoolState {
  pool: Pool;
  extensions: DecodedPoolExtensions;
}

let program: ReturnType<typeof createDlmmProProgram> | undefined;

/** The SDK's Anchor program, used only for its account coder (no RPC calls). */
function getProgram() {
  program ??= createDlmmProProgram({} as Connection);
  return program;
}

/**
 * Decode raw pool account data.
 *
 * The header uses the SDK's IDL; the variable tail (rewards, activation) uses the SDK's
 * `decodePoolExtensionsFromData`, as Meteora's docs require for this account.
 */
export function decodePoolAccount(data: Uint8Array): DlmmProPoolState {
  const buffer = Buffer.from(data);
  return {
    pool: getProgram().coder.accounts.decode("pool", buffer) as Pool,
    extensions: decodePoolExtensionsFromData(buffer),
  };
}
