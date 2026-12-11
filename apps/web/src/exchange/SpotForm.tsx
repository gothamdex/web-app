import {
  type AccessAccount,
  type AccessBook,
  fee,
  type MarketInfo,
  marketableLimit,
  type NodeInfo,
  notional,
  ORDER_FLAGS,
  orderTypedData,
  priceBand,
  priceText,
  sizeText,
  spotHold,
  spotMaxQty,
  units,
} from "@gothamdex/sdk";
import { useEffect, useState } from "react";
import { type Address, formatUnits, isAddressEqual } from "viem";
import { useDecimals } from "./live";
import { deadlineIn, freshNonce, LIFETIME, useSend } from "./send";
import { parsePrice, parseSize } from "./units";

type Kind = "limit" | "market";

type Props = {
  account: Address;
  chainId: number;
  info: NodeInfo;
  market: MarketInfo;
  /** Decimals of the settlement token. */
  decimals: number;
  book: AccessBook | undefined;
  snapshot: AccessAccount | null | undefined;
  /** A price the user picked in the book. */
  picked: bigint | undefined;
};

/**
 * Orders on a spot market: a token against the settlement token, paid in
 * full. A buy holds its value and the fee until it trades or is cancelled;
 * a sale holds the tokens it sells. There is no margin and no position.
 */
export function SpotForm({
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
  const [size, setSize] = useState("");
  const [slippage, setSlippage] = useState("0.5");
  const [postOnly, setPostOnly] = useState(false);
  const [immediate, setImmediate] = useState(false);

  useEffect(() => {
    if (picked !== undefined) setPrice(priceText(market, picked));
  }, [picked, market]);

  const quote = info.tokens.find((t) => t.id === info.settlementToken);
  const base = info.tokens.find((t) => t.id === market.spot?.baseToken);
  const baseDecimals = useDecimals(base?.address, chainId);
  const spends = isBuy ? quote : base;
  const spendsDecimals = isBuy ? decimals : baseDecimals;
  const balance = snapshot?.balances.find((b) => spends && isAddressEqual(b.token, spends.address));
  const available =
    balance && balance.total > balance.reserved ? balance.total - balance.reserved : 0n;

  const ownPrice = kind === "limit";
  const reference = book?.oraclePrice ?? book?.lastPrice ?? market.devPrice ?? undefined;
  const slippageBps = Math.round(Number(slippage) * 100);
  const slippageOk = Number.isFinite(slippageBps) && slippageBps >= 0 && slippageBps <= 10_000;
  // An order meant to trade at once still names a price: the worst one the user accepts.
  const limit = ownPrice
    ? parsePrice(market, price)
    : reference !== undefined && slippageOk
      ? marketableLimit(market, reference, isBuy, slippageBps)
      : undefined;
  const qty = parseSize(market, size, decimals);

  const flags =
    (ownPrice && postOnly ? ORDER_FLAGS.POST_ONLY : 0) |
    ((ownPrice && immediate && !postOnly) || !ownPrice ? ORDER_FLAGS.IOC : 0);

  const discount = snapshot?.fees.discountBps ?? 0;
  const value = limit !== undefined && qty !== undefined ? notional(market, limit, qty) : undefined;
  const cost = value === undefined ? undefined : fee(market, value, ownPrice && postOnly, discount);
  const hold =
    limit !== undefined && qty !== undefined ? spotHold(market, isBuy, limit, qty) : undefined;
  const gets =
    qty === undefined || value === undefined || cost === undefined
      ? undefined
      : isBuy
        ? qty * (market.spot?.lot ?? 0n)
        : value - cost;

  const band = book?.oraclePrice == null ? undefined : priceBand(market, book.oraclePrice);
  const problems: string[] = [];
  if (qty !== undefined && (qty < market.minQty || qty > market.maxQty)) {
    problems.push(
      `Size must be between ${sizeText(market, market.minQty, decimals)} and ${sizeText(market, market.maxQty, decimals)} ${unit.size}.`,
    );
  }
  if (value !== undefined && value < market.minNotional) {
    problems.push("The order is worth less than the smallest the market takes.");
  }
  if (ownPrice && limit !== undefined && band && (limit < band.low || limit > band.high)) {
    problems.push(
      `The price must be between ${priceText(market, band.low)} and ${priceText(market, band.high)} now.`,
    );
  }
  if (hold !== undefined && hold.amount > available) {
    problems.push(`You do not have enough ${spends?.symbol ?? "of the token"} that is not held.`);
  }
  if (!slippageOk && !ownPrice) problems.push("Slippage must be between 0 and 100 percent.");
  if (snapshot === null) problems.push("Deposit before you place an order.");

  const ready =
    limit !== undefined &&
    qty !== undefined &&
    market.spot !== null &&
    problems.length === 0 &&
    snapshot != null &&
    !busy;

  function fill(percent: number) {
    const at = limit ?? reference;
    if (at === undefined) return;
    const most = spotMaxQty(market, isBuy, at, available);
    const lots = (most * BigInt(percent)) / 100n;
    if (lots > 0n) setSize(sizeText(market, lots, decimals));
  }

  async function submit() {
    if (limit === undefined || qty === undefined || !snapshot) return;
    const to = vault();
    if (!to) return;
    const nonce = freshNonce();
    const lifetime = (flags & ORDER_FLAGS.IOC) !== 0 ? LIFETIME.immediate : LIFETIME.resting;
    await send(
      orderTypedData(chainId, to, {
        account,
        signer: account,
        market: market.id,
        isBuy,
        price: limit,
        qty,
        flags,
        nonce,
        epoch: snapshot.cancelEpoch,
        deadline: deadlineIn(lifetime),
      }),
      nonce,
    );
  }

  const inQuote = (amount: bigint | undefined) =>
    amount === undefined ? "–" : `${formatUnits(amount, decimals)} ${quote?.symbol ?? ""}`;
  const inBase = (amount: bigint | undefined) =>
    amount === undefined ? "–" : `${formatUnits(amount, baseDecimals)} ${base?.symbol ?? ""}`;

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
          <option value="limit">Limit</option>
          <option value="market">Market</option>
        </select>
      </label>
      <p className="hint">
        {ownPrice
          ? "Trades at your price or better; the rest waits."
          : "Trades at once, within the slippage you allow."}{" "}
        Spot orders are paid in full: no margin, no leverage.
      </p>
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
      <div className="row">
        {[25, 50, 75, 100].map((percent) => (
          <button key={percent} type="button" onClick={() => fill(percent)}>
            {percent}%
          </button>
        ))}
      </div>
      {ownPrice && (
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
      <dl className="estimate">
        <div>
          <dt>{ownPrice ? "Order value" : "Value at the worst price"}</dt>
          <dd>{inQuote(value)}</dd>
        </div>
        {!ownPrice && (
          <div>
            <dt>Worst price</dt>
            <dd>{limit === undefined ? "–" : priceText(market, limit)}</dd>
          </div>
        )}
        <div>
          <dt>Fee, at most</dt>
          <dd>{inQuote(cost)}</dd>
        </div>
        <div>
          <dt>Held while the order is open</dt>
          <dd>
            {hold === undefined ? "–" : hold.base ? inBase(hold.amount) : inQuote(hold.amount)}
          </dd>
        </div>
        <div>
          <dt>You get, at this price</dt>
          <dd>{isBuy ? inBase(gets) : inQuote(gets)}</dd>
        </div>
        <div>
          <dt>Available {spends?.symbol ?? ""}</dt>
          <dd>
            {formatUnits(available, spendsDecimals)} {spends?.symbol ?? ""}
          </dd>
        </div>
      </dl>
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
