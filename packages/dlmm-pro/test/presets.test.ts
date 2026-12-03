import { readFileSync } from "node:fs";
import { DLMM_PRO_PROGRAM_ID, deriveStaticConfig } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, type Connection } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  classifyConfig,
  decodeStaticConfigAccount,
  fetchFeePreset,
  fetchPublicFeePresets,
  type DlmmProFeePreset,
} from "../src/index.js";

interface Fixture {
  index: number;
  address: string;
  data: string;
}

// Real mainnet static config accounts. See test/fixtures/README.md.
const { configs } = JSON.parse(
  readFileSync(new URL("./fixtures/configs.json", import.meta.url), "utf8"),
) as { configs: Fixture[] };

function fixture(index: number): Fixture {
  const found = configs.find((c) => c.index === index);
  if (!found) throw new Error(`Missing fixture: ${index}`);
  return found;
}

function preset(index: number): DlmmProFeePreset {
  const f = fixture(index);
  return classifyConfig(f.address, decodeStaticConfigAccount(Buffer.from(f.data, "base64")));
}

// Expected values copied from the "Static Config Addresses" tables in Meteora's
// DLMM Pro docs (developer-guides/dlmm-pro/pool-fee-configs, read 2026-12-03).
const DOCUMENTED: [number, number, string, "output-token" | "only-token-b", boolean][] = [
  [0, 1, "100000", "output-token", true],
  [1, 1, "100000", "only-token-b", true],
  [2, 1, "100000", "output-token", false],
  [3, 1, "100000", "only-token-b", false],
  [48, 16, "1500000", "output-token", true],
  [131, 256, "60000000", "only-token-b", false],
  [180, 16, "1500120", "output-token", true],
  [312, 16, "1500080", "output-token", true],
  [444, 16, "1500140", "output-token", true],
  [576, 16, "1507098", "output-token", true],
  [708, 16, "1510705", "output-token", true],
  [840, 16, "1504554", "output-token", true],
  [1633, 16, "1510705", "only-token-b", true],
  [1847, 256, "60726466", "only-token-b", false],
];

describe("classifyConfig", () => {
  it("matches Meteora's published config table", () => {
    for (const [index, tickSpacing, settledFee, mode, dynamic] of DOCUMENTED) {
      const p = preset(index);
      expect(p.index).toBe(String(index));
      expect(p.tickSpacing).toBe(tickSpacing);
      expect(p.baseFee.kind === "unknown" ? null : p.baseFee.endingFee.numerator).toBe(settledFee);
      expect(p.feeCollection.mode).toBe(mode);
      expect(p.dynamicFee.enabled).toBe(dynamic);
    }
  });

  it("derives each address from its index", () => {
    for (const f of configs) {
      expect(deriveStaticConfig(f.index).toBase58()).toBe(f.address);
    }
  });

  // The docs number configs as 924 x extension + 132 x schedule + 4 x tier + variant,
  // with schedules 0 fixed, 1-3 linear and 4-6 exponential from 99%, 50% and 20%.
  it("reads the schedule and extension the index encodes", () => {
    const starting = [
      null,
      990_000_000,
      500_000_000,
      200_000_000,
      990_000_000,
      500_000_000,
      200_000_000,
    ];
    for (const f of configs) {
      const p = preset(f.index);
      const schedule = Math.floor((f.index % 924) / 132);
      expect(p.liquidityMining).toBe(f.index >= 924);
      expect(p.feeSchedule).toBe(
        schedule === 0 ? "constant" : schedule <= 3 ? "decaying-linear" : "decaying-exponential",
      );
      if (schedule > 0 && p.baseFee.kind !== "unknown") {
        expect(p.baseFee.startingFee.numerator).toBe(String(starting[schedule]));
      }
    }
  });

  it("marks public configs and their activation type", () => {
    for (const f of configs) {
      const p = preset(f.index);
      expect(p.public).toBe(true);
      expect(p.poolCreatorAuthority).toBeNull();
      expect(p.activationType).toBe("timestamp");
      expect(p.protocolFeePercent).toBe(10);
    }
  });

  it("reads the documented time scheduler parameters", () => {
    // Schedule 2: linear from 50%, 144 periods of 50 seconds.
    expect(preset(312).baseFee).toMatchObject({
      kind: "time-scheduler",
      curve: "linear",
      numberOfPeriods: 144,
      periodFrequency: "50",
    });
    // Schedule 5: exponential from 50%, 120 periods of 60 seconds.
    expect(preset(708).baseFee).toMatchObject({
      kind: "time-scheduler",
      curve: "exponential",
      numberOfPeriods: 120,
      periodFrequency: "60",
    });
  });
});

function mockConnection(owner: PublicKey | null) {
  const calls: unknown[] = [];
  const connection = {
    getProgramAccounts: async (program: PublicKey, config: unknown) => {
      calls.push(config);
      expect(program.equals(DLMM_PRO_PROGRAM_ID)).toBe(true);
      // Return them out of order to check sorting.
      return [...configs].reverse().map((f) => ({
        pubkey: new PublicKey(f.address),
        account: { owner: DLMM_PRO_PROGRAM_ID, data: Buffer.from(f.data, "base64") },
      }));
    },
    getAccountInfo: async () =>
      owner
        ? { owner, data: Buffer.from(fixture(48).data, "base64"), executable: false, lamports: 1 }
        : null,
  } as unknown as Connection;
  return { connection, calls };
}

describe("fetchPublicFeePresets", () => {
  it("filters to public static configs and sorts by index", async () => {
    const { connection, calls } = mockConnection(null);
    const presets = await fetchPublicFeePresets(connection);
    expect(presets.map((p) => Number(p.index))).toEqual(configs.map((c) => c.index));
    expect(calls[0]).toMatchObject({
      filters: [
        { memcmp: { offset: 0 } },
        { memcmp: { offset: 24, bytes: "11111111111111111111111111111111" } },
      ],
    });
  });
});

describe("fetchFeePreset", () => {
  it("classifies one config", async () => {
    const { connection } = mockConnection(DLMM_PRO_PROGRAM_ID);
    expect((await fetchFeePreset(connection, fixture(48).address)).index).toBe("48");
  });

  it("rejects missing accounts and other programs", async () => {
    await expect(
      fetchFeePreset(mockConnection(null).connection, PublicKey.unique()),
    ).rejects.toThrow(/not found/);
    await expect(
      fetchFeePreset(mockConnection(PublicKey.default).connection, PublicKey.unique()),
    ).rejects.toThrow(/not the DLMM Pro program/);
  });
});
