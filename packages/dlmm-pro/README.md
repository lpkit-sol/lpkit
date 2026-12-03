# @lpkit-sol/dlmm-pro

Read-only helpers for Meteora DLMM Pro pools. **In development, not published yet.** Independent and unofficial: not affiliated with Meteora.

DLMM Pro is in beta and Meteora says it may change in breaking ways. This package follows the official [DLMM Pro docs](https://docs.meteora.ag) and builds on `@meteora-ag/dlmm-pro-sdk`.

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

Planned next: Token-2022 compatibility (access registry badges and the OnlyY rule) and multi-range positions.
