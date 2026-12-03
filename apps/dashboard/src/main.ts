import { Connection, PublicKey } from "@solana/web3.js";
import {
  fetchPoolClassification,
  fetchPosition,
  fetchPositionsByOwner,
  fetchTokenCompatibility,
  type DammV2PoolClassification,
  type DammV2PositionClassification,
  type DammV2TokenCompatibility,
  type FeeSchedule,
  type CollectFeeModeKind,
} from "@lpkit-sol/damm-v2";
import {
  COLLECT_LABEL,
  SCHEDULE_LABEL,
  describeActivation,
  describeBaseFee,
  escapeHtml,
  explorerLink,
  percent,
  share,
  shortAddress,
  tokenAmount,
} from "./format.js";
import {
  fetchPoolClassification as fetchDlmmPool,
  fetchPosition as fetchDlmmPosition,
  fetchPositionsByOwner as fetchDlmmPositionsByOwner,
  fetchTokenCompatibility as fetchDlmmToken,
  type DlmmProPositionClassification,
} from "@lpkit-sol/dlmm-pro";
import { DLMM_PRO_PROGRAM, renderDlmmPool, renderDlmmPosition, renderDlmmToken } from "./dlmm.js";

// api.mainnet-beta.solana.com answers 403 to browser origins; PublicNode allows CORS without a key.
const DEFAULT_RPC = "https://solana-rpc.publicnode.com";
const RPC_KEY = "lpkit.rpc";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// --- RPC -----------------------------------------------------------------

function loadRpc(): string {
  try {
    return localStorage.getItem(RPC_KEY) || DEFAULT_RPC;
  } catch {
    return DEFAULT_RPC;
  }
}

let rpcUrl = loadRpc();
const connection = () => new Connection(rpcUrl, "confirmed");

$<HTMLInputElement>("rpc-input").value = rpcUrl;
$<HTMLFormElement>("rpc-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = $<HTMLInputElement>("rpc-input").value.trim() || DEFAULT_RPC;
  rpcUrl = value;
  try {
    localStorage.setItem(RPC_KEY, value);
  } catch {
    // Storage unavailable: the setting still applies for this visit.
  }
});

// --- Tabs ----------------------------------------------------------------

const tabs = document.querySelectorAll<HTMLButtonElement>("[data-tab]");
function showTab(name: string) {
  for (const tab of tabs) {
    const active = tab.dataset.tab === name;
    tab.setAttribute("aria-selected", String(active));
    $(`tab-${tab.dataset.tab}`).hidden = !active;
  }
  if (name === "presets") void loadPresets();
}
for (const tab of tabs) tab.addEventListener("click", () => showTab(tab.dataset.tab ?? "pool"));

// --- Shared helpers ------------------------------------------------------

const kv = (key: string, value: string) =>
  `<div class="kv"><p class="k">${escapeHtml(key)}</p><p class="v">${value}</p></div>`;

function showError(target: HTMLElement, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  target.innerHTML = `<p class="error">${escapeHtml(message)}</p>`;
}

async function withBusy(form: HTMLFormElement, run: () => Promise<void>) {
  const button = form.querySelector("button");
  if (button) button.disabled = true;
  try {
    await run();
  } finally {
    if (button) button.disabled = false;
  }
}

// --- Pool ----------------------------------------------------------------

function renderPool(p: DammV2PoolClassification): string {
  const collect =
    p.feeCollection.mode === "compounding"
      ? `Compounding (${percent(p.feeCollection.compoundingFeeBps)} of LP fees reinvested)`
      : COLLECT_LABEL[p.feeCollection.mode];
  const locked =
    p.liquidity.permanentlyLockedPercent === null
      ? "No liquidity"
      : `${p.liquidity.permanentlyLockedPercent}% permanently locked`;
  return `
    <div class="card">
      <h2>${escapeHtml(SCHEDULE_LABEL[p.feeSchedule])}</h2>
      <p class="summary">${escapeHtml(describeBaseFee(p.baseFee, p.activation.type))}</p>
    </div>
    <div class="card"><div class="grid">
      ${kv("Fees collected in", escapeHtml(collect))}
      ${kv("Dynamic fee", p.dynamicFee.enabled ? "On (rises with volatility)" : "Off")}
      ${kv("Max total fee", percent(p.maxFeeBps))}
      ${kv("Protocol share of fees", `${p.protocolFeePercent}%`)}
      ${kv("Token A", `${explorerLink(p.tokenA.mint)} · ${escapeHtml(p.tokenA.tokenProgram)}`)}
      ${kv("Token B", `${explorerLink(p.tokenB.mint)} · ${escapeHtml(p.tokenB.tokenProgram)}`)}
      ${kv("Price range", escapeHtml(p.priceRange))}
      ${kv("Liquidity", escapeHtml(locked))}
      ${kv("Trading opens", escapeHtml(describeActivation(p.activation.type, p.activation.point)))}
      ${kv("Pool type", escapeHtml(p.poolType))}
      ${kv("Alpha vault", p.alphaVault ? explorerLink(p.alphaVault) : "None")}
      ${kv("Creator", explorerLink(p.creator))}
    </div></div>`;
}

const DAMM_V2_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
const MINT_DECIMALS_OFFSET = 44;

/** Owner program of an account, or null when it does not exist. */
async function ownerOf(address: string): Promise<string | null> {
  const info = await connection().getAccountInfo(new PublicKey(address));
  return info ? info.owner.toBase58() : null;
}

async function mintDecimals(mints: string[]): Promise<(number | null)[]> {
  const infos = await connection().getMultipleAccountsInfo(mints.map((m) => new PublicKey(m)));
  return infos.map((info) => (info ? (info.data[MINT_DECIMALS_OFFSET] ?? null) : null));
}

async function readPool(address: string): Promise<string> {
  const owner = await ownerOf(address);
  if (owner === DAMM_V2_PROGRAM) {
    return renderPool(await fetchPoolClassification(connection(), address));
  }
  if (owner === DLMM_PRO_PROGRAM) {
    const pool = await fetchDlmmPool(connection(), address);
    const [tokenA, tokenB] = await mintDecimals([pool.tokenA.mint, pool.tokenB.mint]);
    return renderDlmmPool(pool, { tokenA: tokenA ?? null, tokenB: tokenB ?? null });
  }
  throw new Error(
    owner === null
      ? "No account at this address."
      : "This address is not a Meteora DAMM v2 or DLMM Pro pool.",
  );
}

const poolForm = $<HTMLFormElement>("pool-form");
poolForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const out = $("pool-out");
  const address = $<HTMLInputElement>("pool-input").value.trim();
  if (!address) return;
  void withBusy(poolForm, async () => {
    out.innerHTML = `<p class="meta">Reading pool…</p>`;
    try {
      out.innerHTML = await readPool(address);
    } catch (error) {
      showError(out, error);
    }
  });
});

// --- Positions -----------------------------------------------------------

// Free public RPCs refuse "indexed" calls (getProgramAccounts, getTokenAccountsByOwner).
const isIndexedRefusal = (error: unknown) =>
  /403|forbidden|personal token|not allowed|disabled/i.test(
    error instanceof Error ? error.message : String(error),
  );

function pair(p: DammV2PositionClassification, amounts: { tokenA: string; tokenB: string }) {
  return [
    `${escapeHtml(tokenAmount(amounts.tokenA, p.tokenA.decimals))} ${explorerLink(p.tokenA.mint)}`,
    `${escapeHtml(tokenAmount(amounts.tokenB, p.tokenB.decimals))} ${explorerLink(p.tokenB.mint)}`,
  ].join("<br>");
}

function describeLiquidity(p: DammV2PositionClassification): string {
  const { total, unlocked, vested, permanentlyLocked } = p.liquidity;
  const parts = [
    [unlocked, "unlocked"],
    [vested, "vesting"],
    [permanentlyLocked, "permanently locked"],
  ] as const;
  return (
    parts
      .filter(([part]) => BigInt(part) > 0n)
      .map(([part, label]) => `${share(part, total)} ${label}`)
      .join(", ") || "Empty"
  );
}

function describeVesting(p: DammV2PositionClassification, accountsSkipped: boolean): string {
  if (p.vesting.length === 0) {
    return BigInt(p.liquidity.vested) > 0n && accountsSkipped
      ? "Schedule not loaded (this RPC does not allow the lookup)"
      : "None";
  }
  const available = p.vesting.reduce((sum, v) => sum + BigInt(v.availableToRelease ?? "0"), 0n);
  const done = p.vesting.filter((v) => v.complete).length;
  const count = `${p.vesting.length} schedule${p.vesting.length > 1 ? "s" : ""}, ${done} complete`;
  return `${count} · ${share(available.toString(), p.liquidity.total)} of the position can be released now`;
}

function renderPosition(p: DammV2PositionClassification, accountsSkipped: boolean): string {
  const poolLink = `<a class="mono" href="?pool=${escapeHtml(p.pool)}">${escapeHtml(shortAddress(p.pool))}</a>`;
  // Reward decimals are only known when the reward is one of the pool tokens.
  const rewardDecimals = (mint: string) =>
    mint === p.tokenA.mint ? p.tokenA.decimals : mint === p.tokenB.mint ? p.tokenB.decimals : null;
  const rewards = p.rewards.length
    ? p.rewards
        .map((r) =>
          r.pending === null
            ? `— ${explorerLink(r.mint)}`
            : `${escapeHtml(tokenAmount(r.pending, rewardDecimals(r.mint)))} ${explorerLink(r.mint)}`,
        )
        .join("<br>")
    : "None";
  const poolShare =
    p.liquidity.poolSharePercent === null ? "—" : `${p.liquidity.poolSharePercent}%`;
  const delegates = p.delegatePermissions.length
    ? escapeHtml(p.delegatePermissions.join(", "))
    : "None";
  return `
    <div class="card">
      <h2>Position ${explorerLink(p.address)} <span class="meta">in pool ${poolLink}</span></h2>
      <div class="grid">
        ${kv("Current value", pair(p, p.amounts))}
        ${kv("Unclaimed fees", pair(p, p.unclaimedFees))}
        ${kv("Fees claimed so far", pair(p, p.claimedFees))}
        ${kv("Share of pool", poolShare)}
        ${kv("Liquidity", escapeHtml(describeLiquidity(p)))}
        ${kv("Vesting", escapeHtml(describeVesting(p, accountsSkipped)))}
        ${kv("Pending rewards", rewards)}
        ${kv("Delegates", delegates)}
      </div>
    </div>`;
}

async function readPositions(address: string): Promise<string> {
  const conn = connection();
  const key = new PublicKey(address);
  const info = await conn.getAccountInfo(key);
  if (info?.owner.toBase58() === DLMM_PRO_PROGRAM) {
    return renderDlmmPosition(await fetchDlmmPosition(conn, key)) + VALUE_NOTE;
  }
  const isPosition = info?.owner.toBase58() === DAMM_V2_PROGRAM;

  // Vesting accounts need getProgramAccounts; fall back without them if the RPC refuses.
  const load = async (vestingAccounts: boolean) =>
    isPosition
      ? [await fetchPosition(conn, key, undefined, { vestingAccounts })]
      : await fetchPositionsByOwner(conn, key, undefined, { vestingAccounts });

  let positions: DammV2PositionClassification[];
  let skipped = false;
  try {
    positions = await load(true);
  } catch (error) {
    if (!isIndexedRefusal(error)) throw error;
    try {
      positions = await load(false);
      skipped = true;
    } catch (retryError) {
      if (isIndexedRefusal(retryError) && !isPosition) {
        throw new Error(
          "This RPC does not allow wallet lookups (getTokenAccountsByOwner). Paste a position address instead, or set an RPC with your own key in RPC settings below.",
          { cause: retryError },
        );
      }
      throw retryError;
    }
  }

  // A wallet can also hold DLMM Pro positions (same NFT lookup, so the RPC already allowed it).
  const dlmm: DlmmProPositionClassification[] = isPosition
    ? []
    : await fetchDlmmPositionsByOwner(conn, key);

  if (positions.length === 0 && dlmm.length === 0) {
    return `<p class="meta">No DAMM v2 or DLMM Pro positions held by this wallet.</p>`;
  }
  const count = positions.length + dlmm.length;
  const header = isPosition
    ? ""
    : `<p class="meta">${count} position${count > 1 ? "s" : ""}, largest first within each protocol.</p>`;
  return (
    header +
    positions.map((p) => renderPosition(p, skipped)).join("") +
    dlmm.map(renderDlmmPosition).join("") +
    VALUE_NOTE
  );
}

const VALUE_NOTE = `<p class="meta">Value is what the liquidity is worth at the current pool price. Amounts are rounded down.</p>`;

const positionsForm = $<HTMLFormElement>("positions-form");
positionsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const out = $("positions-out");
  const address = $<HTMLInputElement>("positions-input").value.trim();
  if (!address) return;
  void withBusy(positionsForm, async () => {
    out.innerHTML = `<p class="meta">Reading positions…</p>`;
    try {
      out.innerHTML = await readPositions(address);
    } catch (error) {
      showError(out, error);
    }
  });
});

// --- Token ---------------------------------------------------------------

const STATUS: Record<DammV2TokenCompatibility["status"], [string, string]> = {
  supported: ["ok", "Supported"],
  "supported-with-token-badge": ["ok", "Supported (token badge exists)"],
  "requires-token-badge": ["warn", "Needs a token badge"],
  unsupported: ["bad", "Not supported"],
};

function renderToken(t: DammV2TokenCompatibility): string {
  const [tone, label] = STATUS[t.status];
  const extensions = t.extensions.length
    ? t.extensions
        .map((e) => `${escapeHtml(e.name)}${e.allowedWithoutBadge ? "" : " (needs badge)"}`)
        .join(", ")
    : "None";
  const fee = t.transferFee
    ? `${percent(t.transferFee.activeBps)} of every transfer is withheld`
    : "None";
  return `
    <div class="card">
      <h2><span class="pill ${tone}">${label}</span> <span class="meta">in DAMM v2</span></h2>
      <ul class="reasons">${t.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>
    </div>
    <div class="card"><div class="grid">
      ${kv("Token program", escapeHtml(t.tokenProgram))}
      ${kv("Extensions", extensions)}
      ${kv("Transfer fee", escapeHtml(fee))}
      ${kv("Freeze authority", t.freezeAuthority ? `${explorerLink(t.freezeAuthority)} (can freeze accounts)` : "None")}
      ${kv("Mint authority", t.mintAuthority ? explorerLink(t.mintAuthority) : "None")}
      ${kv("DAMM v2 token badge", `${explorerLink(t.tokenBadge.address)} · ${t.tokenBadge.exists ? "exists" : "not created"}`)}
    </div></div>`;
}

const tokenForm = $<HTMLFormElement>("token-form");
tokenForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const out = $("token-out");
  const mint = $<HTMLInputElement>("token-input").value.trim();
  if (!mint) return;
  void withBusy(tokenForm, async () => {
    out.innerHTML = `<p class="meta">Checking token…</p>`;
    try {
      const [damm, dlmm] = await Promise.all([
        fetchTokenCompatibility(connection(), mint),
        fetchDlmmToken(connection(), mint),
      ]);
      out.innerHTML = renderToken(damm) + renderDlmmToken(dlmm);
    } catch (error) {
      showError(out, error);
    }
  });
});

// --- Presets -------------------------------------------------------------

type PresetProtocol = "damm-v2" | "dlmm-pro";

/** One preset row, the same shape for both protocols. */
interface PresetRow {
  address: string;
  index: string;
  feeSchedule: FeeSchedule;
  startBps: number | null;
  endBps: number | null;
  /** Readable fee token. */
  collect: string;
  dynamicFee: boolean;
  tickSpacing: number | null;
  liquidityMining: boolean | null;
}

interface PresetFile<T> {
  generatedAt: string;
  count: number;
  presets: T[];
}

interface DammPresetJson {
  address: string;
  index: string;
  feeSchedule: FeeSchedule;
  startBps: number | null;
  endBps: number | null;
  collectMode: CollectFeeModeKind;
  compoundingFeeBps: number | null;
  dynamicFee: boolean;
}

interface DlmmPresetJson {
  address: string;
  index: string;
  feeSchedule: FeeSchedule;
  startBps: number | null;
  endBps: number | null;
  collectMode: "output-token" | "only-token-b" | "unknown";
  dynamicFee: boolean;
  tickSpacing: number;
  liquidityMining: boolean;
}

const DLMM_COLLECT: Record<DlmmPresetJson["collectMode"], string> = {
  "output-token": "Output token",
  "only-token-b": "Token B only",
  unknown: "Unknown",
};

const presetCache = new Map<PresetProtocol, { rows: PresetRow[]; generatedAt: string }>();
let presets: PresetRow[] | null = null;

const FILTERS = ["f-schedule", "f-collect", "f-start", "f-end", "f-tick"] as const;

async function readPresetFile(protocol: PresetProtocol) {
  const cached = presetCache.get(protocol);
  if (cached) return cached;
  const file = protocol === "damm-v2" ? "presets.json" : "dlmm-pro-presets.json";
  const response = await fetch(`${import.meta.env.BASE_URL}${file}`);
  if (!response.ok) throw new Error(`Could not load presets (${response.status})`);
  let rows: PresetRow[];
  let generatedAt: string;
  if (protocol === "damm-v2") {
    const data = (await response.json()) as PresetFile<DammPresetJson>;
    generatedAt = data.generatedAt;
    rows = data.presets.map((p) => ({
      address: p.address,
      index: p.index,
      feeSchedule: p.feeSchedule,
      startBps: p.startBps,
      endBps: p.endBps,
      collect:
        COLLECT_LABEL[p.collectMode] +
        (p.compoundingFeeBps !== null ? ` (${percent(p.compoundingFeeBps)} reinvested)` : ""),
      dynamicFee: p.dynamicFee,
      tickSpacing: null,
      liquidityMining: null,
    }));
  } else {
    const data = (await response.json()) as PresetFile<DlmmPresetJson>;
    generatedAt = data.generatedAt;
    rows = data.presets.map((p) => ({
      address: p.address,
      index: p.index,
      feeSchedule: p.feeSchedule,
      startBps: p.startBps,
      endBps: p.endBps,
      collect: DLMM_COLLECT[p.collectMode],
      dynamicFee: p.dynamicFee,
      tickSpacing: p.tickSpacing,
      liquidityMining: p.liquidityMining,
    }));
  }
  const entry = { rows, generatedAt };
  presetCache.set(protocol, entry);
  return entry;
}

function fillSelect(id: string, values: string[], label: (v: string) => string) {
  const select = $<HTMLSelectElement>(id);
  select.length = 1; // keep "All"
  for (const value of values) select.add(new Option(label(value), value));
}

async function loadPresets() {
  const protocol = $<HTMLSelectElement>("f-protocol").value as PresetProtocol;
  const out = $("presets-out");
  out.innerHTML = `<p class="meta">Loading presets…</p>`;
  try {
    const { rows, generatedAt } = await readPresetFile(protocol);
    presets = rows;
    const name = protocol === "damm-v2" ? "DAMM v2" : "DLMM Pro";
    $("presets-meta").textContent =
      `${rows.length} public ${name} presets, read from mainnet on ${new Date(generatedAt).toUTCString()}.`;
    const unique = (pick: (p: PresetRow) => string) => [...new Set(rows.map(pick))];
    const byNumber = (a: string, b: string) => Number(a) - Number(b);
    fillSelect(
      "f-schedule",
      unique((p) => p.feeSchedule),
      (v) => SCHEDULE_LABEL[v as FeeSchedule],
    );
    fillSelect(
      "f-collect",
      unique((p) => p.collect),
      (v) => v,
    );
    fillSelect("f-start", unique((p) => String(p.startBps)).sort(byNumber), (v) =>
      percent(Number(v)),
    );
    fillSelect("f-end", unique((p) => String(p.endBps)).sort(byNumber), (v) => percent(Number(v)));
    fillSelect("f-tick", unique((p) => String(p.tickSpacing)).sort(byNumber), (v) => v);
    $("f-tick-label").hidden = protocol !== "dlmm-pro";
    renderPresets();
  } catch (error) {
    showError(out, error);
  }
}

$<HTMLSelectElement>("f-protocol").addEventListener("change", () => void loadPresets());
for (const id of FILTERS) $<HTMLSelectElement>(id).addEventListener("change", renderPresets);

function renderPresets() {
  if (!presets) return;
  const [schedule, collect, start, end, tick] = FILTERS.map((id) => $<HTMLSelectElement>(id).value);
  const rows = presets.filter(
    (p) =>
      (!schedule || p.feeSchedule === schedule) &&
      (!collect || p.collect === collect) &&
      (!start || String(p.startBps) === start) &&
      (!end || String(p.endBps) === end) &&
      (!tick || String(p.tickSpacing) === tick),
  );
  const dlmm = presets.some((p) => p.tickSpacing !== null);
  const shown = rows.slice(0, 1000);
  $("presets-out").innerHTML = `
    <p class="meta">${rows.length} matching${rows.length > shown.length ? `, showing the first ${shown.length}. Use the filters to narrow down.` : ""}</p>
    <div class="table-wrap"><table>
      <tr><th>#</th><th>Config</th><th>Fee schedule</th><th>Start → end</th><th>Fees collected</th><th>Dynamic fee</th>${dlmm ? "<th>Tick spacing</th><th>Rewards</th>" : ""}</tr>
      ${shown
        .map(
          (p) => `<tr>
            <td>${escapeHtml(p.index)}</td>
            <td>${explorerLink(p.address)}</td>
            <td>${escapeHtml(SCHEDULE_LABEL[p.feeSchedule])}</td>
            <td>${percent(p.startBps)} → ${percent(p.endBps)}</td>
            <td>${escapeHtml(p.collect)}</td>
            <td>${p.dynamicFee ? "On" : "Off"}</td>
            ${dlmm ? `<td>${p.tickSpacing}</td><td>${p.liquidityMining ? "Yes" : "No"}</td>` : ""}
          </tr>`,
        )
        .join("")}
    </table></div>`;
}

// Deep link: ?pool=<address>, ?token=<mint> or ?positions=<wallet or position>
const params = new URLSearchParams(location.search);
const poolParam = params.get("pool");
const tokenParam = params.get("token");
const positionsParam = params.get("positions");
if (positionsParam) {
  showTab("positions");
  $<HTMLInputElement>("positions-input").value = positionsParam;
  positionsForm.requestSubmit();
} else if (tokenParam) {
  showTab("token");
  $<HTMLInputElement>("token-input").value = tokenParam;
  tokenForm.requestSubmit();
} else if (poolParam) {
  $<HTMLInputElement>("pool-input").value = poolParam;
  poolForm.requestSubmit();
}
