import { readFileSync } from "node:fs";
import { ACCESS_REGISTRY_PROGRAM_ID, deriveTokenBadge } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, type Connection } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  checkTokenCompatibility,
  fetchTokenCompatibility,
  type DlmmProTokenCompatibility,
} from "../src/index.js";

interface Fixture {
  name: string;
  address: string;
  owner: string;
  data: string;
  tokenBadgeExists: boolean;
}

// Real mainnet mints used in DLMM Pro pools. See test/fixtures/README.md.
const { mints, epoch } = JSON.parse(
  readFileSync(new URL("./fixtures/mints.json", import.meta.url), "utf8"),
) as { mints: Fixture[]; epoch: number };

function fixture(name: string): Fixture {
  const found = mints.find((m) => m.name === name);
  if (!found) throw new Error(`Missing fixture: ${name}`);
  return found;
}

const account = (f: Fixture) => ({
  owner: new PublicKey(f.owner),
  data: Buffer.from(f.data, "base64"),
});

function check(name: string, badge: boolean | undefined = fixture(name).tokenBadgeExists) {
  const f = fixture(name);
  return checkTokenCompatibility(f.address, account(f), {
    ...(badge === undefined ? {} : { tokenBadgeExists: badge }),
    epoch,
  });
}

describe("checkTokenCompatibility", () => {
  it("accepts SOL and USDC for every use", () => {
    for (const name of ["sol", "usdc"]) {
      const t = check(name);
      expect(t).toMatchObject({
        protocol: "meteora-dlmm-pro",
        tokenProgram: "spl-token",
        status: "supported",
        feeTokenForOnlyTokenB: true,
        creatorRewardMint: true,
      });
    }
    // USDC has a freeze authority, which the reward rule skips for SOL and USDC.
    expect(check("usdc").freezeAuthority).not.toBeNull();
  });

  it("accepts Token-2022 metadata and transfer fee mints without a badge", () => {
    expect(check("token2022-metadata").status).toBe("supported");
    const fee = check("token2022-transfer-fee");
    expect(fee.status).toBe("supported");
    expect(fee.transferFee).not.toBeNull();
    expect(fee.extensions.every((e) => e.allowedWithoutBadge)).toBe(true);
  });

  it("needs a badge for other extensions", () => {
    const badged = check("token2022-badged");
    expect(badged.status).toBe("supported-with-token-badge");
    expect(badged.extensions.filter((e) => !e.allowedWithoutBadge).map((e) => e.name)).toEqual([
      "PermanentDelegate",
      "DefaultAccountState",
      "Pausable",
      "ConfidentialTransferMint",
      "TransferHook",
      "ScaledUiAmount",
    ]);
    const missing = check("token2022-badged", false);
    expect(missing.status).toBe("requires-token-badge");
    expect(missing.reasons).toContain("Extension PermanentDelegate requires a token badge.");
    expect(missing.feeTokenForOnlyTokenB).toBe(false);
    expect(missing.creatorRewardMint).toBe(false);
  });

  it("limits the only-token-b fee token to SOL, USDC and badged mints", () => {
    expect(check("token2022-metadata").feeTokenForOnlyTokenB).toBe(false);
    expect(check("badged-plain").feeTokenForOnlyTokenB).toBe(true);
    expect(check("token2022-metadata", undefined).feeTokenForOnlyTokenB).toBe(false);
  });

  it("rejects creator rewards with a freeze authority unless badged", () => {
    expect(check("spl-freeze-no-badge").status).toBe("supported");
    expect(check("spl-freeze-no-badge").creatorRewardMint).toBe(false);
    expect(check("badged-plain").creatorRewardMint).toBe(true);
    expect(check("token2022-metadata").creatorRewardMint).toBe(true);
  });

  it("reports unknown when the badge was not checked", () => {
    const t = checkTokenCompatibility(
      fixture("spl-freeze-no-badge").address,
      account(fixture("spl-freeze-no-badge")),
    );
    expect(t.tokenBadge.exists).toBeNull();
    expect(t.feeTokenForOnlyTokenB).toBeNull();
    expect(t.creatorRewardMint).toBeNull();
  });

  it("never accepts the Token-2022 native mint", () => {
    const t = check("token2022-native-mint", true);
    expect(t.status).toBe("unsupported");
    expect(t.feeTokenForOnlyTokenB).toBe(false);
  });

  it("derives the badge from Meteora's access registry", () => {
    for (const f of mints) {
      expect(check(f.name).tokenBadge.address).toBe(
        deriveTokenBadge(new PublicKey(f.address)).toBase58(),
      );
    }
  });

  it("rejects accounts of other programs", () => {
    expect(() =>
      checkTokenCompatibility(PublicKey.unique(), {
        owner: PublicKey.default,
        data: new Uint8Array(82),
      }),
    ).toThrow(/not a token program/);
  });
});

describe("fetchTokenCompatibility", () => {
  function connection(badgeOwner: PublicKey | null) {
    const f = fixture("token2022-badged");
    return {
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        expect(keys[1]?.equals(deriveTokenBadge(new PublicKey(f.address)))).toBe(true);
        return [
          { ...account(f), executable: false, lamports: 1 },
          badgeOwner
            ? { owner: badgeOwner, data: Buffer.alloc(72), executable: false, lamports: 1 }
            : null,
        ];
      },
      getEpochInfo: async () => ({ epoch }),
    } as unknown as Connection;
  }

  it("reads the badge from the access registry program", async () => {
    const mint = fixture("token2022-badged").address;
    const withBadge: DlmmProTokenCompatibility = await fetchTokenCompatibility(
      connection(ACCESS_REGISTRY_PROGRAM_ID),
      mint,
    );
    expect(withBadge.status).toBe("supported-with-token-badge");
    expect((await fetchTokenCompatibility(connection(null), mint)).status).toBe(
      "requires-token-badge",
    );
    // An account at that address owned by another program is not a badge.
    expect((await fetchTokenCompatibility(connection(PublicKey.default), mint)).status).toBe(
      "requires-token-badge",
    );
  });
});
