// Checks the SDK against vectors/eip712.json, a copy of the file the
// validator-node repository publishes (crates/types/vectors/eip712.json).
// The Rust node verifies the same file, so a signature the SDK produces is
// one the node accepts.

import {
  concat,
  type Hex,
  hashTypedData,
  keccak256,
  numberToHex,
  recoverTypedDataAddress,
  slice,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import vectorFile from "../vectors/eip712.json";
import {
  type ActionKind,
  DOMAIN_NAME,
  DOMAIN_VERSION,
  domain,
  normalizeSignature,
  type Order,
  orderFlagsValid,
  orderTypedData,
  signatureProblem,
  types,
} from "./eip712";

type Vector = {
  name: string;
  domain: { name: string; version: string; chainId: number; verifyingContract: Hex };
  primaryType: ActionKind;
  message: Record<string, string | boolean>;
  signingHash: Hex;
  signer: Hex;
  signature: Hex;
};

const file = vectorFile as unknown as { types: unknown; vectors: Vector[] };

// The vectors are signed with keys derived from public labels.
const keys = ["alice", "bob"].map((label) =>
  privateKeyToAccount(keccak256(toHex(`gothamdex test vector key: ${label}`))),
);
const keyOf = (address: Hex) => {
  const key = keys.find((k) => k.address.toLowerCase() === address.toLowerCase());
  if (!key) throw new Error(`no test key for ${address}`);
  return key;
};

/** The vector file writes integers as decimal strings. */
function message(vector: Vector): Record<string, bigint | boolean | string> {
  const out: Record<string, bigint | boolean | string> = {};
  for (const field of types[vector.primaryType]) {
    const value = vector.message[field.name];
    if (value === undefined) throw new Error(`${vector.name}: missing ${field.name}`);
    out[field.name] = field.type.startsWith("uint") ? BigInt(value) : value;
  }
  return out;
}

describe("EIP-712 messages", () => {
  it("has the same types as the vectors", () => {
    expect(types).toEqual(file.types);
    expect(file.vectors.length).toBeGreaterThanOrEqual(12);
    const covered = new Set(file.vectors.map((v) => v.primaryType));
    expect([...covered].sort()).toEqual(Object.keys(types).sort());
  });

  it("uses the domain of the vectors", () => {
    for (const vector of file.vectors) {
      expect(domain(vector.domain.chainId, vector.domain.verifyingContract)).toEqual(vector.domain);
      expect(vector.domain.name).toBe(DOMAIN_NAME);
      expect(vector.domain.version).toBe(DOMAIN_VERSION);
    }
  });

  it("hashes and signs every vector to the same bytes", async () => {
    for (const vector of file.vectors) {
      const typed = {
        domain: domain(vector.domain.chainId, vector.domain.verifyingContract),
        types,
        primaryType: vector.primaryType,
        message: message(vector),
      } as Parameters<typeof hashTypedData>[0];
      expect(hashTypedData(typed), vector.name).toBe(vector.signingHash);
      expect(await keyOf(vector.signer).signTypedData(typed), vector.name).toBe(vector.signature);
      expect(await recoverTypedDataAddress({ ...typed, signature: vector.signature })).toBe(
        vector.signer,
      );
    }
  });
});

describe("orderTypedData", () => {
  const orders = file.vectors.filter((v) => v.primaryType === "Order");
  const order = (vector: Vector): Order => {
    const m = message(vector);
    return {
      account: m.account as Hex,
      signer: m.signer as Hex,
      market: Number(m.market),
      isBuy: m.isBuy as boolean,
      price: m.price as bigint,
      qty: m.qty as bigint,
      flags: Number(m.flags),
      nonce: m.nonce as bigint,
      epoch: Number(m.epoch),
      deadline: m.deadline as bigint,
    };
  };

  it("gives a wallet what makes the signature of the vector", async () => {
    // One vector carries flags the node refuses (all bits set): it fixes the
    // encoding only, and the SDK never asks a wallet to sign it.
    const valid = orders.filter((v) => orderFlagsValid(Number(v.message.flags)));
    expect(valid.length).toBeGreaterThanOrEqual(2);
    expect(orders.length).toBeGreaterThan(valid.length);
    for (const vector of orders.filter((v) => !valid.includes(v))) {
      const { chainId, verifyingContract } = vector.domain;
      expect(() => orderTypedData(chainId, verifyingContract, order(vector))).toThrow(
        "invalid order flags",
      );
    }
    for (const vector of valid) {
      const typed = orderTypedData(
        vector.domain.chainId,
        vector.domain.verifyingContract,
        order(vector),
      );
      expect(hashTypedData(typed), vector.name).toBe(vector.signingHash);
      expect(await keyOf(vector.signer).signTypedData(typed), vector.name).toBe(vector.signature);
    }
  });

  it("gives another signature for another chain, contract or field", async () => {
    const vector = orders[0];
    if (!vector) throw new Error("no order vector");
    const { chainId, verifyingContract } = vector.domain;
    const key = keyOf(vector.signer);
    const base = order(vector);
    const others = [
      orderTypedData(chainId + 1, verifyingContract, base),
      orderTypedData(chainId, "0x1111111111111111111111111111111111111111", base),
      orderTypedData(chainId, verifyingContract, { ...base, qty: base.qty + 1n }),
      orderTypedData(chainId, verifyingContract, { ...base, isBuy: !base.isBuy }),
      orderTypedData(chainId, verifyingContract, { ...base, nonce: base.nonce + 1n }),
    ];
    for (const typed of others) {
      expect(await key.signTypedData(typed)).not.toBe(vector.signature);
    }
  });

  it("refuses flags that are never valid", () => {
    expect(orderFlagsValid(0)).toBe(true);
    expect(orderFlagsValid(1 | 2)).toBe(true);
    expect(orderFlagsValid(2 | 4)).toBe(true);
    expect(orderFlagsValid(1 | 4)).toBe(false);
    expect(orderFlagsValid(8)).toBe(false);
    expect(orderFlagsValid(1.5)).toBe(false);
    const vector = orders[0];
    if (!vector) throw new Error("no order vector");
    expect(() =>
      orderTypedData(vector.domain.chainId, vector.domain.verifyingContract, {
        ...order(vector),
        flags: 5,
      }),
    ).toThrow("invalid order flags");
  });
});

describe("signature rules of the node", () => {
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const typedOf = (vector: Vector) => ({
    domain: domain(vector.domain.chainId, vector.domain.verifyingContract),
    types,
    primaryType: vector.primaryType,
    message: message(vector),
  });
  const lastByte = (signature: Hex, v: number) =>
    concat([slice(signature, 0, 64), numberToHex(v, { size: 1 })]);

  it("accepts every vector", async () => {
    for (const vector of file.vectors) {
      expect(
        await signatureProblem(typedOf(vector), vector.signature, vector.signer),
        vector.name,
      ).toBeUndefined();
      expect(normalizeSignature(vector.signature)).toBe(vector.signature);
    }
  });

  it("refuses what the node refuses", async () => {
    for (const vector of file.vectors) {
      const typed = typedOf(vector);
      const { signature, signer } = vector;
      const v = Number(slice(signature, 64));

      // The 0 or 1 form of the last byte: refused as it is, fine once rewritten.
      const short = lastByte(signature, v - 27);
      expect(await signatureProblem(typed, short, signer), vector.name).toBe("v");
      expect(normalizeSignature(short)).toBe(signature);
      expect(await signatureProblem(typed, lastByte(signature, v + 8), signer)).toBe("v");
      expect(normalizeSignature(lastByte(signature, 2))).toBe(lastByte(signature, 2));

      // The twin signature (n - s, other v) recovers to the same signer, so
      // only the low-s rule stops it.
      const twin = concat([
        slice(signature, 0, 32),
        numberToHex(N - BigInt(slice(signature, 32, 64)), { size: 32 }),
        numberToHex(v === 27 ? 28 : 27, { size: 1 }),
      ]);
      expect(await recoverTypedDataAddress({ ...typed, signature: twin } as never)).toBe(signer);
      expect(await signatureProblem(typed, twin, signer), vector.name).toBe("high-s");

      expect(await signatureProblem(typed, slice(signature, 0, 64), signer)).toBe("length");
      expect(await signatureProblem(typed, concat([signature, "0x00"]), signer)).toBe("length");
      expect(await signatureProblem(typed, "0x", signer)).toBe("length");
      expect(await signatureProblem(typed, `${signature.slice(0, -2)}zz` as Hex, signer)).toBe(
        "length",
      );

      const other = keys.find((k) => k.address !== signer);
      if (!other) throw new Error("no second key");
      expect(await signatureProblem(typed, signature, other.address), vector.name).toBe(
        "wrong-signer",
      );
      // The other v recovers another key.
      expect(await signatureProblem(typed, lastByte(signature, v === 27 ? 28 : 27), signer)).toBe(
        "wrong-signer",
      );
    }
  });

  it("refuses a signature moved to another message", async () => {
    const [a, b] = file.vectors;
    if (!a || !b) throw new Error("need two vectors");
    expect(await signatureProblem(typedOf(b), a.signature, a.signer)).toBe("wrong-signer");
    const elsewhere = {
      ...typedOf(a),
      domain: domain(a.domain.chainId + 1, a.domain.verifyingContract),
    };
    expect(await signatureProblem(elsewhere, a.signature, a.signer)).toBe("wrong-signer");
  });
});
