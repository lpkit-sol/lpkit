import {
  DLMM_PRO_PROGRAM_ID,
  derivePosition,
  deriveTickArray,
  tickIndexFromId,
  type DecodedTick,
  type DecodedTickWithReward,
} from "@meteora-ag/dlmm-pro-sdk";
import { AccountLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, type AccountInfo, type Commitment, type Connection } from "@solana/web3.js";
import { decodePoolAccount, getCoder, type DlmmProPoolState } from "../classify/decode.js";
import { SLOT_ACTIVATION, classifyPosition } from "./classify.js";
import { decodePositionArrayAccount, decodeTickArrayAccount } from "./decode.js";
import type { DlmmProPositionClassification } from "./types.js";

const MINT_DECIMALS_OFFSET = 44;
const LIQUIDITY_MINING_BIT = 1;

const toKey = (key: PublicKey | string) => (typeof key === "string" ? new PublicKey(key) : key);
const withReward = (state: DlmmProPoolState) =>
  (state.pool.extensions & LIQUIDITY_MINING_BIT) !== 0;

// Solana's limit for one getMultipleAccounts call. Some free RPCs allow fewer and say so in
// the error, for example "A maximum of 10 accounts is allowed".
const MAX_ACCOUNTS_PER_CALL = 100;
const RPC_LIMIT = /maximum of (\d+) accounts/i;

/** getMultipleAccountsInfo in chunks, shrinking the chunk once if the RPC reports a lower limit. */
async function getAccounts(
  connection: Connection,
  keys: PublicKey[],
  commitment?: Commitment,
): Promise<(AccountInfo<Buffer> | null)[]> {
  let size = MAX_ACCOUNTS_PER_CALL;
  const out: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length;) {
    try {
      out.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + size), commitment)));
      i += size;
    } catch (error) {
      const limit = Number(RPC_LIMIT.exec(error instanceof Error ? error.message : "")?.[1]);
      if (!(limit > 0 && limit < size)) throw error;
      size = limit;
    }
  }
  return out;
}

interface RawPosition {
  address: PublicKey;
  data: Buffer;
}

async function classifyMany(
  connection: Connection,
  raw: RawPosition[],
  owner: PublicKey | null,
  commitment?: Commitment,
): Promise<DlmmProPositionClassification[]> {
  if (raw.length === 0) return [];
  const coder = getCoder();
  const headers = raw.map((p) => ({
    ...p,
    pool: (coder.decode("positionArray", p.data) as { pool: PublicKey }).pool.toBase58(),
  }));

  const poolKeys = [...new Set(headers.map((h) => h.pool))];
  const poolAccounts = await getAccounts(connection, poolKeys.map(toKey), commitment);
  const pools = new Map<string, DlmmProPoolState>();
  poolAccounts.forEach((account, i) => {
    if (account?.owner.equals(DLMM_PRO_PROGRAM_ID))
      pools.set(poolKeys[i]!, decodePoolAccount(account.data));
  });

  // Decode each position with its pool's slot layout, then gather every tick array its ranges touch.
  const decoded = headers.flatMap((h) => {
    const pool = pools.get(h.pool);
    return pool
      ? [{ ...h, pool, state: decodePositionArrayAccount(h.data, withReward(pool)) }]
      : [];
  });
  const arrayKeys = new Map<string, { pool: DlmmProPoolState }>();
  for (const d of decoded) {
    for (const slot of d.state.positions) {
      for (const tickId of [slot.tickLowerId, slot.tickUpperId]) {
        const index = tickIndexFromId(tickId, d.pool.pool.tickSpacing);
        const key = deriveTickArray(d.state.positionArray.pool, index);
        arrayKeys.set(key.toBase58(), { pool: d.pool });
      }
    }
  }
  const mints = [
    ...new Set(
      [...pools.values()].flatMap((p) => [
        p.pool.tokenXMint.toBase58(),
        p.pool.tokenYMint.toBase58(),
      ]),
    ),
  ];
  const arrayList = [...arrayKeys.keys()];
  const [arrayAccounts, mintAccounts, slot] = await Promise.all([
    getAccounts(connection, arrayList.map(toKey), commitment),
    getAccounts(connection, mints.map(toKey), commitment),
    connection.getSlot(commitment),
  ]);
  const time = (await connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);

  const ticksByPool = new Map<string, (DecodedTick | DecodedTickWithReward)[]>();
  arrayAccounts.forEach((account, i) => {
    if (!account?.owner.equals(DLMM_PRO_PROGRAM_ID)) return;
    const { pool } = arrayKeys.get(arrayList[i]!)!;
    const poolKey = (
      coder.decode("tickArray", account.data) as { pool: PublicKey }
    ).pool.toBase58();
    const list = ticksByPool.get(poolKey) ?? [];
    list.push(...decodeTickArrayAccount(account.data, withReward(pool)));
    ticksByPool.set(poolKey, list);
  });
  const decimals = new Map<string, number>();
  mintAccounts.forEach((account, i) => {
    const isMint =
      account &&
      (account.owner.equals(TOKEN_PROGRAM_ID) || account.owner.equals(TOKEN_2022_PROGRAM_ID));
    const value = isMint ? account.data[MINT_DECIMALS_OFFSET] : undefined;
    if (value !== undefined) decimals.set(mints[i]!, value);
  });

  return decoded.map((d) => {
    const tokenA = decimals.get(d.pool.pool.tokenXMint.toBase58());
    const tokenB = decimals.get(d.pool.pool.tokenYMint.toBase58());
    const ticks = ticksByPool.get(d.state.positionArray.pool.toBase58()) ?? [];
    return classifyPosition(d.address, d.state, d.pool, ticks, {
      currentTime: time,
      currentPoint: d.pool.pool.activationType === SLOT_ACTIVATION ? slot : time,
      ...(owner ? { owner } : {}),
      decimals: {
        ...(tokenA === undefined ? {} : { tokenA }),
        ...(tokenB === undefined ? {} : { tokenB }),
      },
    });
  });
}

/**
 * Fetch one position (its PositionArray address) and classify it, with its pool, the tick
 * arrays its ranges touch, token decimals and the current clock. Read-only.
 *
 * Throws if the account does not exist or is not owned by the DLMM Pro program.
 */
export async function fetchPosition(
  connection: Connection,
  address: PublicKey | string,
  commitment?: Commitment,
): Promise<DlmmProPositionClassification> {
  const key = toKey(address);
  const account = await connection.getAccountInfo(key, commitment);
  if (!account) throw new Error(`Position account not found: ${key.toBase58()}`);
  if (!account.owner.equals(DLMM_PRO_PROGRAM_ID)) {
    throw new Error(
      `Account ${key.toBase58()} is owned by ${account.owner.toBase58()}, not the DLMM Pro program`,
    );
  }
  const [result] = await classifyMany(
    connection,
    [{ address: key, data: account.data }],
    null,
    commitment,
  );
  if (!result) throw new Error(`Pool for position ${key.toBase58()} not found`);
  return result;
}

/**
 * Fetch every DLMM Pro position held by a wallet, largest first. Read-only.
 *
 * A position belongs to whoever holds its NFT (a Token-2022 token with amount 1).
 * Needs an RPC that allows `getTokenAccountsByOwner`.
 */
export async function fetchPositionsByOwner(
  connection: Connection,
  owner: PublicKey | string,
  commitment?: Commitment,
): Promise<DlmmProPositionClassification[]> {
  const ownerKey = toKey(owner);
  const tokenAccounts = await connection.getTokenAccountsByOwner(
    ownerKey,
    { programId: TOKEN_2022_PROGRAM_ID },
    commitment,
  );
  const keys = tokenAccounts.value
    .map(({ account }) => AccountLayout.decode(account.data))
    .filter((t) => t.amount === 1n)
    .map((t) => derivePosition(t.mint));
  const accounts = await getAccounts(connection, keys, commitment);
  const raw = keys.flatMap((address, i) => {
    const account = accounts[i];
    return account?.owner.equals(DLMM_PRO_PROGRAM_ID) ? [{ address, data: account.data }] : [];
  });
  const results = await classifyMany(connection, raw, ownerKey, commitment);
  return results.sort((a, b) =>
    BigInt(b.totals.liquidity.total) > BigInt(a.totals.liquidity.total) ? 1 : -1,
  );
}
