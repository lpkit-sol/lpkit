import { DLMM_PRO_PROGRAM_ID } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, type Commitment, type Connection } from "@solana/web3.js";
import { classifyPool } from "./classify.js";
import { decodePoolAccount } from "./decode.js";
import type { DlmmProPoolClassification } from "./types.js";

/**
 * Fetch a pool account and classify it, including the base fee in effect now.
 * Read-only: one `getAccountInfo` call plus the current slot or block time.
 *
 * Throws if the account does not exist or is not owned by the DLMM Pro program.
 */
export async function fetchPoolClassification(
  connection: Connection,
  address: PublicKey | string,
  commitment?: Commitment,
): Promise<DlmmProPoolClassification> {
  const key = typeof address === "string" ? new PublicKey(address) : address;
  const account = await connection.getAccountInfo(key, commitment);
  if (!account) {
    throw new Error(`Pool account not found: ${key.toBase58()}`);
  }
  if (!account.owner.equals(DLMM_PRO_PROGRAM_ID)) {
    throw new Error(
      `Account ${key.toBase58()} is owned by ${account.owner.toBase58()}, not the DLMM Pro program`,
    );
  }
  const state = decodePoolAccount(account.data);
  const slot = await connection.getSlot(commitment);
  const SLOT_ACTIVATION = 0;
  const currentPoint =
    state.pool.activationType === SLOT_ACTIVATION
      ? slot
      : ((await connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000));
  return classifyPool(key, state, { currentPoint });
}
