import {
  type AccessAccount,
  type AccessBook,
  fee,
  initialMargin,
  liquidationPrice,
  type MarketInfo,
  marketableLimit,
  maxLeverage,
  maxQty,
  type NodeInfo,
  notional,
  ORDER_FLAGS,
  orderTypedData,
  priceBand,
  priceText,
  sizeText,
  stopTypedData,
  units,
} from "@gothamdex/sdk";
import { useEffect, useState } from "react";
import { type Address, formatUnits, isAddressEqual } from "viem";
import { deadlineIn, freshNonce, LIFETIME, useSend } from "./send";
import { parsePrice, parseSize } from "./units";

type Kind = "limit" | "market" | "stop-limit" | "stop-market" | "take-profit" | "stop-loss";

const KINDS: { kind: Kind; name: string; about: string }[] = [
  { kind: "limit", name: "Limit", about: "Trades at your price or better; the rest waits." },
  { kind: "market", name: "Market", about: "Trades at once, within the slippage you allow." },
  {
    kind: "stop-limit",
    name: "Stop limit",
    about: "Waits for the mark price to reach the trigger, then places a limit order.",
  },
  {
    kind: "stop-market",
    name: "Stop market",
    about: "Waits for the mark price to reach the trigger, then trades at once.",
  },
  {
    kind: "take-profit",
    name: "Take profit",
    about: "Closes at a gain when the mark price reaches the trigger. Only reduces a position.",
  },
  {
    kind: "stop-loss",
    name: "Stop loss",
    about: "Closes at a loss when the mark price reaches the trigger. Only reduces a position.",
  },
];

type Props = {
  account: Address;
  chainId: number;
  info: NodeInfo;
  market: MarketInfo;
  decimals: number;
  book: AccessBook | undefined;
  snapshot: AccessAccount | null | undefined;
  /** A price the user picked in the book. */
  picked: bigint | undefined;
};

/** The position an order would leave, were all of it to trade at `price`. */
function after(
  held: { size: bigint; entryPrice: bigint } | undefined,
  isBuy: boolean,
  qty: bigint,
  price: bigint,
): { size: bigint; entryPrice: bigint } {
  const change = isBuy ? qty : -qty;
  if (!held || held.size === 0n) return { size: change, entryPrice: price };
  const size = held.size + change;
  const sameWay = held.size > 0n === change > 0n;
  if (sameWay) {
    const lots = held.size < 0n ? -held.size : held.size;
    return { size, entryPrice: (lots * held.entryPrice + qty * price) / (lots + qty) };
  }
  // Reduced: what is left keeps its price. Turned around: the new lots have the order's.
  const turned = size !== 0n && size > 0n !== held.size > 0n;
  return { size, entryPrice: turned ? price : held.entryPrice };
}

export function OrderForm({
  account,
  chainId,
  info,
  market,
  decimals,
  book,
  snapshot,
  picked,
}: Props) {
  const { send, vault, note, busy } = useSend(account, chainId, info);
  const unit = units(market);
  const [isBuy, setIsBuy] = useState(true);
  const [kind, setKind] = useState<Kind>("limit");
  const [price, setPrice] = useState("");
  const [trigger, setTrigger] = useState("");
  const [size, setSize] = useState("");
  const [leverage, setLeverage] = useState(1);
  const [slippage, setSlippage] = useState("0.5");
  const [postOnly, setPostOnly] = useState(false);
  const [immediate, setImmediate] = useState(false);
  const [reduceOnly, setReduceOnly] = useState(false);

  useEffect(() => {
    if (picked !== undefined) setPrice(priceText(market, picked));
  }, [picked, market]);

  const waits = kind !== "limit" && kind !== "market";
  const closes = kind === "take-profit" || kind === "stop-loss";
  const ownPrice = kind === "limit" || kind === "stop-limit";
  const reference = book?.markPrice ?? book?.oraclePrice ?? market.devPrice ?? undefined;
  const oracle = book?.oraclePrice ?? reference;

  const typedTrigger = waits ? parsePrice(market, trigger) : undefined;
  const slippageBps = Math.round(Number(slippage) * 100);
  const slippageOk = Number.isFinite(slippageBps) && slippageBps >= 0 && slippageBps <= 10_000;
  // An order meant to trade at once still names a price: the worst one the user accepts.
  const from = waits ? typedTrigger : reference;
  const limit = ownPrice
    ? parsePrice(market, price)
    : from !== undefined && slippageOk
      ? marketableLimit(market, from, isBuy, slippageBps)
      : undefined;
  const qty = parseSize(market, size, decimals);

  // A stop that opens a position follows the price; one that closes at a
  // gain waits on the far side of it.
  const triggerAbove = kind === "take-profit" ? !isBuy : isBuy;
  const alreadyPast =
    typedTrigger !== undefined &&
    reference !== undefined &&
    (triggerAbove ? reference >= typedTrigger : reference <= typedTrigger);

  const settlement = info.tokens.find((t) => t.id === info.settlementToken);
  const balance = snapshot?.balances.find(
    (b) => settlement && isAddressEqual(b.token, settlement.address),
  );
  const free = balance ? balance.total - balance.reserved : 0n;
  const held = snapshot?.positions.find((p) => p.market === market.id);
  const top = maxLeverage(market);

  const flags =
    (kind === "limit" && postOnly ? ORDER_FLAGS.POST_ONLY : 0) |
    ((kind === "limit" && immediate && !postOnly) || !ownPrice ? ORDER_FLAGS.IOC : 0) |
    (reduceOnly || closes ? ORDER_FLAGS.REDUCE_ONLY : 0);
  const reduces = (flags & ORDER_FLAGS.REDUCE_ONLY) !== 0;

  const value = limit !== undefined && qty !== undefined ? notional(market, limit, qty) : undefined;
  const margin = value === undefined ? undefined : initialMargin(market, value);
  const cost = value === undefined ? undefined : fee(market, value, kind === "limit" && postOnly);
  const left =
    limit !== undefined && qty !== undefined ? after(held, isBuy, qty, limit) : undefined;
  const liquidation =
    left && cost !== undefined && left.size !== 0n
      ? liquidationPrice(market, left, free - cost)
      : null;

  const band = oracle === undefined ? undefined : priceBand(market, oracle);
  const problems: string[] = [];
  if (qty !== undefined && (qty < market.minQty || qty > market.maxQty)) {
    problems.push(
      `Size must be between ${sizeText(market, market.minQty, decimals)} and ${sizeText(market, market.maxQty, decimals)} ${unit.size}.`,
    );
  }
  if (value !== undefined && value < market.minNotional) {
    problems.push(`The order is worth less than the smallest the market takes.`);
  }
  if (
    ownPrice &&
    !waits &&
    limit !== undefined &&
    band &&
    (limit < band.low || limit > band.high)
  ) {
    problems.push(
      `The price must be between ${priceText(market, band.low)} and ${priceText(market, band.high)} now.`,
    );
  }
  if (!reduces && margin !== undefined && cost !== undefined && margin + cost > free) {
    problems.push("Your free balance does not cover the margin and the fee.");
  }
  if (!slippageOk && !ownPrice) problems.push("Slippage must be between 0 and 100 percent.");
  if (snapshot === null) problems.push("Deposit before you place an order.");

  const ready =
    limit !== undefined &&
    qty !== undefined &&
    (!waits || typedTrigger !== undefined) &&
    problems.length === 0 &&
    snapshot != null &&
    !busy;

  function fill(percent: number) {
    const at = limit ?? reference;
    if (at === undefined) return;
    const most = maxQty(market, free, at, leverage);
    const lots = (most * BigInt(percent)) / 100n;
    if (lots > 0n) setSize(sizeText(market, lots, decimals));
  }

  async function submit() {
    if (limit === undefined || qty === undefined || !snapshot) return;
    const to = vault();
    if (!to) return;
    const nonce = freshNonce();
    const common = {
      account,
      signer: account,
      market: market.id,
      isBuy,
      price: limit,
      qty,
      flags,
      nonce,
      epoch: snapshot.cancelEpoch,
    };
    if (waits) {
      if (typedTrigger === undefined) return;
      await send(
        stopTypedData(chainId, to, {
          ...common,
          triggerPrice: typedTrigger,
          triggerAbove,
          deadline: deadlineIn(LIFETIME.resting),
        }),
        nonce,
      );
      return;
    }
    const lifetime = (flags & ORDER_FLAGS.IOC) !== 0 ? LIFETIME.immediate : LIFETIME.resting;
    await send(orderTypedData(chainId, to, { ...common, deadline: deadlineIn(lifetime) }), nonce);
  }

  const money = (amount: bigint | undefined) =>
    amount === undefined ? "–" : `${formatUnits(amount, decimals)} ${settlement?.symbol ?? ""}`;

  return (
    <section className="panel">
      <h2>Place an order</h2>
      <div className="row">
        <button type="button" className={isBuy ? "buy on" : "buy"} onClick={() => setIsBuy(true)}>
          Buy
        </button>
        <button
          type="button"
          className={isBuy ? "sell" : "sell on"}
          onClick={() => setIsBuy(false)}
        >
          Sell
        </button>
      </div>
      <label>
        Type
        <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.name}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">{KINDS.find((k) => k.kind === kind)?.about}</p>
      {waits && (
        <label>
          Trigger: mark price at or {triggerAbove ? "above" : "below"} ({unit.price})
          <input inputMode="decimal" value={trigger} onChange={(e) => setTrigger(e.target.value)} />
        </label>
      )}
      {ownPrice ? (
        <label>
          Price ({unit.price})
          <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
        </label>
      ) : (
        <label>
          Slippage allowed (%)
          <input
            inputMode="decimal"
            value={slippage}
            onChange={(e) => setSlippage(e.target.value)}
          />
        </label>
      )}
      <label>
        Size ({unit.size})
        <input inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} />
      </label>
      {!reduces && (
        <>
          <label>
            Leverage for the size buttons: {leverage}×
            <input
              type="range"
              min={1}
              max={top}
              step={1}
              value={Math.min(leverage, top)}
              onChange={(e) => setLeverage(Number(e.target.value))}
            />
          </label>
          <div className="row">
            {[25, 50, 75, 100].map((percent) => (
              <button key={percent} type="button" onClick={() => fill(percent)}>
                {percent}%
              </button>
            ))}
          </div>
        </>
      )}
      {kind === "limit" && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={postOnly}
              onChange={(e) => {
                setPostOnly(e.target.checked);
                if (e.target.checked) setImmediate(false);
              }}
            />
            Post only: refuse it if it would trade at once
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={immediate}
              onChange={(e) => {
                setImmediate(e.target.checked);
                if (e.target.checked) setPostOnly(false);
              }}
            />
            Immediate or cancel: do not leave the rest in the book
          </label>
        </>
      )}
      {!closes && (
        <label className="check">
          <input
            type="checkbox"
            checked={reduceOnly}
            onChange={(e) => setReduceOnly(e.target.checked)}
          />
          Reduce only
        </label>
      )}
      <dl className="estimate">
        <div>
          <dt>{ownPrice ? "Order value" : "Value at the worst price"}</dt>
          <dd>{money(value)}</dd>
        </div>
        {!ownPrice && (
          <div>
            <dt>Worst price</dt>
            <dd>{limit === undefined ? "–" : priceText(market, limit)}</dd>
          </div>
        )}
        {!reduces && (
          <div>
            <dt>Margin needed</dt>
            <dd>{money(margin)}</dd>
          </div>
        )}
        <div>
          <dt>Fee, at most</dt>
          <dd>{money(cost)}</dd>
        </div>
        <div>
          <dt>Liquidation price, estimated</dt>
          <dd>{liquidation == null ? "–" : priceText(market, liquidation)}</dd>
        </div>
        <div>
          <dt>Free balance</dt>
          <dd>{money(free)}</dd>
        </div>
      </dl>
      {alreadyPast && (
        <p className="hint">
          The mark price is already past the trigger: it would be placed at once.
        </p>
      )}
      {problems.map((problem) => (
        <p key={problem} className="error">
          {problem}
        </p>
      ))}
      <button type="button" className="primary" disabled={!ready} onClick={submit}>
        {busy ? "Waiting for your wallet…" : `${isBuy ? "Buy" : "Sell"} ${market.name}`}
      </button>
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </section>
  );
}
