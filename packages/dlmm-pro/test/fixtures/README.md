# Test fixtures

Raw DLMM Pro accounts copied from Solana mainnet-beta through the public RPC (slot recorded in each file). They are public on-chain data and contain no keys.

- `pools.json`: pool accounts from one `getProgramAccounts` call over all 674 pools, picked to cover each base fee mode (fixed, time scheduler linear and exponential, market cap scheduler linear and exponential), both collect fee modes, the three pool types (static, dynamic config, launch), both extensions (liquidity mining, activation access), both activation types and Token-2022 mints. Ending fees asserted in the tests are recomputed by hand from the formulas in Meteora's DLMM Pro docs, launch pool addresses are checked against the SDK's `deriveLaunchPool`, and prices are checked against the SDK's `tickPrice`.

Fixtures are a snapshot: prices and liquidity will differ from the current chain state.
