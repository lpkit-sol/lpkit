import type { PoolSummary } from "@lpkit-sol/core";

/**
 * Token the swap fee is taken in.
 * - `output-token`: the fee comes from whatever token the swapper receives.
 * - `only-token-b`: the fee is always token Y (`tokenB`), so LPs only earn token Y.
 */
export type CollectFeeModeKind = "output-token" | "only-token-b" | "unknown";
export type ActivationKind = "slot" | "timestamp" | "unknown";
export type FeeCurve = "linear" | "exponential";

/**
 * - `static`: created from a public or private static config; fees are fixed by the config.
 * - `dynamic`: created from a dynamic config; the creator chose the fees and earns a partner fee.
 * - `launch`: a launch pool; the creator chose the fees, the protocol takes a larger share.
 */
export type PoolTypeKind = "static" | "dynamic" | "launch" | "unknown";

/** One-word summary of how the base fee behaves. Same vocabulary as `@lpkit-sol/damm-v2`. */
export type FeeSchedule =
  | "constant"
  | "decaying-linear"
  | "decaying-exponential"
  | "market-cap-linear"
  | "market-cap-exponential"
  | "unknown";

/** Fee values are given both as raw numerators (denominator 1e9) and as basis points. */
export interface FeeValue {
  numerator: string;
  bps: number;
}

export interface FixedBaseFee {
  kind: "fixed";
  constant: true;
  startingFee: FeeValue;
  endingFee: FeeValue;
}

/** Base fee that decays over time (slots or seconds, see the activation type). */
export interface TimeSchedulerBaseFee {
  kind: "time-scheduler";
  curve: FeeCurve;
  /** True when the fee never changes. */
  constant: boolean;
  startingFee: FeeValue;
  /** Fee once every period has elapsed. Also charged before activation. */
  endingFee: FeeValue;
  numberOfPeriods: number;
  /** Length of one period, in slots or seconds. */
  periodFrequency: string;
  /** Fee numerator removed per period (linear) or basis points kept off per period (exponential). */
  reductionFactor: string;
}

/** Base fee that decays as the price rises above the initial price. */
export interface MarketCapSchedulerBaseFee {
  kind: "market-cap-scheduler";
  curve: FeeCurve;
  constant: boolean;
  startingFee: FeeValue;
  endingFee: FeeValue;
  numberOfPeriods: number;
  /** Rise of the square-root price, in basis points of the initial one, that advances one period. */
  sqrtPriceStepBps: number;
  /** After this duration (slots or seconds) from activation the ending fee applies. 4294967295 never expires in practice. */
  schedulerExpirationDuration: number;
  reductionFactor: string;
}

export interface UnknownBaseFee {
  kind: "unknown";
  /** Raw base fee mode byte. */
  mode: number;
}

export type BaseFeeClassification =
  FixedBaseFee | TimeSchedulerBaseFee | MarketCapSchedulerBaseFee | UnknownBaseFee;

export interface DynamicFeeClassification {
  enabled: boolean;
  /** Seconds during which the volatility reference holds. */
  filterPeriod: number;
  /** Seconds after which volatility resets to zero. */
  decayPeriod: number;
  /** Share of volatility carried over between the filter and decay periods, in basis points. */
  reductionFactor: number;
  maxVolatilityAccumulator: number;
  variableFeeControl: number;
  /** Ticks a swap must move the price to count as significant. */
  minDeltaTickForSignificantSwap: number;
}

export type ActivationScheduleKind = "open" | "bonding-curve" | "time-based" | "unknown";

export interface ActivationSchedule {
  mode: ActivationScheduleKind;
  /** Bonding curve: whether the price target was reached. */
  targetReached?: boolean;
  /** Bonding curve: target rise, as stored by the program. */
  targetIncreaseBps?: string;
  /** Time based: slot or timestamp from which each action opens. */
  swapPoint?: string;
  addLiquidityPoint?: string;
  removeLiquidityPoint?: string;
}

export interface ActivationAccess {
  /** Address exempt from the schedule for swaps (for example an Alpha Vault), or null. */
  whitelistedSwap: string | null;
  whitelistedAddLiquidity: string | null;
  whitelistedRemoveLiquidity: string | null;
  schedules: ActivationSchedule[];
}

export interface PoolReward {
  index: number;
  mint: string;
  /** Unix seconds. */
  openTime: string;
  endTime: string;
  /** Emission per second, Q64.64 raw value. */
  emissionPerSecondX64: string;
}

/**
 * Readable description of a Meteora DLMM Pro pool.
 *
 * `tokenA` is DLMM Pro's token X and `tokenB` is token Y. Prices are token Y per token X.
 */
export interface DlmmProPoolClassification extends PoolSummary {
  protocol: "meteora-dlmm-pro";
  poolType: PoolTypeKind;
  creator: string;
  /** Partner that earns part of the protocol fee (dynamic-config pools), or null. */
  partner: { address: string; feeBps: number } | null;
  status: {
    swapsEnabled: boolean;
    addLiquidityEnabled: boolean;
  };
  feeCollection: { mode: CollectFeeModeKind };
  /** One-word summary of `baseFee`. */
  feeSchedule: FeeSchedule;
  baseFee: BaseFeeClassification;
  /** Base fee in effect at `currentPoint`, or null when no current point was given. */
  currentBaseFee: FeeValue | null;
  dynamicFee: DynamicFeeClassification;
  /** Upper bound for the total fee (base + dynamic). */
  maxFeeBps: number;
  /** Share of each LP trading fee that goes to the protocol (0-100). */
  protocolFeePercent: number;
  /** Share of the protocol fee paid to a referrer when the swap includes one (0-100). */
  referralFeePercent: number;
  /** Distance between usable ticks; each tick is a 0.01% price step. */
  tickSpacing: number;
  price: {
    currentTick: number;
    /** Q64.64 square-root price. */
    sqrtPriceX64: string;
    /** Token Y base units per token X base unit, about 15 significant digits. Adjust by decimals for display. */
    raw: string;
  };
  /** Liquidity active at the current tick. */
  activeLiquidity: string;
  activation: {
    type: ActivationKind;
    /** Slot or unix timestamp (seconds) at which trading opens. */
    point: string;
    /** Whitelists and schedules, when the pool has the ActivationAccess extension. */
    access: ActivationAccess | null;
  };
  liquidityMining: {
    enabled: boolean;
    rewards: PoolReward[];
  };
}
