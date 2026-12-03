import type {
  ActivationKind,
  BaseFeeClassification,
  CollectFeeModeKind,
  DynamicFeeClassification,
  FeeSchedule,
} from "../classify/types.js";

/** A DLMM Pro static config: the fee preset a pool is created from. */
export interface DlmmProFeePreset {
  protocol: "meteora-dlmm-pro";
  /** Static config address (base58). Pass this when creating a pool from the preset. */
  address: string;
  /** Index used to derive the config address. */
  index: string;
  /** True when anyone can create pools from this config. */
  public: boolean;
  /** Only this account can create pools from the config, or null when public. */
  poolCreatorAuthority: string | null;
  /** Tick spacing of every pool created from the config; each tick is a 0.01% price step. */
  tickSpacing: number;
  feeCollection: { mode: CollectFeeModeKind };
  /** One-word summary of `baseFee`. */
  feeSchedule: FeeSchedule;
  baseFee: BaseFeeClassification;
  dynamicFee: DynamicFeeClassification;
  /** Pools from this config have two reward slots. */
  liquidityMining: boolean;
  /** Share of each LP trading fee that goes to the protocol (0-100). */
  protocolFeePercent: number;
  /** Share of the protocol fee paid to a referrer when the swap includes one (0-100). */
  referralFeePercent: number;
  /** Whether fee periods and activation count slots or seconds. */
  activationType: ActivationKind;
}
