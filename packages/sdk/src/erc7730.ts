/**
 * The ERC-7730 description of what a user signs: a wallet that knows it
 * shows "Buy BTC-PERP" instead of `market: 1`, and names every field.
 *
 * The description belongs to one deployment: it names the Vault of the
 * EIP-712 domain and the markets by their ids. So it is built from what
 * the network says about itself, and published once per deployment.
 */

import type { Address } from "viem";
import type { NodeInfo } from "./client";
import { DOMAIN_NAME, DOMAIN_VERSION, types } from "./eip712";

const SCHEMA = "https://eips.ethereum.org/assets/eip-7730/erc7730-v1.schema.json";

const EIP712_DOMAIN = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
] as const;

type Field = { path: string; label: string; format: string; params?: Record<string, unknown> };

const address = (path: string, label: string): Field => ({
  path,
  label,
  format: "addressName",
  params: { types: ["eoa", "wallet"], sources: ["local", "ens"] },
});
const raw = (path: string, label: string): Field => ({ path, label, format: "raw" });
const deadline: Field = {
  path: "deadline",
  label: "Valid until",
  format: "date",
  params: { encoding: "timestamp" },
};
const market: Field = {
  path: "market",
  label: "Market",
  format: "enum",
  params: { $ref: "$.metadata.enums.markets" },
};
const flag = (path: string, label: string, name: string): Field => ({
  path,
  label,
  format: "enum",
  params: { $ref: `$.metadata.enums.${name}` },
});

/**
 * The ERC-7730 document of a deployment. `owner` and `url` say who
 * publishes it.
 */
export function erc7730Descriptor(
  info: Pick<NodeInfo, "chainId" | "vault" | "markets" | "tokens" | "settlementToken">,
  publisher: { owner: string; url: string },
): Record<string, unknown> {
  const vault: Address = info.vault;
  const settlement = info.tokens.find((t) => t.id === info.settlementToken);
  // One number format serves every market only if they share a tick size.
  const exponents = new Set(info.markets.map((m) => m.tickExponent));
  const shared = exponents.size === 1 ? [...exponents][0] : null;
  const price = (path: string, label: string): Field =>
    shared != null && shared <= 0
      ? { path, label, format: "unit", params: { base: "USD", decimals: -shared } }
      : raw(path, `${label} (ticks)`);
  const amount = (path: string, label: string): Field =>
    settlement
      ? { path, label, format: "tokenAmount", params: { token: settlement.address } }
      : raw(path, label);
  const order: Field[] = [
    address("account", "Account"),
    market,
    flag("isBuy", "Side", "sides"),
    price("price", "Limit price"),
    raw("qty", "Size (lots)"),
    flag("flags", "Order type", "flags"),
    deadline,
  ];

  const formats: Record<string, { intent: string; fields: Field[]; required: string[] }> = {
    Order: {
      intent: "Place an order",
      fields: order,
      required: ["market", "isBuy", "price", "qty"],
    },
    Stop: {
      intent: "Place a stop order",
      fields: [
        address("account", "Account"),
        market,
        flag("isBuy", "Side", "sides"),
        price("triggerPrice", "Trigger price"),
        flag("triggerAbove", "Triggers when the mark price is", "triggers"),
        price("price", "Limit price"),
        raw("qty", "Size (lots)"),
        flag("flags", "Order type", "flags"),
        deadline,
      ],
      required: ["market", "isBuy", "triggerPrice", "triggerAbove", "price", "qty"],
    },
    Cancel: {
      intent: "Cancel an order",
      fields: [address("account", "Account"), raw("nonce", "Order number")],
      required: ["nonce"],
    },
    CancelAll: {
      intent: "Cancel all orders",
      fields: [address("account", "Account"), deadline],
      required: ["account"],
    },
    Withdraw: {
      intent: "Withdraw from the exchange",
      fields: [
        address("account", "Account"),
        { path: "amount", label: "Amount", format: "tokenAmount", params: { tokenPath: "token" } },
        address("to", "Send to"),
        deadline,
      ],
      required: ["amount", "to"],
    },
    SetReferrer: {
      intent: "Set a referrer",
      fields: [address("account", "Account"), address("referrer", "Referrer"), deadline],
      required: ["referrer"],
    },
    SetReferralSplit: {
      intent: "Set the referral split",
      fields: [
        address("account", "Account"),
        raw("referrerShareBps", "Referrer keeps (hundredths of a percent)"),
        deadline,
      ],
      required: ["referrerShareBps"],
    },
    LpDeposit: {
      intent: "Deposit into the LP vault",
      fields: [address("account", "Account"), amount("amount", "Amount"), deadline],
      required: ["amount"],
    },
    LpWithdraw: {
      intent: "Withdraw from the LP vault",
      fields: [address("account", "Account"), raw("shares", "Shares"), deadline],
      required: ["shares"],
    },
  };

  const schemas = Object.entries(types).map(([primaryType, fields]) => ({
    primaryType,
    types: { EIP712Domain: EIP712_DOMAIN, [primaryType]: fields },
  }));

  return {
    $schema: SCHEMA,
    context: {
      eip712: {
        domain: {
          name: DOMAIN_NAME,
          version: DOMAIN_VERSION,
          chainId: info.chainId,
          verifyingContract: vault,
        },
        deployments: [{ chainId: info.chainId, address: vault }],
        schemas,
      },
    },
    metadata: {
      owner: publisher.owner,
      info: { legalName: publisher.owner, url: publisher.url },
      enums: {
        markets: Object.fromEntries(info.markets.map((m) => [String(m.id), m.name])),
        sides: { true: "Buy", false: "Sell" },
        triggers: { true: "at or above the trigger price", false: "at or below the trigger price" },
        // Bit 1 post only, bit 2 reduce only, bit 4 immediate or cancel.
        flags: {
          "0": "Limit",
          "1": "Post only",
          "2": "Limit, reduce only",
          "3": "Post only, reduce only",
          "4": "Immediate or cancel",
          "6": "Immediate or cancel, reduce only",
        },
      },
    },
    display: { formats },
  };
}
