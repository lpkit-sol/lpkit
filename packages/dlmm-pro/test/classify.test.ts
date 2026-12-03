import { readFileSync } from "node:fs";
import { DLMM_PRO_PROGRAM_ID, deriveLaunchPool, tickPrice } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, type Connection } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  classifyPool,
  decodePoolAccount,
  fetchPoolClassification,
  priceFromSqrtPriceX64,
  type DlmmProPoolClassification,
} from "../src/index.js";

interface Fixture {
  name: string;
  address: string;
  data: string;
}

// Real mainnet pool accounts. See test/fixtures/README.md.
const { pools } = JSON.parse(
  readFileSync(new URL("./fixtures/pools.json", import.meta.url), "utf8"),
) as { pools: Fixture[] };

function fixture(name: string): Fixture {
  const found = pools.find((p) => p.name === name);
  if (!found) throw new Error(`Missing fixture: ${name}`);
  return found;
}

const state = (name: string) => decodePoolAccount(Buffer.from(fixture(name).data, "base64"));

function classify(name: string, currentPoint?: number): DlmmProPoolClassification {
  return classifyPool(fixture(name).address, state(name), {
    ...(currentPoint === undefined ? {} : { currentPoint }),
  });
}

describe("classifyPool: fee schedules", () => {
  it("reads a fixed fee", () => {
    const pool = classify("fixed-dynamic-fee-output-token");
    expect(pool.feeSchedule).toBe("constant");
    expect(pool.baseFee).toEqual({
      kind: "fixed",
      constant: true,
      startingFee: { numerator: "30000000", bps: 300 },
      endingFee: { numerator: "30000000", bps: 300 },
    });
    expect(pool.dynamicFee).toMatchObject({ enabled: true, filterPeriod: 10, decayPeriod: 120 });
    expect(classify("fixed-no-dynamic-fee").dynamicFee.enabled).toBe(false);
  });

  // Ending fees below are recomputed from Meteora's documented formulas:
  // linear = cliff - reduction x periods, exponential = cliff x (1 - reduction / 10000)^periods.
  it("reads a linear time scheduler", () => {
    const pool = classify("time-linear");
    expect(pool.feeSchedule).toBe("decaying-linear");
    expect(pool.baseFee).toMatchObject({
      kind: "time-scheduler",
      startingFee: { numerator: "990000000", bps: 9900 },
      endingFee: { numerator: String(990_000_000 - 5_458_333 * 180) },
      numberOfPeriods: 180,
      periodFrequency: "1",
      reductionFactor: "5458333",
    });
  });

  it("reads an exponential time scheduler", () => {
    const { baseFee } = classify("time-exponential");
    if (baseFee.kind !== "time-scheduler") throw new Error("expected a time scheduler");
    expect(baseFee.curve).toBe("exponential");
    const expected = 990_000_000 * (1 - 301 / 10_000) ** 180;
    expect(Number(baseFee.endingFee.numerator) / expected).toBeCloseTo(1, 4);
  });

  it("reads market cap schedulers", () => {
    const linear = classify("market-cap-linear");
    expect(linear.feeSchedule).toBe("market-cap-linear");
    expect(linear.baseFee).toMatchObject({
      kind: "market-cap-scheduler",
      startingFee: { numerator: "15000000", bps: 150 },
      endingFee: { numerator: String(15_000_000 - 600_000 * 19), bps: 36 },
      numberOfPeriods: 19,
      sqrtPriceStepBps: 15968,
      schedulerExpirationDuration: 4294967295,
    });
    const exponential = classify("market-cap-exponential");
    expect(exponential.feeSchedule).toBe("market-cap-exponential");
    if (exponential.baseFee.kind !== "market-cap-scheduler")
      throw new Error("expected a scheduler");
    const expected = 200_000_000 * (1 - 228 / 10_000) ** 60;
    expect(Number(exponential.baseFee.endingFee.numerator) / expected).toBeCloseTo(1, 4);
  });

  it("computes the base fee in effect at a given point", () => {
    // Linear, 1-second periods from activation 1794474074.
    const activation = 1_794_474_074;
    expect(classify("time-linear").currentBaseFee).toBeNull();
    expect(classify("time-linear", activation - 10).currentBaseFee?.numerator).toBe("7500060");
    expect(classify("time-linear", activation).currentBaseFee?.numerator).toBe("990000000");
    expect(classify("time-linear", activation + 10).currentBaseFee?.numerator).toBe(
      String(990_000_000 - 5_458_333 * 10),
    );
  });
});

describe("classifyPool: pool details", () => {
  it("names the fee token and pool type", () => {
    expect(classify("fixed-only-y").feeCollection.mode).toBe("only-token-b");
    expect(classify("fixed-no-dynamic-fee").feeCollection.mode).toBe("output-token");
    expect(classify("fixed-no-dynamic-fee").poolType).toBe("static");
    expect(classify("launch-pool").poolType).toBe("launch");
  });

  it("matches launch pool addresses to the launch pool PDA", () => {
    for (const name of ["launch-pool", "launch-activation-access", "market-cap-linear"]) {
      const { pool } = state(name);
      expect(deriveLaunchPool(pool.tokenXMint, pool.tokenYMint).toBase58()).toBe(
        fixture(name).address,
      );
    }
  });

  it("uses the protocol share of the pool type", () => {
    expect(classify("fixed-no-dynamic-fee").protocolFeePercent).toBe(10);
    expect(classify("launch-pool").protocolFeePercent).toBe(20);
    expect(classify("launch-pool").maxFeeBps).toBe(9900);
    expect(classify("launch-pool").referralFeePercent).toBe(20);
  });

  it("reports the partner of a dynamic-config pool", () => {
    const pool = classify("dynamic-config-partner");
    expect(pool.poolType).toBe("dynamic");
    expect(pool.partner).toEqual({
      address: "G7XBq2m6V4CzjjKqKAW6TEHFDGR8sXCTL11e8aCJUeM",
      feeBps: 500,
    });
    expect(classify("fixed-no-dynamic-fee").partner).toBeNull();
  });

  it("reads token programs", () => {
    const pool = classify("both-token-2022");
    expect(pool.tokenA.tokenProgram).toBe("token-2022");
    expect(pool.tokenB.tokenProgram).toBe("token-2022");
    expect(classify("fixed-no-dynamic-fee").tokenA.tokenProgram).toBe("spl-token");
  });

  it("reads activation schedules and whitelists", () => {
    const { activation } = classify("launch-activation-access");
    expect(activation.type).toBe("timestamp");
    expect(activation.access?.whitelistedSwap).toBe("25cefCHUuG6kSrwWAyp8fa7JCrpS2PjxWVe9CRxfoXpr");
    expect(activation.access?.schedules).toEqual([
      { mode: "open" },
      {
        mode: "time-based",
        swapPoint: activation.point,
        addLiquidityPoint: activation.point,
        removeLiquidityPoint: activation.point,
      },
    ]);
    const bonding = classify("market-cap-linear").activation.access;
    expect(bonding?.whitelistedSwap).toBeNull();
    expect(bonding?.schedules[1]?.mode).toBe("bonding-curve");
    expect(classify("time-exponential-slot").activation.type).toBe("slot");
    expect(classify("fixed-no-dynamic-fee").activation.access).toBeNull();
  });

  it("flags liquidity mining", () => {
    expect(classify("liquidity-mining").liquidityMining).toEqual({ enabled: true, rewards: [] });
    expect(classify("fixed-no-dynamic-fee").liquidityMining.enabled).toBe(false);
  });

  it("reads status bits", () => {
    for (const { name } of pools) {
      expect(classify(name).status).toEqual({ swapsEnabled: true, addLiquidityEnabled: true });
    }
  });
});

describe("price", () => {
  it("lies within one tick of the SDK's tick price", () => {
    for (const { name } of pools) {
      const { price } = classify(name);
      const ratio = Number(price.raw) / tickPrice(price.currentTick).toNumber();
      expect(ratio).toBeGreaterThanOrEqual(0.999999);
      expect(ratio).toBeLessThan(1.0001);
    }
  });

  it("formats exact values", () => {
    const q64 = 1n << 64n;
    const bn = (v: bigint) => ({ toString: () => v.toString() }) as never;
    expect(priceFromSqrtPriceX64(bn(q64))).toBe("1");
    expect(priceFromSqrtPriceX64(bn(q64 * 3n))).toBe("9");
    expect(priceFromSqrtPriceX64(bn(q64 / 2n))).toBe("0.25");
    expect(priceFromSqrtPriceX64(bn(0n))).toBe("0");
  });
});

describe("fetchPoolClassification", () => {
  const f = fixture("time-linear");
  const connection = (owner: PublicKey | null) =>
    ({
      getAccountInfo: async () =>
        owner
          ? { owner, data: Buffer.from(f.data, "base64"), executable: false, lamports: 1 }
          : null,
      getSlot: async () => 1,
      getBlockTime: async () => 1_794_474_084,
    }) as unknown as Connection;

  it("classifies with the current fee", async () => {
    const pool = await fetchPoolClassification(connection(DLMM_PRO_PROGRAM_ID), f.address);
    expect(pool.currentBaseFee?.numerator).toBe(String(990_000_000 - 5_458_333 * 10));
  });

  it("rejects missing accounts and other programs", async () => {
    await expect(fetchPoolClassification(connection(null), f.address)).rejects.toThrow(/not found/);
    await expect(fetchPoolClassification(connection(PublicKey.default), f.address)).rejects.toThrow(
      /not the DLMM Pro program/,
    );
  });
});
