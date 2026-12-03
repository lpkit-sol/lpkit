import BN from "bn.js";
import {
  PositionDelegatePermission,
  getAmountsFromLiquidity,
  getSqrtPriceFromTickId,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type DecodedTick,
  type DecodedTickWithReward,
} from "@meteora-ag/dlmm-pro-sdk";
import type { PublicKey } from "@solana/web3.js";
import { priceFromSqrtPriceX64 } from "../classify/classify.js";
import type { DlmmProPoolState } from "../classify/decode.js";
import type { DlmmProPositionState } from "./decode.js";
import type {
  DlmmProPositionClassification,
  PositionLiquidity,
  PositionRange,
  PositionReward,
  PositionVestingSchedule,
  TokenPair,
} from "./types.js";

const DEFAULT_PUBKEY = "11111111111111111111111111111111";
export const SLOT_ACTIVATION = 0;
const MAX_BPS = 10_000n;
const Q128 = 1n << 128n;
const U64_MAX = (1n << 64n) - 1n;

type Tick = DecodedTick | DecodedTickWithReward;
type Slot = DecodedPosition | DecodedPositionWithReward;

const big = (value: BN | number | bigint) => BigInt(value.toString());
const toBase58 = (key: PublicKey | string) => (typeof key === "string" ? key : key.toBase58());
/** Subtraction that wraps at 2^128, like the program's growth counters. */
const wrapSub = (a: bigint, b: bigint) => (((a - b) % Q128) + Q128) % Q128;

/**
 * Growth inside `[lower, upper)` from a global counter and the ticks' "outside" values.
 * Same rules as the SDK's `getFeeGrowthInside`: a missing or empty lower tick counts all
 * growth as below it, a missing or empty upper tick counts none as above it.
 */
function growthInside(
  global: bigint,
  current: number,
  lowerId: number,
  lower: { gross: bigint; outside: bigint } | undefined,
  upperId: number,
  upper: { gross: bigint; outside: bigint } | undefined,
): bigint {
  const below =
    !lower || lower.gross === 0n
      ? global
      : current < lowerId
        ? wrapSub(global, lower.outside)
        : lower.outside;
  const above =
    !upper || upper.gross === 0n
      ? 0n
      : current < upperId
        ? upper.outside
        : wrapSub(global, upper.outside);
  return wrapSub(wrapSub(global, below), above);
}

function slotLiquidity(slot: Slot): bigint {
  return (
    big(slot.unlockedLiquidity) + big(slot.permanentLockedLiquidity) + big(slot.vestingLiquidity)
  );
}

function isEmpty(slot: Slot): boolean {
  const rewards = "rewards" in slot ? slot.rewards : [];
  return (
    slotLiquidity(slot) === 0n &&
    slot.feePendingX.isZero() &&
    slot.feePendingY.isZero() &&
    rewards.every((r) => r.pendingAmount.isZero())
  );
}

function delegatePermissions(mask: number): string[] {
  return Object.entries(PositionDelegatePermission)
    .filter(([, bit]) => typeof bit === "number" && (mask & (1 << bit)) !== 0)
    .map(([name]) => name);
}

interface VestingInput {
  cliffPoint: BN;
  periodFrequency: BN;
  cliffUnlockBps: number;
  bpsPerPeriod: number;
  numberOfPeriod: number;
}

/** Released share in bps at `point`, from the "Vesting" formula in Meteora's DLMM Pro docs. */
function releasedShareBps(v: VestingInput, point: bigint): bigint {
  const cliff = big(v.cliffPoint);
  if (point < cliff) return 0n;
  const frequency = big(v.periodFrequency);
  const periods = frequency === 0n ? 0n : (point - cliff) / frequency;
  const capped = periods < BigInt(v.numberOfPeriod) ? periods : BigInt(v.numberOfPeriod);
  const share = BigInt(v.cliffUnlockBps) + capped * BigInt(v.bpsPerPeriod);
  return share < MAX_BPS ? share : MAX_BPS;
}

function sumPairs(pairs: TokenPair[]): TokenPair {
  return {
    tokenA: pairs.reduce((s, p) => s + BigInt(p.tokenA), 0n).toString(),
    tokenB: pairs.reduce((s, p) => s + BigInt(p.tokenB), 0n).toString(),
  };
}

function sumLiquidity(items: PositionLiquidity[]): PositionLiquidity {
  const sum = (key: keyof PositionLiquidity) =>
    items.reduce((s, l) => s + BigInt(l[key]), 0n).toString();
  return {
    total: sum("total"),
    unlocked: sum("unlocked"),
    vesting: sum("vesting"),
    releasedVesting: sum("releasedVesting"),
    permanentlyLocked: sum("permanentlyLocked"),
  };
}

export interface ClassifyPositionOptions {
  /** Unix seconds; needed for pending rewards. */
  currentTime?: number | bigint;
  /** Slot or unix seconds (the pool's activation type); needed for vesting progress. */
  currentPoint?: number | bigint;
  owner?: PublicKey | string;
  decimals?: { tokenA?: number; tokenB?: number };
}

/**
 * Describe a DLMM Pro position in readable terms.
 *
 * Pure function: pass the position, its pool, and the ticks at the edges of its ranges
 * (from the pool's tick arrays). A range whose edge ticks are missing is treated like the
 * SDK treats an empty tick, so pass every tick array the ranges touch.
 */
export function classifyPosition(
  address: PublicKey | string,
  { positionArray, positions }: DlmmProPositionState,
  { pool, extensions }: DlmmProPoolState,
  ticks: readonly Tick[],
  options: ClassifyPositionOptions = {},
): DlmmProPositionClassification {
  const byId = new Map(ticks.map((t) => [t.tickId, t]));
  const current = pool.tickCurrentId;
  const now = options.currentTime === undefined ? null : BigInt(options.currentTime);
  const point = options.currentPoint === undefined ? null : BigInt(options.currentPoint);
  const activeLiquidity = big(pool.liquidity);

  // Pool reward growth brought forward to `now`: elapsed time since the last update, capped
  // at the end time, times emission (Q64.64) over the active liquidity.
  const rewardSlots = (extensions.rewards ?? []).flatMap((r, index) => {
    if (r.mint.toBase58() === DEFAULT_PUBKEY) return [];
    let global = big(r.rewardGrowthGlobal);
    if (now !== null && activeLiquidity > 0n) {
      const start =
        big(r.lastUpdateTime) > big(r.openTime) ? big(r.lastUpdateTime) : big(r.openTime);
      const end = now < big(r.endTime) ? now : big(r.endTime);
      if (end > start)
        global = (global + ((end - start) * big(r.emissionPerSecond)) / activeLiquidity) % Q128;
    }
    return [{ index, mint: r.mint.toBase58(), global }];
  });

  const vesting = positionArray.vesting.initialize !== 0 ? positionArray.vesting : null;
  const releasedBps = vesting && point !== null ? releasedShareBps(vesting, point) : null;

  const ranges: PositionRange[] = [];
  positions.forEach((slot, index) => {
    if (isEmpty(slot)) return;
    const lowerId = slot.tickLowerId;
    const upperId = slot.tickUpperId;
    const lower = byId.get(lowerId);
    const upper = byId.get(upperId);
    const liquidity = slotLiquidity(slot);

    const feeEdge = (t: Tick | undefined, side: "X" | "Y") =>
      t && {
        gross: big(t.liquidityGross),
        outside: big(side === "X" ? t.feeGrowthOutsideX : t.feeGrowthOutsideY),
      };
    const pending = (global: BN, side: "X" | "Y", checkpoint: BN, credited: BN) => {
      const inside = growthInside(
        big(global),
        current,
        lowerId,
        feeEdge(lower, side),
        upperId,
        feeEdge(upper, side),
      );
      return (big(credited) + ((liquidity * wrapSub(inside, big(checkpoint))) >> 64n)).toString();
    };

    const amounts = getAmountsFromLiquidity({
      tickCurrentId: current,
      tickLowerId: lowerId,
      tickUpperId: upperId,
      currentSqrtPrice: pool.sqrtPrice,
      liquidity: new BN(liquidity.toString()).neg(),
    });

    const slotRewards = "rewards" in slot ? (slot as DecodedPositionWithReward).rewards : [];
    const rewards: PositionReward[] = rewardSlots.map((r) => {
      const info = slotRewards[r.index];
      const credited = info ? big(info.pendingAmount) : 0n;
      let pendingReward: string | null = null;
      if (now !== null && info) {
        const edge = (t: Tick | undefined) =>
          t && "rewardGrowthsOutside" in t
            ? { gross: big(t.liquidityGross), outside: big(t.rewardGrowthsOutside[r.index] ?? 0) }
            : undefined;
        const inside = growthInside(r.global, current, lowerId, edge(lower), upperId, edge(upper));
        const total =
          credited + ((liquidity * wrapSub(inside, big(info.growthInsideCheckpoint))) >> 64n);
        // The program holds a reward credit at the 64-bit limit instead of failing.
        pendingReward = (total < U64_MAX ? total : U64_MAX).toString();
      }
      return {
        index: r.index,
        mint: r.mint,
        credited: credited.toString(),
        pending: pendingReward,
      };
    });

    const vestingTotal = big(slot.vestingLiquidity) + big(slot.releasedVestingLiquidity);
    const availableToRelease =
      releasedBps === null || vestingTotal === 0n
        ? null
        : ((releasedBps * vestingTotal) / MAX_BPS - big(slot.releasedVestingLiquidity)).toString();

    ranges.push({
      index,
      tickLower: lowerId,
      tickUpper: upperId,
      priceLowerRaw: priceFromSqrtPriceX64(getSqrtPriceFromTickId(lowerId)),
      priceUpperRaw: priceFromSqrtPriceX64(getSqrtPriceFromTickId(upperId)),
      inRange: current >= lowerId && current < upperId,
      liquidity: {
        total: liquidity.toString(),
        unlocked: slot.unlockedLiquidity.toString(),
        vesting: slot.vestingLiquidity.toString(),
        releasedVesting: slot.releasedVestingLiquidity.toString(),
        permanentlyLocked: slot.permanentLockedLiquidity.toString(),
      },
      amounts: {
        tokenA: amounts.amountX.abs().toString(),
        tokenB: amounts.amountY.abs().toString(),
      },
      unclaimedFees: {
        tokenA: pending(pool.feeGrowthGlobalX, "X", slot.feeGrowthCheckpointX, slot.feePendingX),
        tokenB: pending(pool.feeGrowthGlobalY, "Y", slot.feeGrowthCheckpointY, slot.feePendingY),
      },
      rewards,
      availableToRelease,
    });
  });

  const totalRewards: PositionReward[] = rewardSlots.map((r) => {
    const items = ranges.map((range) => range.rewards.find((x) => x.index === r.index)!);
    const pendings = items.map((x) => x.pending);
    return {
      index: r.index,
      mint: r.mint,
      credited: items.reduce((s, x) => s + BigInt(x.credited), 0n).toString(),
      pending: pendings.some((p) => p === null)
        ? null
        : pendings.reduce((s, p) => s + BigInt(p!), 0n).toString(),
    };
  });

  let vestingSchedule: PositionVestingSchedule | null = null;
  if (vesting) {
    const releases = ranges.map((r) => r.availableToRelease).filter((v): v is string => v !== null);
    vestingSchedule = {
      cliffPoint: vesting.cliffPoint.toString(),
      periodFrequency: vesting.periodFrequency.toString(),
      cliffUnlockBps: vesting.cliffUnlockBps,
      bpsPerPeriod: vesting.bpsPerPeriod,
      numberOfPeriods: vesting.numberOfPeriod,
      availableToRelease:
        releasedBps === null ? null : releases.reduce((s, v) => s + BigInt(v), 0n).toString(),
      complete: releasedBps === null ? null : releasedBps === MAX_BPS,
    };
  }

  return {
    protocol: "meteora-dlmm-pro",
    address: toBase58(address),
    pool: positionArray.pool.toBase58(),
    nftMint: positionArray.nftMint.toBase58(),
    owner: options.owner ? toBase58(options.owner) : null,
    tokenA: { mint: pool.tokenXMint.toBase58(), decimals: options.decimals?.tokenA ?? null },
    tokenB: { mint: pool.tokenYMint.toBase58(), decimals: options.decimals?.tokenB ?? null },
    ranges,
    slotCount: positions.length,
    rangesInPrice: ranges.filter((r) => r.inRange).length,
    totals: {
      liquidity: sumLiquidity(ranges.map((r) => r.liquidity)),
      amounts: sumPairs(ranges.map((r) => r.amounts)),
      unclaimedFees: sumPairs(ranges.map((r) => r.unclaimedFees)),
      rewards: totalRewards,
    },
    vesting: vestingSchedule,
    delegatePermissions: delegatePermissions(positionArray.delegatePermission),
  };
}
