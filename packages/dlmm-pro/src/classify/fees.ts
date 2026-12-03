import BN from "bn.js";
import { FEE_DENOMINATOR, getBaseFeeNumerator, type Pool } from "@meteora-ag/dlmm-pro-sdk";
import type {
  BaseFeeClassification,
  DynamicFeeClassification,
  FeeSchedule,
  FeeValue,
} from "./types.js";

// Dividing (rather than multiplying by 1e-5) keeps whole-bps fees exact.
const NUMERATOR_PER_BPS = Number(FEE_DENOMINATOR) / 10_000;

export function fee(numerator: BN): FeeValue {
  return { numerator: numerator.toString(), bps: numerator.toNumber() / NUMERATOR_PER_BPS };
}

type BaseFeeConfig = Pool["feeConfig"]["baseFee"];

/**
 * Fee once the schedule has settled. The program charges the settled fee before
 * activation, so the SDK's own `getBaseFeeNumerator` at a point before activation returns it.
 */
function settledFee(baseFee: BaseFeeConfig, initSqrtPrice: BN, sqrtPrice: BN): BN {
  return getBaseFeeNumerator(baseFee, new BN(0), new BN(1), initSqrtPrice, sqrtPrice);
}

// Square-root price 1.0 in Q64.64. The settled fee does not depend on price; configs have none.
const SQRT_PRICE_ONE = new BN(1).shln(64);

/**
 * Decode the 31-byte base fee data. Offsets follow Meteora's DLMM Pro account reference
 * (developer-guides/dlmm-pro/program/accounts, BaseFeeConfig).
 */
export function classifyBaseFee(
  baseFee: BaseFeeConfig,
  initSqrtPrice: BN = SQRT_PRICE_ONE,
  sqrtPrice: BN = SQRT_PRICE_ONE,
): BaseFeeClassification {
  const mode = baseFee.baseFeeMode;
  const data = Buffer.from(baseFee.data);
  const cliff = new BN(data.readBigUInt64LE(0).toString());

  switch (mode) {
    case 0:
      return { kind: "fixed", constant: true, startingFee: fee(cliff), endingFee: fee(cliff) };
    case 1:
    case 2: {
      const ending = settledFee(baseFee, initSqrtPrice, sqrtPrice);
      return {
        kind: "time-scheduler",
        curve: mode === 1 ? "linear" : "exponential",
        constant: ending.eq(cliff),
        startingFee: fee(cliff),
        endingFee: fee(ending),
        numberOfPeriods: data.readUInt16LE(24),
        periodFrequency: data.readBigUInt64LE(8).toString(),
        reductionFactor: data.readBigUInt64LE(16).toString(),
      };
    }
    case 3:
    case 4: {
      const ending = settledFee(baseFee, initSqrtPrice, sqrtPrice);
      return {
        kind: "market-cap-scheduler",
        curve: mode === 3 ? "linear" : "exponential",
        constant: ending.eq(cliff),
        startingFee: fee(cliff),
        endingFee: fee(ending),
        numberOfPeriods: data.readUInt16LE(24),
        sqrtPriceStepBps: data.readUInt32LE(16),
        schedulerExpirationDuration: data.readUInt32LE(20),
        reductionFactor: data.readBigUInt64LE(8).toString(),
      };
    }
    default:
      return { kind: "unknown", mode };
  }
}

/** Summarise a decoded base fee in one word. */
export function feeScheduleOf(baseFee: BaseFeeClassification): FeeSchedule {
  switch (baseFee.kind) {
    case "fixed":
      return "constant";
    case "time-scheduler":
      return baseFee.constant ? "constant" : `decaying-${baseFee.curve}`;
    case "market-cap-scheduler":
      return baseFee.constant ? "constant" : `market-cap-${baseFee.curve}`;
    default:
      return "unknown";
  }
}

export function classifyDynamicFee(
  dynamic: Pool["feeConfig"]["dynamicFee"],
): DynamicFeeClassification {
  return {
    enabled: dynamic.initialized !== 0,
    filterPeriod: dynamic.filterPeriod,
    decayPeriod: dynamic.decayPeriod,
    reductionFactor: dynamic.reductionFactor,
    maxVolatilityAccumulator: dynamic.maxVolatilityAccumulator,
    variableFeeControl: dynamic.variableFeeControl,
    minDeltaTickForSignificantSwap: dynamic.minDeltaTickForSignificantSwap,
  };
}
