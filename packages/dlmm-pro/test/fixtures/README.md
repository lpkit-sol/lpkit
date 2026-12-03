# Test fixtures

Raw DLMM Pro accounts copied from Solana mainnet-beta through the public RPC (slot recorded in each file). They are public on-chain data and contain no keys.

- `pools.json`: pool accounts from one `getProgramAccounts` call over all 674 pools, picked to cover each base fee mode (fixed, time scheduler linear and exponential, market cap scheduler linear and exponential), both collect fee modes, the three pool types (static, dynamic config, launch), both extensions (liquidity mining, activation access), both activation types and Token-2022 mints. Ending fees asserted in the tests are recomputed by hand from the formulas in Meteora's DLMM Pro docs, launch pool addresses are checked against the SDK's `deriveLaunchPool`, and prices are checked against the SDK's `tickPrice`.
- `configs.json`: 14 of the 1,848 static configs from one `getProgramAccounts` call, covering every fee schedule, all four fee token and dynamic fee variants, both extensions and the lowest and highest tiers. Expected values come from the "Static Config Addresses" tables in Meteora's DLMM Pro docs, and addresses are checked against the SDK's `deriveStaticConfig`. A one-off check on 2026-12-03 matched all 1,848 mainnet configs against those tables on every field.

Fixtures are a snapshot: prices and liquidity will differ from the current chain state.
