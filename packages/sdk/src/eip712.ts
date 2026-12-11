/**
 * EIP-712 messages signed by users.
 *
 * The definitions in `crates/types/src/eip712.rs` of the validator-node
 * repository are normative (`spec/eip712.md`). The table below must stay
 * identical to them: the tests check it against the vectors that repository
 * publishes (`vectors/eip712.json`, a copy).
 */

import {
  type Address,
  type Hex,
  isAddressEqual,
  isHex,
  recoverTypedDataAddress,
  size,
  slice,
  type TypedDataDomain,
} from "viem";

/** EIP-712 domain name. */
export const DOMAIN_NAME = "GothamDEX";
/** EIP-712 domain version. Changes only with a hard fork of the message formats. */
export const DOMAIN_VERSION = "1";

/** Field order is part of the format. */
export const types = {
  Order: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "market", type: "uint32" },
    { name: "isBuy", type: "bool" },
    { name: "price", type: "uint64" },
    { name: "qty", type: "uint64" },
    { name: "flags", type: "uint8" },
    { name: "nonce", type: "uint64" },
    { name: "epoch", type: "uint32" },
    { name: "deadline", type: "uint64" },
  ],
  Cancel: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "nonce", type: "uint64" },
  ],
  CancelAll: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "newEpoch", type: "uint32" },
    { name: "deadline", type: "uint64" },
  ],
  Withdraw: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "token", type: "address" },
    { name: "amount", type: "uint128" },
    { name: "to", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
  SetReferrer: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "referrer", type: "address" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
  SetReferralSplit: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "referrerShareBps", type: "uint16" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
  Stop: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "market", type: "uint32" },
    { name: "isBuy", type: "bool" },
    { name: "triggerPrice", type: "uint64" },
    { name: "triggerAbove", type: "bool" },
    { name: "price", type: "uint64" },
    { name: "qty", type: "uint64" },
    { name: "flags", type: "uint8" },
    { name: "nonce", type: "uint64" },
    { name: "epoch", type: "uint32" },
    { name: "deadline", type: "uint64" },
  ],
  LpDeposit: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "amount", type: "uint128" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
  LpWithdraw: [
    { name: "account", type: "address" },
    { name: "signer", type: "address" },
    { name: "shares", type: "uint128" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

/** The kinds of message a user can sign. */
export type ActionKind = keyof typeof types;

/** Bits of `Order.flags`. */
export const ORDER_FLAGS = {
  /** Reject the order if it would match immediately. */
  POST_ONLY: 1,
  /** The order may only reduce an open position. */
  REDUCE_ONLY: 2,
  /** Immediate-or-cancel: the unfilled remainder is cancelled. */
  IOC: 4,
} as const;

/** Places a limit order on a perp or spot market. */
export type Order = {
  /** The account the order acts on. */
  account: Address;
  /** The key that authorizes it. In the MVP the account itself. */
  signer: Address;
  /** Market id from the on-chain market registry. */
  market: number;
  isBuy: boolean;
  /** Price in ticks of the market. */
  price: bigint;
  /** Quantity in lots of the market. */
  qty: bigint;
  /** Combination of the `ORDER_FLAGS` bits. */
  flags: number;
  /** Unique per account. Also identifies the order for a cancel. */
  nonce: bigint;
  /** Must equal the account's current cancel epoch. */
  epoch: number;
  /** Unix time in seconds after which the order is rejected. */
  deadline: bigint;
};

/** Whether `flags` holds only defined bits in a valid combination. */
export function orderFlagsValid(flags: number): boolean {
  const all = ORDER_FLAGS.POST_ONLY | ORDER_FLAGS.REDUCE_ONLY | ORDER_FLAGS.IOC;
  const postOnlyIoc = ORDER_FLAGS.POST_ONLY | ORDER_FLAGS.IOC;
  return Number.isInteger(flags) && (flags & ~all) === 0 && (flags & postOnlyIoc) !== postOnlyIoc;
}

/**
 * The EIP-712 domain of one deployment. `vault` is the Vault contract:
 * binding the chain and the contract keeps a signature from being replayed
 * on another chain or deployment.
 */
export function domain(chainId: number, vault: Address) {
  return {
    name: DOMAIN_NAME,
    version: DOMAIN_VERSION,
    chainId,
    verifyingContract: vault,
  } as const satisfies TypedDataDomain;
}

/**
 * What a wallet is asked to sign for an order. Pass the result to the
 * `signTypedData` of viem, of wagmi or of an account.
 */
export function orderTypedData(chainId: number, vault: Address, order: Order) {
  if (!orderFlagsValid(order.flags)) throw new Error(`invalid order flags: ${order.flags}`);
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "Order",
    message: order,
  } as const;
}

/** Cancels one order. The nonce is spent even if the order never arrives. */
export type Cancel = {
  account: Address;
  signer: Address;
  /** Nonce of the order. */
  nonce: bigint;
};

/** Cancels every open order of the account by raising its cancel epoch. */
export type CancelAll = {
  account: Address;
  signer: Address;
  /** Must be greater than the account's current cancel epoch. */
  newEpoch: number;
  /** Unix time in seconds after which the message is rejected. */
  deadline: bigint;
};

/** What a wallet is asked to sign to cancel one order. */
export function cancelTypedData(chainId: number, vault: Address, cancel: Cancel) {
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "Cancel",
    message: cancel,
  } as const;
}

/** What a wallet is asked to sign to cancel every open order. */
export function cancelAllTypedData(chainId: number, vault: Address, cancelAll: CancelAll) {
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "CancelAll",
    message: cancelAll,
  } as const;
}

/** A signature as the node takes it: 65 bytes `r ‖ s ‖ v`, `v` 27 or 28, low `s`. */
/**
 * An order that waits for the mark price. It is placed when the mark price
 * is at or above `triggerPrice` (`triggerAbove`), or at or below it. With
 * the reduce-only flag it is a take-profit or a stop-loss.
 */
export type Stop = {
  account: Address;
  signer: Address;
  market: number;
  isBuy: boolean;
  triggerPrice: bigint;
  triggerAbove: boolean;
  /** Limit price of the order that is placed. */
  price: bigint;
  qty: bigint;
  flags: number;
  nonce: bigint;
  epoch: number;
  deadline: bigint;
};

export function stopTypedData(chainId: number, vault: Address, stop: Stop) {
  if (!orderFlagsValid(stop.flags)) throw new Error(`invalid order flags: ${stop.flags}`);
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "Stop",
    message: stop,
  } as const;
}

export type Withdraw = {
  account: Address;
  signer: Address;
  token: Address;
  amount: bigint;
  to: Address;
  nonce: bigint;
  deadline: bigint;
};

export function withdrawTypedData(chainId: number, vault: Address, withdraw: Withdraw) {
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "Withdraw",
    message: withdraw,
  } as const;
}

/** Moves `amount` of the settlement token into the LP vault, for shares. */
export type LpDeposit = {
  account: Address;
  signer: Address;
  amount: bigint;
  nonce: bigint;
  deadline: bigint;
};

/** Asks for `shares` of the LP vault to be paid out after the waiting time. */
export type LpWithdraw = {
  account: Address;
  signer: Address;
  shares: bigint;
  nonce: bigint;
  deadline: bigint;
};

export function lpDepositTypedData(chainId: number, vault: Address, deposit: LpDeposit) {
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "LpDeposit",
    message: deposit,
  } as const;
}

export function lpWithdrawTypedData(chainId: number, vault: Address, request: LpWithdraw) {
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "LpWithdraw",
    message: request,
  } as const;
}

/** Names who referred the account. The exchange takes it once. */
export type SetReferrer = {
  account: Address;
  signer: Address;
  referrer: Address;
  nonce: bigint;
  deadline: bigint;
};

/**
 * Sets what the account keeps of the referrals of those it referred, in
 * basis points; the rest goes back to them.
 */
export type SetReferralSplit = {
  account: Address;
  signer: Address;
  referrerShareBps: number;
  nonce: bigint;
  deadline: bigint;
};

export function setReferrerTypedData(chainId: number, vault: Address, request: SetReferrer) {
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "SetReferrer",
    message: request,
  } as const;
}

export function setReferralSplitTypedData(
  chainId: number,
  vault: Address,
  request: SetReferralSplit,
) {
  return {
    domain: domain(chainId, vault),
    types,
    primaryType: "SetReferralSplit",
    message: request,
  } as const;
}

export type Signature = Hex;

/** Order of the secp256k1 group. */
const CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * Some wallets end a signature with 0 or 1 where the node wants 27 or 28.
 * It is the same signature written another way, so this rewrites that byte.
 * Anything else is returned unchanged, for `signatureProblem` to judge.
 */
export function normalizeSignature(signature: Hex): Hex {
  if (!isHex(signature, { strict: true }) || size(signature) !== 65) return signature;
  const v = Number(slice(signature, 64));
  if (v !== 0 && v !== 1) return signature;
  return `${slice(signature, 0, 64)}${(v + 27).toString(16)}`;
}

/** Why the node would refuse a signature. */
export type SignatureProblem =
  /** Not 65 bytes of hex. */
  | "length"
  /** The last byte is not 27 or 28. */
  | "v"
  /** `s` is in the upper half of the curve order. */
  | "high-s"
  /** The signature is not by `account` over this message. */
  | "wrong-signer";

/**
 * Checks a signature by the rules of the node (`spec/eip712.md`, "Signature
 * rules") before it is sent: 65 bytes, `v` 27 or 28, low `s`, and signed by
 * `account` itself. Returns `undefined` when the node would accept the
 * signature for this message.
 *
 * The node stays the judge. This check only saves a round trip and tells a
 * user early that their wallet (for example a contract wallet, which signs
 * in another way) cannot trade.
 */
export async function signatureProblem(
  typed: Parameters<typeof recoverTypedDataAddress>[0] extends infer P
    ? Omit<P, "signature">
    : never,
  signature: Hex,
  account: Address,
): Promise<SignatureProblem | undefined> {
  if (!isHex(signature, { strict: true }) || size(signature) !== 65) return "length";
  const v = Number(slice(signature, 64));
  if (v !== 27 && v !== 28) return "v";
  if (BigInt(slice(signature, 32, 64)) > CURVE_ORDER / 2n) return "high-s";
  try {
    const signer = await recoverTypedDataAddress({
      ...typed,
      signature,
    } as Parameters<typeof recoverTypedDataAddress>[0]);
    return isAddressEqual(signer, account) ? undefined : "wrong-signer";
  } catch {
    return "wrong-signer";
  }
}
