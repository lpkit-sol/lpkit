export interface PositionToken {
  mint: string;
  /** Mint decimals, or null when unknown. */
  decimals: number | null;
}

/** Raw base-unit amounts, as decimal strings. `tokenA` is token X, `tokenB` is token Y. */
export interface TokenPair {
  tokenA: string;
  tokenB: string;
}

export interface PositionLiquidity {
  total: string;
  unlocked: string;
  /** Still vesting. */
  vesting: string;
  /** Vesting liquidity already released into `unlocked`. */
  releasedVesting: string;
  permanentlyLocked: string;
}

export interface PositionReward {
  /** Pool reward slot (0 or 1). */
  index: number;
  mint: string;
  /** Reward already credited to the position by the program. */
  credited: string;
  /**
   * Credited plus what a refresh at `currentTime` would add, computed with the formulas in
   * Meteora's DLMM Pro docs. An estimate: null when no current time was given.
   */
  pending: string | null;
}

/** One price range ("slot") of a position. Empty slots are left out. */
export interface PositionRange {
  /** Slot index in the position (0-44). */
  index: number;
  tickLower: number;
  /** Exclusive upper tick. */
  tickUpper: number;
  /** Token Y base units per token X base unit at each edge. */
  priceLowerRaw: string;
  priceUpperRaw: string;
  /** True when the pool's current tick is inside `[tickLower, tickUpper)`, so the range earns fees. */
  inRange: boolean;
  liquidity: PositionLiquidity;
  /** What the range's liquidity is worth at the current pool price, rounded down. */
  amounts: TokenPair;
  /** Fees a refresh would leave claimable, with the SDK's fee growth rules. */
  unclaimedFees: TokenPair;
  rewards: PositionReward[];
  /** Vesting liquidity a refresh at `currentPoint` would release, or null when unknown or not vesting. */
  availableToRelease: string | null;
}

export interface PositionVestingSchedule {
  /** Slot or unix time (the pool's activation type) of the cliff. */
  cliffPoint: string;
  periodFrequency: string;
  cliffUnlockBps: number;
  bpsPerPeriod: number;
  numberOfPeriods: number;
  /** Sum over ranges, or null without a current point. */
  availableToRelease: string | null;
  /** Whether every period has passed, or null without a current point. */
  complete: boolean | null;
}

/** Readable description of a Meteora DLMM Pro position (one NFT, up to 45 price ranges). */
export interface DlmmProPositionClassification {
  protocol: "meteora-dlmm-pro";
  /** PositionArray account address. */
  address: string;
  pool: string;
  nftMint: string;
  owner: string | null;
  tokenA: PositionToken;
  tokenB: PositionToken;
  /** Ranges with liquidity, fees or rewards, sorted by slot index. */
  ranges: PositionRange[];
  /** Slots the position account holds, empty ones included. */
  slotCount: number;
  /** Number of ranges that contain the current price. */
  rangesInPrice: number;
  totals: {
    liquidity: PositionLiquidity;
    amounts: TokenPair;
    unclaimedFees: TokenPair;
    rewards: PositionReward[];
  };
  vesting: PositionVestingSchedule | null;
  /** Names of the permissions granted to the NFT delegate. */
  delegatePermissions: string[];
}
