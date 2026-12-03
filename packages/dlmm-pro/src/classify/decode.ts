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

/** The parts of the SDK's Anchor account coder this package uses. */
export interface AccountCoder {
  decode(name: string, data: Buffer): unknown;
  memcmp(name: string): { offset: number; bytes: string };
}

let coder: AccountCoder | undefined;

/** The account coder of the SDK's Anchor program (no RPC calls). */
export function getCoder(): AccountCoder {
  coder ??= createDlmmProProgram({} as Connection).coder.accounts as unknown as AccountCoder;
  return coder;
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
    pool: getCoder().decode("pool", buffer) as Pool,
    extensions: decodePoolExtensionsFromData(buffer),
  };
}
