// Rendering for Meteora DLMM Pro, built on @lpkit-sol/dlmm-pro.
import type {
  DlmmProPoolClassification,
  DlmmProPositionClassification,
  DlmmProTokenCompatibility,
  BaseFeeClassification as DlmmBaseFee,
  ActivationKind as DlmmActivationKind,
} from "@lpkit-sol/dlmm-pro";
import {
  SCHEDULE_LABEL,
  describeActivation,
  escapeHtml,
  explorerLink,
  percent,
  share,
  shortAddress,
  tokenAmount,
} from "./format.js";

export const DLMM_PRO_PROGRAM = "dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n";

const kv = (key: string, value: string) =>
  `<div class="kv"><p class="k">${escapeHtml(key)}</p><p class="v">${value}</p></div>`;

const COLLECT: Record<DlmmProPoolClassification["feeCollection"]["mode"], string> = {
  "output-token": "Output token of each swap",
  "only-token-b": "Token B only",
  unknown: "Unknown",
};

const POOL_TYPE: Record<DlmmProPoolClassification["poolType"], string> = {
  static: "Static config",
  dynamic: "Dynamic config (has a partner)",
  launch: "Launch pool",
  unknown: "Unknown",
};

function seconds(value: number): string {
  if (value >= 86_400) return `${+(value / 86_400).toFixed(1)} days`;
  if (value >= 3_600) return `${+(value / 3_600).toFixed(1)} h`;
  if (value >= 60) return `${+(value / 60).toFixed(1)} min`;
  return `${value} s`;
}

function units(count: number, activation: DlmmActivationKind): string {
  return activation === "slot" ? `${count.toLocaleString("en-US")} slots` : seconds(count);
}

/** One plain-English sentence describing a DLMM Pro base fee. */
export function describeDlmmBaseFee(fee: DlmmBaseFee, activation: DlmmActivationKind): string {
  switch (fee.kind) {
    case "fixed":
      return `Fixed ${percent(fee.startingFee.bps)} fee.`;
    case "time-scheduler": {
      if (fee.constant) return `Constant ${percent(fee.startingFee.bps)} fee.`;
      const total = fee.numberOfPeriods * Number(fee.periodFrequency);
      return `Starts at ${percent(fee.startingFee.bps)} and decays (${fee.curve}) to ${percent(fee.endingFee.bps)} over ${fee.numberOfPeriods} periods of ${units(Number(fee.periodFrequency), activation)} (${units(total, activation)} in total).`;
    }
    case "market-cap-scheduler": {
      if (fee.constant) return `Constant ${percent(fee.startingFee.bps)} fee.`;
      const expiry =
        fee.schedulerExpirationDuration >= 4_294_967_295
          ? "It does not expire."
          : `After ${units(fee.schedulerExpirationDuration, activation)} the ending fee applies.`;
      return `Starts at ${percent(fee.startingFee.bps)} and decays (${fee.curve}) to ${percent(fee.endingFee.bps)} as the price rises, in ${fee.numberOfPeriods} steps. ${expiry}`;
    }
    default:
      return `Unrecognised fee mode (${fee.mode}).`;
  }
}

/** Raw price (token B base units per token A base unit) as a readable price, when decimals are known. */
export function uiPrice(raw: string, decimalsA: number | null, decimalsB: number | null): string {
  const value = Number(raw);
  if (decimalsA === null || decimalsB === null || !Number.isFinite(value))
    return `${raw} (raw units)`;
  const price = value * 10 ** (decimalsA - decimalsB);
  return price.toLocaleString("en-US", { maximumSignificantDigits: 6 });
}

export function renderDlmmPool(
  p: DlmmProPoolClassification,
  decimals: { tokenA: number | null; tokenB: number | null },
): string {
  const now = p.currentBaseFee ? percent(p.currentBaseFee.bps) : "—";
  const status = [
    p.status.swapsEnabled ? "" : "swaps disabled",
    p.status.addLiquidityEnabled ? "" : "adding liquidity disabled",
  ].filter(Boolean);
  const rewards = p.liquidityMining.enabled
    ? p.liquidityMining.rewards.length
      ? p.liquidityMining.rewards.map((r) => explorerLink(r.mint)).join(", ")
      : "Enabled, no reward set up"
    : "Off";
  return `
    <div class="card">
      <h2>${escapeHtml(SCHEDULE_LABEL[p.feeSchedule])} <span class="pill neutral">DLMM Pro</span></h2>
      <p class="summary">${escapeHtml(describeDlmmBaseFee(p.baseFee, p.activation.type))} Fee now: ${escapeHtml(now)}.</p>
    </div>
    <div class="card"><div class="grid">
      ${kv("Fees collected in", escapeHtml(COLLECT[p.feeCollection.mode]))}
      ${kv("Dynamic fee", p.dynamicFee.enabled ? "On (rises with volatility)" : "Off")}
      ${kv("Max total fee", percent(p.maxFeeBps))}
      ${kv("Protocol share of LP fees", `${p.protocolFeePercent}%`)}
      ${kv("Token A", `${explorerLink(p.tokenA.mint)} · ${escapeHtml(p.tokenA.tokenProgram)}`)}
      ${kv("Token B", `${explorerLink(p.tokenB.mint)} · ${escapeHtml(p.tokenB.tokenProgram)}`)}
      ${kv("Price (B per A)", escapeHtml(uiPrice(p.price.raw, decimals.tokenA, decimals.tokenB)))}
      ${kv("Tick spacing", `${p.tickSpacing} (each tick is a 0.01% price step)`)}
      ${kv("Pool type", escapeHtml(POOL_TYPE[p.poolType]))}
      ${kv("Partner", p.partner ? `${explorerLink(p.partner.address)} · ${percent(p.partner.feeBps)} of the protocol fee` : "None")}
      ${kv("Trading opens", escapeHtml(describeActivation(p.activation.type, p.activation.point)))}
      ${kv("Launch access", p.activation.access ? `Whitelist and ${p.activation.access.schedules.map((s) => escapeHtml(s.mode)).join(" + ")} schedule` : "Open")}
      ${kv("Rewards", rewards)}
      ${kv("Status", status.length ? escapeHtml(status.join(", ")) : "Open")}
      ${kv("Creator", explorerLink(p.creator))}
    </div></div>`;
}

const STATUS: Record<DlmmProTokenCompatibility["status"], [string, string]> = {
  supported: ["ok", "Supported"],
  "supported-with-token-badge": ["ok", "Supported (token badge exists)"],
  "requires-token-badge": ["warn", "Needs a token badge"],
  unsupported: ["bad", "Not supported"],
};

const yesNo = (value: boolean | null) => (value === null ? "Unknown" : value ? "Yes" : "No");

export function renderDlmmToken(t: DlmmProTokenCompatibility): string {
  const [tone, label] = STATUS[t.status];
  return `
    <div class="card">
      <h2><span class="pill ${tone}">${label}</span> <span class="meta">in DLMM Pro</span></h2>
      <ul class="reasons">${t.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>
      <div class="grid">
        ${kv('Can be the fee token of a "token B only" pool', yesNo(t.feeTokenForOnlyTokenB))}
        ${kv("Can be a creator's reward token", yesNo(t.creatorRewardMint))}
        ${kv("DLMM Pro token badge", `${explorerLink(t.tokenBadge.address)} · ${t.tokenBadge.exists ? "exists" : "not created"}`)}
      </div>
    </div>`;
}

function pair(p: DlmmProPositionClassification, amounts: { tokenA: string; tokenB: string }) {
  return [
    `${escapeHtml(tokenAmount(amounts.tokenA, p.tokenA.decimals))} ${explorerLink(p.tokenA.mint)}`,
    `${escapeHtml(tokenAmount(amounts.tokenB, p.tokenB.decimals))} ${explorerLink(p.tokenB.mint)}`,
  ].join("<br>");
}

function liquiditySplit(p: DlmmProPositionClassification): string {
  const { total, unlocked, vesting, permanentlyLocked } = p.totals.liquidity;
  const parts = [
    [unlocked, "unlocked"],
    [vesting, "vesting"],
    [permanentlyLocked, "permanently locked"],
  ] as const;
  return (
    parts
      .filter(([part]) => BigInt(part) > 0n)
      .map(([part, label]) => `${share(part, total)} ${label}`)
      .join(", ") || "Empty"
  );
}

export function renderDlmmPosition(p: DlmmProPositionClassification): string {
  const poolLink = `<a class="mono" href="?pool=${escapeHtml(p.pool)}">${escapeHtml(shortAddress(p.pool))}</a>`;
  const rewardDecimals = (mint: string) =>
    mint === p.tokenA.mint ? p.tokenA.decimals : mint === p.tokenB.mint ? p.tokenB.decimals : null;
  const rewards = p.totals.rewards.length
    ? p.totals.rewards
        .map(
          (r) =>
            `${escapeHtml(tokenAmount(r.pending ?? r.credited, rewardDecimals(r.mint)))} ${explorerLink(r.mint)}${r.pending === null ? "" : " (estimate)"}`,
        )
        .join("<br>")
    : "None";
  const vesting = p.vesting
    ? p.vesting.availableToRelease === null
      ? "Schedule set"
      : `${p.vesting.complete ? "Complete" : "In progress"} · ${share(p.vesting.availableToRelease, p.totals.liquidity.total)} can be released now`
    : "None";
  const price = (raw: string) => escapeHtml(uiPrice(raw, p.tokenA.decimals, p.tokenB.decimals));
  const rows = p.ranges
    .map(
      (r) => `<tr>
        <td>${r.index}</td>
        <td>${price(r.priceLowerRaw)} – ${price(r.priceUpperRaw)}</td>
        <td>${r.inRange ? `<span class="pill ok">In range</span>` : "Out"}</td>
        <td>${pair(p, r.amounts)}</td>
        <td>${pair(p, r.unclaimedFees)}</td>
      </tr>`,
    )
    .join("");
  return `
    <div class="card">
      <h2>Position ${explorerLink(p.address)} <span class="pill neutral">DLMM Pro</span> <span class="meta">in pool ${poolLink}</span></h2>
      <div class="grid">
        ${kv("Current value", pair(p, p.totals.amounts))}
        ${kv("Unclaimed fees", pair(p, p.totals.unclaimedFees))}
        ${kv("Price ranges", `${p.ranges.length} · ${p.rangesInPrice} contain the current price`)}
        ${kv("Liquidity", escapeHtml(liquiditySplit(p)))}
        ${kv("Vesting", escapeHtml(vesting))}
        ${kv("Rewards", rewards)}
      </div>
      ${
        p.ranges.length
          ? `<div class="table-wrap"><table>
              <tr><th>#</th><th>Price range (B per A)</th><th>Earning</th><th>Value</th><th>Unclaimed fees</th></tr>
              ${rows}
            </table></div>`
          : ""
      }
    </div>`;
}
