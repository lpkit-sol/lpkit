import {
  DLMM_PRO_PROGRAM_ID,
  HOST_FEE_BPS,
  MM_PROTOCOL_FEE_BPS,
  type StaticConfig,
} from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, type Commitment, type Connection } from "@solana/web3.js";
import { getCoder } from "../classify/decode.js";
import { classifyBaseFee, classifyDynamicFee, feeScheduleOf } from "../classify/fees.js";
import type { ActivationKind, CollectFeeModeKind } from "../classify/types.js";
import type { DlmmProFeePreset } from "./types.js";

const DEFAULT_PUBKEY = "11111111111111111111111111111111";
// Byte offset of `pool_creator_authority`: 8-byte discriminator + 8-byte index + 8 bytes padding.
const POOL_CREATOR_AUTHORITY_OFFSET = 24;
const LIQUIDITY_MINING_BIT = 1;
const COLLECT_FEE_MODES: readonly CollectFeeModeKind[] = ["output-token", "only-token-b"];
const ACTIVATION_TYPES: readonly ActivationKind[] = ["slot", "timestamp"];

const pick = <T>(values: readonly T[], index: number, fallback: T): T => values[index] ?? fallback;

/** Decode raw static config account data into the SDK's `StaticConfig` shape. */
export function decodeStaticConfigAccount(data: Uint8Array): StaticConfig {
  return getCoder().decode("staticConfig", Buffer.from(data)) as StaticConfig;
}

/**
 * Describe a DLMM Pro static config in readable terms.
 *
 * Pure function: pass the config address and its decoded state, from
 * `decodeStaticConfigAccount` or the SDK's `client.state.fetchStaticConfig`.
 */
export function classifyConfig(address: PublicKey | string, state: StaticConfig): DlmmProFeePreset {
  const baseFee = classifyBaseFee(state.feeConfig.baseFee);
  const creatorAuthority = state.poolCreatorAuthority.toBase58();

  return {
    protocol: "meteora-dlmm-pro",
    address: typeof address === "string" ? address : address.toBase58(),
    index: state.index.toString(),
    public: creatorAuthority === DEFAULT_PUBKEY,
    poolCreatorAuthority: creatorAuthority === DEFAULT_PUBKEY ? null : creatorAuthority,
    tickSpacing: state.tickSpacing,
    feeCollection: { mode: pick(COLLECT_FEE_MODES, state.collectFeeMode, "unknown") },
    feeSchedule: feeScheduleOf(baseFee),
    baseFee,
    dynamicFee: classifyDynamicFee(state.feeConfig.dynamicFee),
    liquidityMining: (state.extensions & LIQUIDITY_MINING_BIT) !== 0,
    // Static-config pools are never launch pools, so the normal protocol share applies.
    protocolFeePercent: MM_PROTOCOL_FEE_BPS / 100,
    referralFeePercent: HOST_FEE_BPS / 100,
    activationType: pick(ACTIVATION_TYPES, state.activationType, "unknown"),
  };
}

/**
 * List every public DLMM Pro fee preset (static config), sorted by index.
 *
 * Read-only: one `getProgramAccounts` call filtered to static configs whose pool
 * creator authority is the default key. Some RPC providers restrict
 * `getProgramAccounts`; pass a connection to one that allows it.
 */
export async function fetchPublicFeePresets(
  connection: Connection,
  commitment?: Commitment,
): Promise<DlmmProFeePreset[]> {
  const coder = getCoder();
  const accounts = await connection.getProgramAccounts(DLMM_PRO_PROGRAM_ID, {
    ...(commitment ? { commitment } : {}),
    filters: [
      { memcmp: coder.memcmp("staticConfig") },
      { memcmp: { offset: POOL_CREATOR_AUTHORITY_OFFSET, bytes: DEFAULT_PUBKEY } },
    ],
  });

  return accounts
    .map(({ pubkey, account }) => ({ pubkey, state: decodeStaticConfigAccount(account.data) }))
    .sort((a, b) => a.state.index.cmp(b.state.index))
    .map(({ pubkey, state }) => classifyConfig(pubkey, state));
}

/**
 * Fetch one static config account and classify it.
 *
 * Throws if the account does not exist or is not owned by the DLMM Pro program.
 */
export async function fetchFeePreset(
  connection: Connection,
  address: PublicKey | string,
  commitment?: Commitment,
): Promise<DlmmProFeePreset> {
  const key = typeof address === "string" ? new PublicKey(address) : address;
  const account = await connection.getAccountInfo(key, commitment);
  if (!account) {
    throw new Error(`Config account not found: ${key.toBase58()}`);
  }
  if (!account.owner.equals(DLMM_PRO_PROGRAM_ID)) {
    throw new Error(
      `Account ${key.toBase58()} is owned by ${account.owner.toBase58()}, not the DLMM Pro program`,
    );
  }
  return classifyConfig(key, decodeStaticConfigAccount(account.data));
}
