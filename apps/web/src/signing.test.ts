import { ORDER_FLAGS, orderFlagsValid } from "@gothamdex/sdk";
import { concat, type Hex, numberToHex, slice } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { PLACEHOLDER_VAULT, VAULT } from "./deployments";
import { check, PROBLEM_TEXT, sampleOrder, sampleTypedData } from "./signing";
import { config } from "./wagmi";

const wallet = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());

describe("the sample order", () => {
  it("can never be traded", () => {
    const order = sampleOrder(wallet.address, 7n);
    // Expired long ago.
    expect(order.deadline).toBeLessThan(BigInt(Math.floor(Date.now() / 1000)) - 1_000_000_000n);
    expect(order.account).toBe(wallet.address);
    expect(order.signer).toBe(wallet.address);
    expect(order.flags).toBe(ORDER_FLAGS.POST_ONLY);
    expect(orderFlagsValid(order.flags)).toBe(true);
  });

  it("is signed against no real contract", () => {
    for (const chain of config.chains) {
      const typed = sampleTypedData(chain.id, wallet.address, 7n);
      expect(typed.domain.verifyingContract).toBe(PLACEHOLDER_VAULT);
      expect(typed.domain.chainId).toBe(chain.id);
      expect(typed.primaryType).toBe("Order");
    }
    // A precompile address: nothing can be deployed there.
    expect(BigInt(PLACEHOLDER_VAULT)).toBe(1n);
    expect(Object.values(VAULT)).not.toContain(PLACEHOLDER_VAULT);
  });
});

describe("check", () => {
  const typed = sampleTypedData(11155111, wallet.address, 7n);

  it("accepts the wallet's own signature", async () => {
    const signature = await wallet.signTypedData(typed);
    expect(await check(typed, signature, wallet.address)).toEqual({
      signature,
      problem: undefined,
    });
  });

  it("rewrites the 0 or 1 form of the last byte", async () => {
    const signature = await wallet.signTypedData(typed);
    const v = Number(slice(signature, 64));
    const short = concat([slice(signature, 0, 64), numberToHex(v - 27, { size: 1 })]);
    expect(await check(typed, short, wallet.address)).toEqual({ signature, problem: undefined });
  });

  it("refuses a signature by another key, for another message or of another shape", async () => {
    const signature = await wallet.signTypedData(typed);
    expect((await check(typed, signature, stranger.address)).problem).toBe("wrong-signer");
    expect((await check(typed, await stranger.signTypedData(typed), wallet.address)).problem).toBe(
      "wrong-signer",
    );

    const otherChain = sampleTypedData(31337, wallet.address, 7n);
    expect((await check(otherChain, signature, wallet.address)).problem).toBe("wrong-signer");
    const otherNonce = sampleTypedData(11155111, wallet.address, 8n);
    expect((await check(otherNonce, signature, wallet.address)).problem).toBe("wrong-signer");

    // What a contract wallet returns is longer than 65 bytes.
    const long = concat([signature, signature]) as Hex;
    expect((await check(typed, long, wallet.address)).problem).toBe("length");
  });

  it("has a text for every problem", () => {
    for (const text of Object.values(PROBLEM_TEXT)) expect(text.length).toBeGreaterThan(20);
  });
});
