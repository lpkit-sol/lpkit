import { readFileSync } from "node:fs";
import BN from "bn.js";
import {
  DLMM_PRO_PROGRAM_ID,
  DlmmProClient,
  derivePosition,
  getAmountsFromLiquidity,
} from "@meteora-ag/dlmm-pro-sdk";
import { AccountLayout, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, type Connection } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  classifyPosition,
  decodePoolAccount,
  decodePositionArrayAccount,
  decodeTickArrayAccount,
  fetchPosition,
  fetchPositionsByOwner,
  type DlmmProPositionClassification,
} from "../src/index.js";

interface Account {
  address: string;
  owner: string;
  data: string;
}

interface Fixture {
  name: string;
  address: string;
  nftMint: string;
  slot: number;
  blockTime: number;
  /** Position, pool, then the tick arrays its ranges touch, read in one call. */
  accounts: Account[];
}

// Real mainnet accounts. See test/fixtures/README.md.
const { positions } = JSON.parse(
  readFileSync(new URL("./fixtures/positions.json", import.meta.url), "utf8"),
) as { positions: Fixture[] };

function fixture(name: string): Fixture {
  const found = positions.find((p) => p.name === name);
  if (!found) throw new Error(`Missing fixture: ${name}`);
  return found;
}

const bytes = (a: Account) => Buffer.from(a.data, "base64");

function load(f: Fixture) {
  const [position, pool, ...arrays] = f.accounts as [Account, Account, ...Account[]];
  const poolState = decodePoolAccount(bytes(pool));
  const withReward = (poolState.pool.extensions & 1) !== 0;
  return {
    position: decodePositionArrayAccount(bytes(position), withReward),
    pool: poolState,
    ticks: arrays.flatMap((a) => decodeTickArrayAccount(bytes(a), withReward)),
  };
}

function classify(name: string, withClock = true): DlmmProPositionClassification {
  const f = fixture(name);
  const { position, pool, ticks } = load(f);
  return classifyPosition(f.address, position, pool, ticks, {
    ...(withClock ? { currentTime: f.blockTime, currentPoint: f.blockTime } : {}),
  });
}

/** A read-only connection that serves the fixture accounts. */
function fixtureConnection(f: Fixture, extra: Record<string, unknown> = {}): Connection {
  const byKey = new Map(
    f.accounts.map((a) => [
      a.address,
      {
        owner: new PublicKey(a.owner),
        data: bytes(a),
        executable: false,
        lamports: 1,
        rentEpoch: 0,
      },
    ]),
  );
  const info = (key: PublicKey) => byKey.get(key.toBase58()) ?? null;
  return {
    commitment: "confirmed",
    getAccountInfo: async (key: PublicKey) => info(key),
    getAccountInfoAndContext: async (key: PublicKey) => ({
      context: { slot: f.slot },
      value: info(key),
    }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(info),
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => ({
      context: { slot: f.slot },
      value: keys.map(info),
    }),
    getSlot: async () => f.slot,
    getBlockTime: async () => f.blockTime,
    ...extra,
  } as unknown as Connection;
}

describe("classifyPosition", () => {
  it("matches the SDK's getClaimableFees on the same accounts", async () => {
    for (const f of positions) {
      const ours = classify(f.name);
      const { position } = load(f);
      const sdk = await new DlmmProClient(fixtureConnection(f)).position.getClaimableFees({
        pool: position.positionArray.pool,
        nftMint: new PublicKey(f.nftMint),
      });
      expect(ours.totals.unclaimedFees, f.name).toEqual({
        tokenA: sdk.feeX.toString(),
        tokenB: sdk.feeY.toString(),
      });
      for (const range of ours.ranges) {
        const slot = sdk.slots[range.index]!;
        expect(range.unclaimedFees, `${f.name} slot ${range.index}`).toEqual({
          tokenA: slot.feeX.toString(),
          tokenB: slot.feeY.toString(),
        });
      }
    }
  });

  it("values each range with the SDK's withdrawal amounts", () => {
    const f = fixture("multi-range");
    const { position, pool } = load(f);
    const ours = classify("multi-range");
    expect(ours.ranges).toHaveLength(5);
    for (const range of ours.ranges) {
      const slot = position.positions[range.index]!;
      const expected = getAmountsFromLiquidity({
        tickCurrentId: pool.pool.tickCurrentId,
        tickLowerId: slot.tickLowerId,
        tickUpperId: slot.tickUpperId,
        currentSqrtPrice: pool.pool.sqrtPrice,
        liquidity: new BN(range.liquidity.total).neg(),
      });
      expect(range.amounts).toEqual({
        tokenA: expected.amountX.abs().toString(),
        tokenB: expected.amountY.abs().toString(),
      });
    }
  });

  it("splits liquidity and adds up totals", () => {
    for (const f of positions) {
      const c = classify(f.name);
      for (const r of c.ranges) {
        const parts =
          BigInt(r.liquidity.unlocked) +
          BigInt(r.liquidity.vesting) +
          BigInt(r.liquidity.permanentlyLocked);
        expect(parts.toString()).toBe(r.liquidity.total);
        expect(r.inRange).toBe(
          r.tickLower <= load(f).pool.pool.tickCurrentId &&
            load(f).pool.pool.tickCurrentId < r.tickUpper,
        );
      }
      const sum = c.ranges.reduce((s, r) => s + BigInt(r.amounts.tokenA), 0n);
      expect(c.totals.amounts.tokenA).toBe(sum.toString());
    }
  });

  it("reads a permanently locked position", () => {
    const c = classify("permanently-locked");
    expect(c.slotCount).toBe(45);
    expect(BigInt(c.totals.liquidity.permanentlyLocked)).toBeGreaterThan(0n);
  });

  it("leaves out empty slots", () => {
    const c = classify("empty");
    expect(c.slotCount).toBe(1);
    expect(c.ranges).toEqual([]);
    expect(c.totals.unclaimedFees).toEqual({ tokenA: "0", tokenB: "0" });
  });

  it("estimates pending rewards only with a current time", () => {
    const withClock = classify("reward");
    expect(withClock.totals.rewards.length).toBeGreaterThan(0);
    for (const r of withClock.totals.rewards) {
      expect(r.pending).not.toBeNull();
      expect(BigInt(r.pending!)).toBeGreaterThanOrEqual(BigInt(r.credited));
    }
    for (const r of classify("reward", false).totals.rewards) expect(r.pending).toBeNull();
  });

  it("gives price edges per range", () => {
    const [range] = classify("single-range-pending-fees").ranges;
    expect(Number(range!.priceLowerRaw)).toBeLessThan(Number(range!.priceUpperRaw));
  });
});

describe("vesting", () => {
  // Worked example from the "Vesting Schedule" section of Meteora's DLMM Pro positions docs:
  // 1,000,000,007 liquidity, 20% at the cliff, then 20% a week for 4 weeks.
  const WEEK = 604_800;
  function vested(secondsAfterCliff: number, released = "0", vesting = "1000000007") {
    const f = fixture("single-range-pending-fees");
    const { position, pool, ticks } = load(f);
    const cliff = 1_000_000;
    const slot = {
      ...position.positions[0]!,
      vestingLiquidity: new BN(vesting),
      releasedVestingLiquidity: new BN(released),
    };
    const state = {
      positionArray: {
        ...position.positionArray,
        vesting: {
          cliffPoint: new BN(cliff),
          periodFrequency: new BN(WEEK),
          cliffUnlockBps: 2000,
          bpsPerPeriod: 2000,
          numberOfPeriod: 4,
          initialize: 1,
        },
      },
      positions: [slot],
    } as never;
    return classifyPosition(f.address, state, pool, ticks, {
      currentPoint: cliff + secondsAfterCliff,
    });
  }

  it("releases the documented amounts", () => {
    expect(vested(-1).vesting?.availableToRelease).toBe("0");
    expect(vested(0).vesting?.availableToRelease).toBe("200000001");
    expect(vested(6 * 86_400).vesting?.availableToRelease).toBe("200000001");
    expect(vested(WEEK).vesting?.availableToRelease).toBe("400000002");
    expect(vested(2 * WEEK).vesting?.availableToRelease).toBe("600000004");
    expect(vested(3 * WEEK).vesting?.availableToRelease).toBe("800000005");
    expect(vested(4 * WEEK).vesting).toMatchObject({
      availableToRelease: "1000000007",
      complete: true,
    });
  });

  it("subtracts what was already released", () => {
    // After one week with 200,000,001 already released (800,000,006 still vesting).
    expect(vested(WEEK, "200000001", "800000006").vesting?.availableToRelease).toBe("200000001");
  });
});

describe("fetchPosition", () => {
  it("fetches the pool, ticks and clock", async () => {
    const f = fixture("multi-range");
    const c = await fetchPosition(fixtureConnection(f), f.address);
    expect(c.totals.unclaimedFees).toEqual(classify("multi-range").totals.unclaimedFees);
    expect(c.ranges).toHaveLength(5);
  });

  it("rejects missing accounts and other programs", async () => {
    const f = fixture("multi-range");
    await expect(fetchPosition(fixtureConnection(f), PublicKey.unique())).rejects.toThrow(
      /not found/,
    );
    const notOurs = fixtureConnection(f, {
      getAccountInfo: async () => ({ owner: PublicKey.default, data: Buffer.alloc(0) }),
    });
    await expect(fetchPosition(notOurs, f.address)).rejects.toThrow(/not the DLMM Pro program/);
  });
});

describe("fetchPositionsByOwner", () => {
  it("finds positions from held NFTs and ignores other tokens", async () => {
    const f = fixture("multi-range");
    expect(derivePosition(new PublicKey(f.nftMint)).toBase58()).toBe(f.address);
    const owner = PublicKey.unique();
    const token = (mint: PublicKey, amount: bigint) => {
      const data = Buffer.alloc(AccountLayout.span);
      AccountLayout.encode(
        {
          mint,
          owner,
          amount,
          delegateOption: 0,
          delegate: PublicKey.default,
          state: 1,
          isNativeOption: 0,
          isNative: 0n,
          delegatedAmount: 0n,
          closeAuthorityOption: 0,
          closeAuthority: PublicKey.default,
        },
        data,
      );
      return { pubkey: PublicKey.unique(), account: { owner: TOKEN_2022_PROGRAM_ID, data } };
    };
    const connection = fixtureConnection(f, {
      getTokenAccountsByOwner: async () => ({
        value: [
          token(new PublicKey(f.nftMint), 1n),
          token(PublicKey.unique(), 1n),
          token(PublicKey.unique(), 0n),
        ],
      }),
    });
    const list = await fetchPositionsByOwner(connection, owner);
    expect(list.map((p) => p.address)).toEqual([f.address]);
    expect(list[0]?.owner).toBe(owner.toBase58());
    expect(DLMM_PRO_PROGRAM_ID.toBase58()).toBe("dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n");
  });
});

describe("reward estimate", () => {
  // Worked example from "How Rewards Accrue" in Meteora's DLMM Pro liquidity mining docs:
  // 1,000 atoms per second for 6 hours with 1,000,000,000,000 active liquidity credits
  // a position holding all of it 21,599,999 atoms.
  it("follows the documented example", () => {
    const f = fixture("reward");
    const { position, pool } = load(f);
    const L = new BN("1000000000000");
    const zero = new BN(0);
    const start = 1_000_000;
    const reward = {
      ...pool.extensions.rewards![0]!,
      emissionPerSecond: new BN(1000).shln(64),
      openTime: new BN(start),
      endTime: new BN(start + 86_400),
      lastUpdateTime: new BN(start),
      rewardGrowthGlobal: zero,
    };
    const tick = (tickId: number) =>
      ({
        tickId,
        liquidityGross: L,
        feeGrowthOutsideX: zero,
        feeGrowthOutsideY: zero,
        rewardGrowthsOutside: [zero, zero],
      }) as never;
    const slot = {
      ...position.positions[0]!,
      unlockedLiquidity: L,
      permanentLockedLiquidity: zero,
      vestingLiquidity: zero,
      feeGrowthCheckpointX: pool.pool.feeGrowthGlobalX,
      feeGrowthCheckpointY: pool.pool.feeGrowthGlobalY,
      feePendingX: zero,
      feePendingY: zero,
      tickLowerId: pool.pool.tickCurrentId - 10,
      tickUpperId: pool.pool.tickCurrentId + 10,
      rewards: [
        { growthInsideCheckpoint: zero, pendingAmount: zero },
        { growthInsideCheckpoint: zero, pendingAmount: zero },
      ],
    };
    const c = classifyPosition(
      f.address,
      { positionArray: position.positionArray, positions: [slot] } as never,
      {
        pool: { ...pool.pool, liquidity: L },
        extensions: { ...pool.extensions, rewards: [reward, pool.extensions.rewards![1]!] },
      },
      [tick(slot.tickLowerId), tick(slot.tickUpperId)],
      { currentTime: start + 21_600 },
    );
    expect(c.totals.rewards[0]).toMatchObject({ credited: "0", pending: "21599999" });
    // Capped at the end time: a full day emits 86,400,000, credited one atom short.
    const later = classifyPosition(
      f.address,
      { positionArray: position.positionArray, positions: [slot] } as never,
      {
        pool: { ...pool.pool, liquidity: L },
        extensions: { ...pool.extensions, rewards: [reward, pool.extensions.rewards![1]!] },
      },
      [tick(slot.tickLowerId), tick(slot.tickUpperId)],
      { currentTime: start + 200_000 },
    );
    expect(later.totals.rewards[0]?.pending).toBe("86399999");
  });
});

describe("RPC account limits", () => {
  it("splits calls when the RPC allows fewer accounts", async () => {
    const f = fixture("permanently-locked");
    const base = fixtureConnection(f);
    const sizes: number[] = [];
    const limited = fixtureConnection(f, {
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        sizes.push(keys.length);
        if (keys.length > 10) {
          throw new Error(
            '403 : {"error":{"code":-32602,"message":"A maximum of 10 accounts is allowed."}}',
          );
        }
        return base.getMultipleAccountsInfo(keys);
      },
    });
    const c = await fetchPosition(limited, f.address);
    expect(c.ranges).toHaveLength(classify("permanently-locked").ranges.length);
    expect(c.totals.unclaimedFees).toEqual(classify("permanently-locked").totals.unclaimedFees);
    expect(Math.max(...sizes.filter((n) => n <= 10))).toBeLessThanOrEqual(10);
  });
});
