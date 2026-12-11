/**
 * The contracts on L1 an app calls directly: the Vault for deposits and
 * for withdrawals against a proof, and the registry of access nodes.
 */

import type { Address, Hex } from "viem";
import type { AccessProof, GrantedWithdrawal } from "./access";

export const vaultAbi = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "batchId", type: "uint64" },
      {
        name: "w",
        type: "tuple",
        components: [
          { name: "index", type: "uint64" },
          { name: "account", type: "address" },
          { name: "to", type: "address" },
          { name: "token", type: "address" },
          { name: "amount", type: "uint128" },
        ],
      },
      { name: "proof", type: "bytes32[]" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "isWithdrawn",
    stateMutability: "view",
    inputs: [{ name: "index", type: "uint64" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "tokenAllowed",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "pausedUntil",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint64" }],
  },
] as const;

/** The faucet of the test tokens of a testnet. */
export const faucetAbi = [
  {
    type: "function",
    name: "amountOf",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "nextClaimAt",
    stateMutability: "view",
    inputs: [
      { name: "token", type: "address" },
      { name: "wallet", type: "address" },
    ],
    outputs: [{ name: "", type: "uint64" }],
  },
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [{ name: "token", type: "address" }],
    outputs: [],
  },
  { type: "error", name: "NotOffered", inputs: [] },
  { type: "error", name: "TooSoon", inputs: [{ name: "nextAt", type: "uint64" }] },
] as const;

export const accessNodeRegistryAbi = [
  {
    type: "function",
    name: "count",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "list",
    stateMutability: "view",
    inputs: [
      { name: "from", type: "uint256" },
      { name: "limit", type: "uint256" },
    ],
    outputs: [
      { name: "operators", type: "address[]" },
      {
        name: "nodes",
        type: "tuple[]",
        components: [
          { name: "pubkey", type: "bytes32" },
          { name: "registeredAt", type: "uint64" },
          { name: "discovery", type: "string" },
        ],
      },
    ],
  },
] as const;

/**
 * The arguments of `Vault.withdraw` for a withdrawal an access node listed
 * and proved. The node is not trusted: the contract checks the proof, and
 * pays the address the account signed for.
 */
export function withdrawArgs(
  account: Address,
  granted: GrantedWithdrawal,
  proof: AccessProof,
): readonly [
  bigint,
  { index: bigint; account: Address; to: Address; token: Address; amount: bigint },
  readonly Hex[],
] {
  return [
    granted.batchId,
    {
      index: granted.index,
      account,
      to: granted.to,
      token: granted.token,
      amount: granted.amount,
    },
    proof.proof,
  ];
}
