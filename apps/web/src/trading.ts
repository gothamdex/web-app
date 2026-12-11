import {
  type ActionKind,
  type NodeClient,
  normalizeSignature,
  type Receipt,
  signatureProblem,
} from "@gothamdex/sdk";
import type { Address, Hex } from "viem";
import { PROBLEM_TEXT } from "./signing";

/** Typed data of one of the messages, as the SDK builds it. */
type Typed = {
  primaryType: ActionKind;
  message: object;
} & Parameters<typeof signatureProblem>[0];

/**
 * Has the wallet sign a message, checks the signature by the node's rules,
 * sends it and waits until the node has taken it or refused it.
 */
export async function signAndSend(
  client: NodeClient,
  sign: (typed: Typed) => Promise<Hex>,
  typed: Typed,
  account: Address,
): Promise<Receipt> {
  const signature = normalizeSignature(await sign(typed));
  const problem = await signatureProblem(typed, signature, account);
  if (problem) throw new Error(PROBLEM_TEXT[problem]);
  const id = await client.submit(typed.primaryType, typed.message, signature);
  return client.waitForReceipt(id);
}

/** How long an order stays good, in seconds. */
export const ORDER_LIFETIME = { resting: 30 * 24 * 3_600, immediate: 60 } as const;

/** A whole number greater than zero, or `undefined`. */
export function parseCount(text: string): bigint | undefined {
  if (!/^[0-9]+$/.test(text.trim())) return undefined;
  const value = BigInt(text.trim());
  return value > 0n ? value : undefined;
}

/** What to tell the user about a receipt. */
export function receiptText(receipt: Receipt): string {
  switch (receipt.status) {
    case "accepted":
      return "Accepted by the node.";
    case "rejected":
      return `Refused: ${receipt.reason}.`;
    default:
      return "Still waiting for the node.";
  }
}
