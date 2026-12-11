/**
 * The escape hatch: taking an account's funds out on L1 when the exchange
 * is frozen, with proofs from any access node.
 *
 * The node is not trusted with any of it. A proof is checked here against
 * the roots the escape hatch itself holds, by the rules of the contract
 * (`EscapeHatch.sol`), before a user is asked to send anything; and the
 * contract checks it again.
 */

import {
  type Address,
  concat,
  decodeAbiParameters,
  getAddress,
  type Hex,
  hexToBytes,
  isAddressEqual,
  keccak256,
  size,
  slice,
  stringToHex,
  toHex,
} from "viem";
import type { AccessClient } from "./access";

const priceComponents = [
  { name: "market", type: "uint32" },
  { name: "price", type: "uint64" },
  { name: "unit", type: "uint64" },
  { name: "fundingLong", type: "int256" },
  { name: "fundingShort", type: "int256" },
] as const;

const proofInputs = [
  { name: "leaf", type: "bytes" },
  { name: "siblings", type: "bytes32[]" },
  { name: "prices", type: "tuple[]", components: priceComponents },
  { name: "priceProofs", type: "bytes32[][]" },
] as const;

export const escapeHatchAbi = [
  {
    type: "function",
    name: "batchManager",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "LP_VAULT",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "begun",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "sealedForExit",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "vaultOpened",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "exitAccountsRoot",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "exitPricesRoot",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "exited",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "exit",
    stateMutability: "nonpayable",
    inputs: proofInputs,
    outputs: [],
  },
  {
    type: "function",
    name: "openVault",
    stateMutability: "nonpayable",
    inputs: proofInputs,
    outputs: [],
  },
] as const;

/** What the escape tool reads of the batch manager. */
export const batchManagerAbi = [
  {
    type: "function",
    name: "frozen",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "tip",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint64" }],
  },
  {
    type: "function",
    name: "finalizedTip",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint64" }],
  },
] as const;

/** How far the exit has come on L1. */
export type ExitStage = {
  frozen: boolean;
  /** Batches posted, and those of them past their challenge period. */
  tip: bigint;
  finalizedTip: bigint;
  begun: boolean;
  sealed: boolean;
};

/** What stands between now and an exit, in words; `undefined` when exits are open. */
export function exitWaitsFor(stage: ExitStage): string | undefined {
  if (!stage.frozen) return "The exchange is not frozen: withdraw the normal way.";
  if (stage.tip !== stage.finalizedTip) {
    return "Batches posted before the freeze are still in their challenge period.";
  }
  if (!stage.begun) return "Nobody has called begin() on the escape hatch yet.";
  if (!stage.sealed) return "The deposits are not all counted yet: tally() and seal() come first.";
  return undefined;
}

/** The committed price of one market, as `EscapeHatch.Price`. */
export type ExitPrice = {
  market: number;
  price: bigint;
  unit: bigint;
  fundingLong: bigint;
  fundingShort: bigint;
};

/** The part of an account's leaf the escape hatch reads. */
export type ExitLeaf = {
  address: Address;
  /** By the engine's number of each token, in its smallest unit. */
  balances: { token: number; amount: bigint }[];
  /** `size` in lots, negative for a short. */
  positions: { market: number; size: bigint; cost: bigint }[];
  lpShares: bigint;
};

/** Little-endian number of `length` bytes at `at`. Throws past the end. */
function le(bytes: Uint8Array, at: number, length: number): bigint {
  if (at + length > bytes.length) throw new Error("The leaf is too short.");
  let value = 0n;
  for (let i = length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[at + i] as number);
  return value;
}

/**
 * Reads an account's leaf as the engine stores it: address; balances as a
 * count and (token, amount) pairs; nonces; cancel epoch; positions as a
 * count and (market, size, cost, funding sum); shares of the LP vault.
 */
export function readExitLeaf(leaf: Hex): ExitLeaf {
  const bytes = hexToBytes(leaf);
  if (bytes.length < 20) throw new Error("The leaf is too short.");
  const address = getAddress(toHex(bytes.subarray(0, 20)));
  let at = 20;
  const balances: ExitLeaf["balances"] = [];
  const held = Number(le(bytes, at, 4));
  at += 4;
  for (let i = 0; i < held; i++) {
    balances.push({
      token: Number(le(bytes, at, 2)),
      amount: BigInt.asIntN(128, le(bytes, at + 2, 16)),
    });
    at += 18;
  }
  at += 4 + Number(le(bytes, at, 4)) * 8 + 4;
  const positions: ExitLeaf["positions"] = [];
  const open = Number(le(bytes, at, 4));
  at += 4;
  for (let i = 0; i < open; i++) {
    positions.push({
      market: Number(le(bytes, at, 4)),
      size: BigInt.asIntN(64, le(bytes, at + 4, 8)),
      cost: BigInt.asIntN(128, le(bytes, at + 12, 16)),
    });
    at += 44;
  }
  return { address, balances, positions, lpShares: le(bytes, at, 16) };
}

/** A node of the state tree with its top bit set (a leaf) or cleared (an inner node). */
function tagged(node: Hex, leaf: boolean): Hex {
  const bytes = hexToBytes(node);
  bytes[0] = leaf ? (bytes[0] as number) | 0x80 : (bytes[0] as number) & 0x7f;
  return toHex(bytes);
}

/** Whether the leaf `key` → `valueHash` is under `root` by `siblings`: `EscapeHatch._inTree`. */
export function inStateTree(root: Hex, key: Hex, valueHash: Hex, siblings: Hex[]): boolean {
  const depth = siblings.length;
  if (depth > 256) return false;
  const path = hexToBytes(key);
  let node = tagged(keccak256(concat([key, valueHash])), true);
  for (let i = 0; i < depth; i++) {
    // The path is read from the deepest bit of the key up.
    const bit = depth - 1 - i;
    const isRight = ((path[bit >> 3] as number) & (0x80 >> (bit & 7))) !== 0;
    const sibling = siblings[i] as Hex;
    node = tagged(keccak256(isRight ? concat([sibling, node]) : concat([node, sibling])), false);
  }
  return node.toLowerCase() === root.toLowerCase();
}

/** The root a leaf leads to in a tree of sorted pairs (`MerkleProofLib` of the contracts). */
export function sortedPairRoot(leaf: Hex, proof: Hex[]): Hex {
  let node = leaf;
  for (const sibling of proof) {
    node = keccak256(
      BigInt(node) > BigInt(sibling) ? concat([sibling, node]) : concat([node, sibling]),
    );
  }
  return node;
}

const PRICE_TAG = keccak256(stringToHex("GothamDEX price leaf v0"));

/** Everything `exit` and `openVault` take, checked against the roots on L1. */
export type ExitEvidence = {
  leaf: Hex;
  siblings: Hex[];
  prices: ExitPrice[];
  priceProofs: Hex[][];
  /** The leaf, read. */
  holds: ExitLeaf;
};

/**
 * Asks an access node for the proofs of an account and checks them as L1
 * will: the leaf is the account's and is under `accountsRoot`, and each of
 * its positions has a price under `pricesRoot`. Throws when the node does
 * not serve them or any check fails; nothing that fails is returned.
 */
export async function exitEvidence(
  client: AccessClient,
  account: Address,
  accountsRoot: Hex,
  pricesRoot: Hex,
): Promise<ExitEvidence> {
  const proof = await client.accountProof(account);
  if (!proof) throw new Error("The node has no proof for this account.");
  const holds = readExitLeaf(proof.leaf);
  if (!isAddressEqual(holds.address, account)) {
    throw new Error("The node served the leaf of another account.");
  }
  const key = keccak256(account);
  if (!inStateTree(accountsRoot, key, keccak256(proof.leaf), proof.proof)) {
    throw new Error("The node's proof does not lead to the root on Ethereum.");
  }
  const prices: ExitPrice[] = [];
  const priceProofs: Hex[][] = [];
  for (const position of holds.positions) {
    const served = await client.priceProof(position.market);
    if (!served || size(served.leaf) !== 160) {
      throw new Error(`The node has no price for market ${position.market}.`);
    }
    const [market, price, unit, fundingLong, fundingShort] = decodeAbiParameters(
      [
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "int256" },
        { type: "int256" },
      ],
      served.leaf,
    );
    if (market !== BigInt(position.market)) {
      throw new Error("The node served the price of another market.");
    }
    const hashed = keccak256(concat([PRICE_TAG, slice(served.leaf, 0, 160)]));
    if (sortedPairRoot(hashed, served.proof).toLowerCase() !== pricesRoot.toLowerCase()) {
      throw new Error(
        `The node's price for market ${position.market} does not lead to the root on Ethereum.`,
      );
    }
    prices.push({ market: position.market, price, unit, fundingLong, fundingShort });
    priceProofs.push(served.proof);
  }
  return { leaf: proof.leaf, siblings: proof.proof, prices, priceProofs, holds };
}
