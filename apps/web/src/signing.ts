import {
  normalizeSignature,
  ORDER_FLAGS,
  type Order,
  orderTypedData,
  type SignatureProblem,
  signatureProblem,
} from "@gothamdex/sdk";
import type { Address, Hex } from "viem";
import { PLACEHOLDER_VAULT } from "./deployments";

/** What the wallet is shown and asked to sign. */
export type OrderTypedData = ReturnType<typeof orderTypedData>;

/**
 * An order for trying the signing path. No node accepts it: its deadline
 * passed in 1970, and it is signed against `PLACEHOLDER_VAULT`.
 */
export function sampleOrder(account: Address, nonce: bigint): Order {
  return {
    account,
    signer: account,
    market: 1,
    isBuy: true,
    price: 1n,
    qty: 1n,
    flags: ORDER_FLAGS.POST_ONLY,
    nonce,
    epoch: 0,
    deadline: 1n,
  };
}

export function sampleTypedData(chainId: number, account: Address, nonce: bigint): OrderTypedData {
  return orderTypedData(chainId, PLACEHOLDER_VAULT, sampleOrder(account, nonce));
}

/** A signature in the form the node takes, and why the node would refuse it, if it would. */
export type Checked = { signature: Hex; problem: SignatureProblem | undefined };

/** Puts what a wallet returned into the form of the node and checks it by the node's rules. */
export async function check(typed: OrderTypedData, raw: Hex, account: Address): Promise<Checked> {
  const signature = normalizeSignature(raw);
  return { signature, problem: await signatureProblem(typed, signature, account) };
}

/** What to tell the user about a refused signature. */
export const PROBLEM_TEXT: Record<SignatureProblem, string> = {
  length: "The wallet returned something that is not a 65-byte signature.",
  v: "The wallet returned a signature in a form the exchange does not take.",
  "high-s": "The wallet returned a signature in a form the exchange does not take.",
  "wrong-signer":
    "The signature is not by the connected account. Contract wallets cannot sign orders yet.",
};
