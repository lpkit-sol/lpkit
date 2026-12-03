import BN from "bn.js";
import {
  FEE_DENOMINATOR,
  HOST_FEE_BPS,
  MAX_FEE_NUMERATOR,
  MM_LAUNCH_POOL_PROTOCOL_FEE_BPS,
  MM_PROTOCOL_FEE_BPS,
  getBaseFeeNumerator,
  type DecodedPoolExtensions,
} from "@meteora-ag/dlmm-pro-sdk";
import type { PublicKey } from "@solana/web3.js";
import type { TokenProgramKind } from "@lpkit-sol/core";
import type { DlmmProPoolState } from "./decode.js";
import { classifyBaseFee, classifyDynamicFee, fee, feeScheduleOf } from "./fees.js";
import type {
  ActivationAccess,
  ActivationKind,
  ActivationSchedule,
  ActivationScheduleKind,
  CollectFeeModeKind,
  DlmmProPoolClassification,
  PoolReward,
  PoolTypeKind,
} from "./types.js";

const DEFAULT_PUBKEY = "11111111111111111111111111111111";
const LAUNCH_POOL = 2;
const SWAP_DISABLED_BIT = 1;
const ADD_LIQUIDITY_DISABLED_BIT = 2;
const PRICE_DIGITS = 15;

// Byte values below mirror the enums in Meteora's DLMM Pro account reference.
const POOL_TYPES: readonly PoolTypeKind[] = ["static", "dynamic", "launch"];
const COLLECT_FEE_MODES: readonly CollectFeeModeKind[] = ["output-token", "only-token-b"];
const ACTIVATION_TYPES: readonly ActivationKind[] = ["slot", "timestamp"];
const ACTIVATION_MODES: readonly ActivationScheduleKind[] = ["open", "bonding-curve", "time-based"];
const TOKEN_PROGRAMS: readonly TokenProgramKind[] = ["spl-token", "token-2022"];

const pick = <T>(values: readonly T[], index: number, fallback: T): T => values[index] ?? fallback;
const toBase58 = (key: PublicKey | string) => (typeof key === "string" ? key : key.toBase58());
const orNull = (key: PublicKey) => (key.toBase58() === DEFAULT_PUBKEY ? null : key.toBase58());

/** sqrtPrice² / 2^128 as a decimal string with about `PRICE_DIGITS` significant digits. */
export function priceFromSqrtPriceX64(sqrtPriceX64: BN): string {
  const numerator = BigInt(sqrtPriceX64.toString()) ** 2n;
  const denominator = 1n << 128n;
  if (numerator === 0n) return "0";
  const whole = numerator / denominator;
  if (whole >= 10n ** BigInt(PRICE_DIGITS)) return whole.toString();
  // Scale so the result keeps PRICE_DIGITS significant digits, then place the decimal point.
  let scale = 0;
  while (numerator * 10n ** BigInt(scale) < denominator * 10n ** BigInt(PRICE_DIGITS - 1)) scale++;
  const digits = ((numerator * 10n ** BigInt(scale)) / denominator).toString();
  if (scale === 0) return digits;
  const padded = digits.padStart(scale + 1, "0");
  const point = padded.length - scale;
  return `${padded.slice(0, point)}.${padded.slice(point)}`.replace(/\.?0+$/, "");
}

function readUint40(bytes: Buffer, offset: number): string {
  return (BigInt(bytes.readUInt32LE(offset)) + (BigInt(bytes[offset + 4]!) << 32n)).toString();
}

function classifySchedule(info: { activationMode: number; data: number[] }): ActivationSchedule {
  const data = Buffer.from(info.data);
  const mode = pick(ACTIVATION_MODES, info.activationMode, "unknown");
  switch (mode) {
    case "bonding-curve":
      return {
        mode,
        targetReached: data[0] === 1,
        targetIncreaseBps: data.readBigUInt64LE(7).toString(),
      };
    case "time-based":
      return {
        mode,
        swapPoint: readUint40(data, 0),
        addLiquidityPoint: readUint40(data, 5),
        removeLiquidityPoint: readUint40(data, 10),
      };
    default:
      return { mode };
  }
}

function classifyAccess(extensions: DecodedPoolExtensions): ActivationAccess | null {
  const activation = extensions.activation;
  if (!activation) return null;
  return {
    whitelistedSwap: orNull(activation.whitelistedSwap),
    whitelistedAddLiquidity: orNull(activation.whitelistedAddLiquidity),
    whitelistedRemoveLiquidity: orNull(activation.whitelistedRemoveLiquidity),
    schedules: activation.activations.map(classifySchedule),
  };
}

function classifyRewards(extensions: DecodedPoolExtensions): PoolReward[] {
  return (extensions.rewards ?? []).flatMap((reward, index) =>
    reward.mint.toBase58() === DEFAULT_PUBKEY
      ? []
      : [
          {
            index,
            mint: reward.mint.toBase58(),
            openTime: reward.openTime.toString(),
            endTime: reward.endTime.toString(),
            emissionPerSecondX64: reward.emissionPerSecond.toString(),
          },
        ],
  );
}

export interface ClassifyPoolOptions {
  /** Current slot or unix seconds (the pool's activation type); needed for `currentBaseFee`. */
  currentPoint?: number | bigint;
}

/**
 * Describe a DLMM Pro pool in readable terms.
 *
 * Pure function: pass the pool address and `{ pool, extensions }`, either from
 * `decodePoolAccount` or from the SDK's `client.state.fetchPoolWithExtensions`.
 */
export function classifyPool(
  address: PublicKey | string,
  { pool, extensions }: DlmmProPoolState,
  options: ClassifyPoolOptions = {},
): DlmmProPoolClassification {
  const baseFee = classifyBaseFee(pool.feeConfig.baseFee, pool.initSqrtPrice, pool.sqrtPrice);
  const isLaunch = pool.poolType === LAUNCH_POOL;
  const partner = orNull(pool.poolPartner.partner);
  const currentBaseFee =
    options.currentPoint === undefined
      ? null
      : fee(
          getBaseFeeNumerator(
            pool.feeConfig.baseFee,
            new BN(options.currentPoint.toString()),
            pool.activationPoint,
            pool.initSqrtPrice,
            pool.sqrtPrice,
          ),
        );

  return {
    protocol: "meteora-dlmm-pro",
    address: toBase58(address),
    tokenA: {
      mint: pool.tokenXMint.toBase58(),
      tokenProgram: pick(TOKEN_PROGRAMS, pool.tokenXFlag, "spl-token"),
    },
    tokenB: {
      mint: pool.tokenYMint.toBase58(),
      tokenProgram: pick(TOKEN_PROGRAMS, pool.tokenYFlag, "spl-token"),
    },
    poolType: pick(POOL_TYPES, pool.poolType, "unknown"),
    creator: pool.creator.toBase58(),
    partner: partner ? { address: partner, feeBps: pool.partnerFeeBps } : null,
    status: {
      swapsEnabled: (pool.poolStatus & SWAP_DISABLED_BIT) === 0,
      addLiquidityEnabled: (pool.poolStatus & ADD_LIQUIDITY_DISABLED_BIT) === 0,
    },
    feeCollection: { mode: pick(COLLECT_FEE_MODES, pool.collectFeeMode, "unknown") },
    feeSchedule: feeScheduleOf(baseFee),
    baseFee,
    currentBaseFee,
    dynamicFee: classifyDynamicFee(pool.feeConfig.dynamicFee),
    maxFeeBps: (Number(MAX_FEE_NUMERATOR) / Number(FEE_DENOMINATOR)) * 10_000,
    protocolFeePercent: (isLaunch ? MM_LAUNCH_POOL_PROTOCOL_FEE_BPS : MM_PROTOCOL_FEE_BPS) / 100,
    referralFeePercent: HOST_FEE_BPS / 100,
    tickSpacing: pool.tickSpacing,
    price: {
      currentTick: pool.tickCurrentId,
      sqrtPriceX64: pool.sqrtPrice.toString(),
      raw: priceFromSqrtPriceX64(pool.sqrtPrice),
    },
    activeLiquidity: pool.liquidity.toString(),
    activation: {
      type: pick(ACTIVATION_TYPES, pool.activationType, "unknown"),
      point: pool.activationPoint.toString(),
      access: classifyAccess(extensions),
    },
    liquidityMining: {
      enabled: extensions.rewards !== undefined,
      rewards: classifyRewards(extensions),
    },
  };
}
