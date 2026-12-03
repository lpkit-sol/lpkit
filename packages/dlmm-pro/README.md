# @lpkit-sol/dlmm-pro

Read-only helpers for Meteora DLMM Pro: pools, public fee presets, Token-2022 checks and positions. Independent and unofficial: not affiliated with Meteora. It never signs or sends transactions and never asks for keys.

```bash
npm install @lpkit-sol/dlmm-pro @meteora-ag/dlmm-pro-sdk @solana/web3.js@^1 @solana/spl-token@^0.4
```

The DAMM v2 helpers live in [`@lpkit-sol/damm-v2`](../damm-v2). Both packages use the same names (`fetchPoolClassification`, `fetchPosition`, ...), so import each from its own package.

DLMM Pro is in beta and Meteora says it may change in breaking ways, so this package pins `@meteora-ag/dlmm-pro-sdk` to `^0.1.4` (0.1.x). It follows the official [DLMM Pro docs](https://docs.meteora.ag).

## Pool classifier

```ts
import { Connection } from "@solana/web3.js";
import { fetchPoolClassification } from "@lpkit-sol/dlmm-pro/classify";

const pool = await fetchPoolClassification(connection, "<pool address>");

pool.feeSchedule; // "constant" | "decaying-linear" | "market-cap-exponential" | ...
pool.baseFee.startingFee.bps; // e.g. 2000 (20%)
pool.currentBaseFee?.bps; // fee in effect now
pool.feeCollection.mode; // "output-token" | "only-token-b"
pool.poolType; // "static" | "dynamic" | "launch"
pool.price.raw; // token Y base units per token X base unit
```

`tokenA` is DLMM Pro's token X and `tokenB` is token Y. With a pool you already fetched with the SDK, call `classifyPool(address, await client.state.fetchPoolWithExtensions(address), { currentPoint })`, or decode raw bytes with `decodePoolAccount(data)`.

## Fee presets

Pools created from a static config take its tick spacing, fee schedule, fee token and extensions. `fetchPublicFeePresets` lists every public static config, sorted by index.

```ts
import { fetchPublicFeePresets } from "@lpkit-sol/dlmm-pro/presets";

const presets = await fetchPublicFeePresets(connection); // one getProgramAccounts call

const picks = presets.filter(
  (p) =>
    p.tickSpacing === 16 &&
    p.feeSchedule === "constant" &&
    p.feeCollection.mode === "only-token-b" &&
    !p.liquidityMining,
);
picks[0]?.address; // config to pass when creating a pool
```

For one config, use `fetchFeePreset(connection, address)`, or `classifyConfig` with `decodeStaticConfigAccount`.

## Token compatibility check

DLMM Pro accepts SPL Token mints and Token-2022 mints whose extensions are only a transfer fee, metadata, or a transfer hook with no program and no authority. Any other extension needs a token badge in Meteora's access registry program. The Token-2022 native mint is never accepted.

```ts
import { fetchTokenCompatibility } from "@lpkit-sol/dlmm-pro/token-compat";

const token = await fetchTokenCompatibility(connection, "<mint address>");

token.status; // "supported" | "supported-with-token-badge" | "requires-token-badge" | "unsupported"
token.feeTokenForOnlyTokenB; // can it be token Y of a pool that collects fees only in token Y?
token.creatorRewardMint; // can a pool creator use it as a liquidity mining reward?
token.reasons; // plain-English reasons
```

Two DLMM Pro rules go beyond DAMM v2: an only-token-b pool needs SOL, USDC or a badged mint as token Y, and a creator's reward mint cannot keep a freeze authority unless it is SOL, USDC or badged.

## Position reader

A DLMM Pro position is one NFT holding up to 45 price ranges. The reader describes each range and the totals.

```ts
import { fetchPositionsByOwner, fetchPosition } from "@lpkit-sol/dlmm-pro/positions";

const positions = await fetchPositionsByOwner(connection, "<wallet address>"); // largest first

const p = positions[0];
p.ranges; // [{ tickLower, tickUpper, priceLowerRaw, priceUpperRaw, inRange, liquidity, amounts, unclaimedFees, rewards }]
p.rangesInPrice; // ranges that contain the current price and earn fees
p.totals.amounts; // { tokenA, tokenB } at the current pool price, rounded down
p.totals.unclaimedFees; // what a refresh would leave claimable
p.totals.rewards; // [{ index, mint, credited, pending }]
p.vesting; // schedule and releasable liquidity, or null
```

Unclaimed fees follow the SDK's fee growth rules and match its `getClaimableFees`. Pending rewards are an estimate from the formulas in Meteora's docs (the SDK has no reward quote); `credited` is what the program already holds. `fetchPositionsByOwner` needs an RPC that allows `getTokenAccountsByOwner`. With accounts you already have, use `classifyPosition` with `decodePositionArrayAccount`, `decodeTickArrayAccount` and `decodePoolAccount`.

Not covered yet: limit orders.
