import {
  decodePositionsFromData,
  decodeTicksFromData,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type DecodedTick,
  type DecodedTickWithReward,
  type PositionArray,
} from "@meteora-ag/dlmm-pro-sdk";
import { getCoder } from "../classify/decode.js";

/** A position header and its range slots, the same shape as the SDK's `fetchPositionArrayWithPositions`. */
export interface DlmmProPositionState {
  positionArray: PositionArray;
  positions: DecodedPosition[] | DecodedPositionWithReward[];
}

/**
 * Decode raw PositionArray account data. `withReward` must match the pool's
 * LiquidityMining extension, because it changes the size of each slot.
 */
export function decodePositionArrayAccount(
  data: Uint8Array,
  withReward: boolean,
): DlmmProPositionState {
  const buffer = Buffer.from(data);
  return {
    positionArray: getCoder().decode("positionArray", buffer) as PositionArray,
    positions: decodePositionsFromData(buffer, withReward),
  };
}

/** Decode the ticks of raw TickArray account data. `withReward` as above. */
export function decodeTickArrayAccount(
  data: Uint8Array,
  withReward: boolean,
): DecodedTick[] | DecodedTickWithReward[] {
  return decodeTicksFromData(Buffer.from(data), withReward);
}
