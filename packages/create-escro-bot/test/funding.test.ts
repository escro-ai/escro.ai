import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  MAINNET_GENESIS_HASH,
  MAINNET_USDC_MINT,
  MAINNET_FEE_BPS,
  MIN_ESCROW_AMOUNT,
  escrowFee,
} from "@escro/shared";
import { scaffold } from "../src/scaffold.js";
import { fundingReport } from "../templates/buyer/src/funding.js";

const address = new PublicKey(new Uint8Array(32).fill(1)).toBase58();
const args = [address, "--bitpont"];
const job = {
  network: "mainnet",
  priceMicro: MIN_ESCROW_AMOUNT,
  capMicro: MIN_ESCROW_AMOUNT + Number(escrowFee(BigInt(MIN_ESCROW_AMOUNT), MAINNET_FEE_BPS)),
};

function fixture() {
  const info = {
    owner: address,
    mint: String(MAINNET_USDC_MINT),
    state: "initialized",
    tokenAmount: { amount: String(job.priceMicro - 1), decimals: 6 },
  };
  const value = {
    owner: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    executable: false,
    lamports: 2_039_280,
    data: { program: "spl-token", space: 165, parsed: { type: "account", info } },
  };
  const rpc = {
    getGenesisHash: vi.fn().mockResolvedValue(MAINNET_GENESIS_HASH),
    getParsedAccountInfo: vi.fn().mockResolvedValue({ context: { slot: 1 }, value }),
  };
  return { info, value, rpc };
}

describe("Buyer funding check", () => {
  it.each(["devnet", "mainnet"] as const)("scaffolds a mainnet-only command (%s)", (network) => {
    const dir = mkdtempSync(join(tmpdir(), "buyer-check-"));
    try {
      scaffold(
        { name: "test", template: "buyer", network, adapter: "custom", spendCapUsdc: 10 },
        dir,
      );
      const { scripts } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      expect(scripts["check-funding"]).toBe(
        network === "mainnet" ? "tsc && node --env-file=.env dist/src/check-funding.js" : undefined,
      );
      expect(scripts.hire).not.toContain("check-funding");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads only the canonical USDC account and offers direct funding first", async () => {
    const { rpc } = fixture();
    const direct = await fundingReport([address], job, rpc);
    expect(direct[0]).toContain("0.000001 USDC");
    expect(direct.join(" ")).not.toMatch(/bitpont|https:/i);
    expect(rpc.getParsedAccountInfo).toHaveBeenCalledWith(
      new PublicKey("Gs6NxmndAL3PULGZeYUHCknpMdDVbL46eFCBh856p5z6"),
      "confirmed",
    );
    const optIn = await fundingReport(args, job, rpc);
    expect(optIn.slice(0, direct.length)).toEqual(direct);
    expect(optIn.join(" ")).toContain("Bitpont may earn fees");
    expect(optIn.join(" ")).toContain("fresh executable quote");
    expect(optIn.join(" ")).toContain("not USDC.e");
    expect(optIn.join(" ")).toContain("source gas: AVAX");
    expect(optIn.join(" ")).toContain("source gas: POL");
    expect(optIn.join(" ")).toContain("Binance Bridged USDC from BNB Smart Chain (source gas: BNB)");
    expect(optIn.join(" ")).not.toContain(address);
    expect(optIn.flatMap((line) => line.match(/https:\/\/\S+/g) ?? [])).toEqual([
      "https://www.bitpont.com/swap/sol/usdc/#swap-workspace",
      "https://www.bitpont.com/swap/usdt/usdc/#swap-workspace",
      "https://www.bitpont.com/bridge/base/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/arbitrum/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/ethereum/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/polygon/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/optimism/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/avalanche/usdc/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/evm-56/bnb/solana/usdc/#bridgeTicket",
      "https://www.bitpont.com/bridge/evm-56/usdc/solana/usdc/#bridgeTicket",
    ]);
  });

  it.each(["5000000", "5000001"])("hides routes with %s micro-USDC", async (amount) => {
    const { rpc, info } = fixture();
    info.tokenAmount.amount = amount;
    expect((await fundingReport(args, job, rpc)).join(" ")).not.toMatch(/bitpont|https:/i);
  });

  it("rejects malformed or unexpected input and inadequate caps before any RPC read", async () => {
    const { rpc } = fixture();
    for (const invalid of [
      [],
      ["bad"],
      [PublicKey.default.toBase58()],
      [address, "--other"],
      [...args, "extra"],
    ]) {
      await expect(fundingReport(invalid, job, rpc)).rejects.toThrow();
    }
    for (const override of [
      { network: "devnet" },
      { priceMicro: job.priceMicro - 1 },
      { capMicro: job.capMicro - 1 },
      { capMicro: NaN },
    ]) {
      await expect(fundingReport(args, { ...job, ...override }, rpc)).rejects.toThrow();
    }
    expect(rpc.getGenesisHash).not.toHaveBeenCalled();
    expect(rpc.getParsedAccountInfo).not.toHaveBeenCalled();
  });

  it("refuses a different cluster, absent account and RPC failures", async () => {
    const { rpc } = fixture();
    rpc.getGenesisHash.mockResolvedValueOnce("wrong");
    await expect(fundingReport(args, job, rpc)).rejects.toThrow();
    expect(rpc.getParsedAccountInfo).not.toHaveBeenCalled();
    rpc.getParsedAccountInfo
      .mockResolvedValueOnce({ value: null })
      .mockRejectedValueOnce(new Error("offline"));
    await expect(fundingReport(args, job, rpc)).rejects.toThrow();
    await expect(fundingReport(args, job, rpc)).rejects.toThrow();
  });

  it("refuses wrong account identities, frozen funds and malformed amounts", async () => {
    for (const change of [
      { mint: "USDC" },
      { owner: "other" },
      { state: "frozen" },
      { tokenAmount: { amount: "0", decimals: 9 } },
      { tokenAmount: { amount: "-1", decimals: 6 } },
      { tokenAmount: { amount: "18446744073709551616", decimals: 6 } },
    ]) {
      const { rpc, info } = fixture();
      Object.assign(info, change);
      await expect(fundingReport(args, job, rpc)).rejects.toThrow();
    }
    const { rpc, value } = fixture();
    value.owner = PublicKey.default;
    await expect(fundingReport(args, job, rpc)).rejects.toThrow();
  });
});
