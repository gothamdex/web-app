import {
  type AccessAccount,
  type AccessBook,
  cancelAllTypedData,
  cancelTypedData,
  liquidationPrice,
  type MarketInfo,
  marketableLimit,
  type NodeInfo,
  ORDER_FLAGS,
  orderTypedData,
  priceText,
  sizeText,
  unrealized,
} from "@gothamdex/sdk";
import { useState } from "react";
import { type Address, formatUnits, isAddressEqual } from "viem";
import { useAccountHistory, useDecimals } from "./live";
import { deadlineIn, freshNonce, LIFETIME, useSend } from "./send";
import { timeText } from "./units";

type Props = {
  account: Address;
  chainId: number;
  info: NodeInfo;
  decimals: number;
  snapshot: AccessAccount | null | undefined;
  /** The book of the market on screen: the only one whose mark price the app holds. */
  book: AccessBook | undefined;
};

type Tab = "positions" | "balances" | "orders" | "stops" | "history";

/** Slippage allowed when a position is closed at the market, in basis points. */
const CLOSE_SLIPPAGE_BPS = 100;

/** One token of an account, in the units of that token. */
function BalanceRow({
  chainId,
  symbol,
  balance,
}: {
  chainId: number;
  symbol: string | undefined;
  balance: AccessAccount["balances"][number];
}) {
  const decimals = useDecimals(balance.token, chainId);
  const free = balance.total > balance.reserved ? balance.total - balance.reserved : 0n;
  return (
    <tr>
      <td>{symbol ?? balance.token}</td>
      <td>{formatUnits(balance.total, decimals)}</td>
      <td>{formatUnits(balance.reserved, decimals)}</td>
      <td>{formatUnits(free, decimals)}</td>
    </tr>
  );
}

export function Account({ account, chainId, info, decimals, snapshot, book }: Props) {
  const [tab, setTab] = useState<Tab>("positions");
  const { send, vault, note, busy } = useSend(account, chainId, info);
  const history = useAccountHistory(tab === "history" ? account : undefined);
  const find = (id: number): MarketInfo | undefined => info.markets.find((m) => m.id === id);
  const name = (id: number) => find(id)?.name ?? `#${id}`;
  const price = (id: number, ticks: bigint) => {
    const market = find(id);
    return market ? priceText(market, ticks) : ticks.toString();
  };
  const size = (id: number, lots: bigint) => {
    const market = find(id);
    return market ? sizeText(market, lots, decimals) : lots.toString();
  };
  const settlement = info.tokens.find((t) => t.id === info.settlementToken);
  const balance = snapshot?.balances.find(
    (b) => settlement && isAddressEqual(b.token, settlement.address),
  );
  const free = balance ? balance.total - balance.reserved : 0n;
  const money = (amount: bigint) => `${formatUnits(amount, decimals)} ${settlement?.symbol ?? ""}`;

  async function cancel(nonce: bigint) {
    const to = vault();
    if (to) await send(cancelTypedData(chainId, to, { account, signer: account, nonce }), nonce);
  }

  async function cancelAll() {
    if (!snapshot) return;
    const to = vault();
    if (!to) return;
    await send(
      cancelAllTypedData(chainId, to, {
        account,
        signer: account,
        // Orders signed for an earlier epoch can never be placed again.
        newEpoch: snapshot.cancelEpoch + 1,
        deadline: deadlineIn(LIFETIME.request),
      }),
    );
  }

  /** Closes a position at once, within the slippage, and never opens the other side. */
  async function close(position: AccessAccount["positions"][number]) {
    const market = find(position.market);
    const mark = book?.market === position.market ? book.markPrice : null;
    if (!market || mark == null || !snapshot) return;
    const to = vault();
    if (!to) return;
    const isBuy = position.size < 0n;
    const lots = position.size < 0n ? -position.size : position.size;
    const nonce = freshNonce();
    await send(
      orderTypedData(chainId, to, {
        account,
        signer: account,
        market: market.id,
        isBuy,
        price: marketableLimit(market, mark, isBuy, CLOSE_SLIPPAGE_BPS),
        qty: lots > market.maxQty ? market.maxQty : lots,
        flags: ORDER_FLAGS.IOC | ORDER_FLAGS.REDUCE_ONLY,
        nonce,
        epoch: snapshot.cancelEpoch,
        deadline: deadlineIn(LIFETIME.immediate),
      }),
      nonce,
    );
  }

  const tabs: { tab: Tab; name: string; count?: number }[] = [
    { tab: "positions", name: "Positions", count: snapshot?.positions.length },
    { tab: "balances", name: "Balances", count: snapshot?.balances.length },
    { tab: "orders", name: "Open orders", count: snapshot?.orders.length },
    { tab: "stops", name: "Stops", count: snapshot?.stops.length },
    { tab: "history", name: "History" },
  ];

  return (
    <section className="panel wide">
      <div className="tabs">
        {tabs.map((t) => (
          <button
            key={t.tab}
            type="button"
            className={t.tab === tab ? "on" : ""}
            aria-pressed={t.tab === tab}
            onClick={() => setTab(t.tab)}
          >
            {t.name}
            {t.count ? ` (${t.count})` : ""}
          </button>
        ))}
      </div>
      {snapshot === null && <p>This account has not deposited yet.</p>}

      {tab === "balances" &&
        snapshot &&
        (snapshot.balances.length === 0 ? (
          <p>No balance.</p>
        ) : (
          <table className="book">
            <thead>
              <tr>
                <th>Token</th>
                <th>Balance</th>
                <th>Held for open spot orders</th>
                <th>Not held</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.balances.map((held) => (
                <BalanceRow
                  key={held.token}
                  chainId={chainId}
                  symbol={info.tokens.find((t) => isAddressEqual(t.address, held.token))?.symbol}
                  balance={held}
                />
              ))}
            </tbody>
          </table>
        ))}

      {tab === "positions" && snapshot && (
        <>
          <p>
            Balance {balance ? money(balance.total) : "none"}
            {balance && balance.reserved > 0n ? `, of it ${money(balance.reserved)} held` : ""}
          </p>
          {snapshot.positions.length === 0 ? (
            <p>No open position.</p>
          ) : (
            <table className="book">
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Size</th>
                  <th>Entry</th>
                  <th>Mark</th>
                  <th>Gain or loss</th>
                  <th>Liquidation, estimated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {snapshot.positions.map((position) => {
                  const market = find(position.market);
                  const mark = book?.market === position.market ? book.markPrice : null;
                  const gain =
                    market && mark != null ? unrealized(market, position, mark) : undefined;
                  const liquidation = market ? liquidationPrice(market, position, free) : null;
                  return (
                    <tr key={position.market} className={position.size < 0n ? "ask" : "bid"}>
                      <td>{name(position.market)}</td>
                      <td>
                        {position.size < 0n ? "Short " : "Long "}
                        {size(position.market, position.size < 0n ? -position.size : position.size)}
                      </td>
                      <td>{price(position.market, position.entryPrice)}</td>
                      <td>{mark == null ? "–" : price(position.market, mark)}</td>
                      <td>{gain === undefined ? "–" : money(gain)}</td>
                      <td>{liquidation == null ? "–" : price(position.market, liquidation)}</td>
                      <td>
                        <button
                          type="button"
                          disabled={busy || mark == null}
                          title={mark == null ? "Open this market to close the position" : ""}
                          onClick={() => close(position)}
                        >
                          Close
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="hint">
            The liquidation price counts this position alone against your free balance, without
            funding. Gain or loss is shown for the market on screen.
          </p>
        </>
      )}

      {tab === "orders" && snapshot && (
        <>
          {snapshot.orders.length === 0 ? (
            <p>No open order.</p>
          ) : (
            <table className="book">
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Side</th>
                  <th>Price</th>
                  <th>Open</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {snapshot.orders.map((order) => (
                  <tr key={order.nonce.toString()} className={order.isBuy ? "bid" : "ask"}>
                    <td>{name(order.market)}</td>
                    <td>{order.isBuy ? "Buy" : "Sell"}</td>
                    <td>{price(order.market, order.price)}</td>
                    <td>{size(order.market, order.qty)}</td>
                    <td>
                      <button type="button" disabled={busy} onClick={() => cancel(order.nonce)}>
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {snapshot.orders.length + snapshot.stops.length > 1 && (
            <button type="button" className="warn" disabled={busy} onClick={cancelAll}>
              Cancel all orders and stops
            </button>
          )}
        </>
      )}

      {tab === "stops" &&
        snapshot &&
        (snapshot.stops.length === 0 ? (
          <p>No stop is waiting.</p>
        ) : (
          <table className="book">
            <thead>
              <tr>
                <th>Market</th>
                <th>Side</th>
                <th>Trigger (mark price)</th>
                <th>Limit</th>
                <th>Size</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {snapshot.stops.map((stop) => (
                <tr key={stop.nonce.toString()} className={stop.isBuy ? "bid" : "ask"}>
                  <td>{name(stop.market)}</td>
                  <td>
                    {stop.isBuy ? "Buy" : "Sell"}
                    {(stop.flags & ORDER_FLAGS.REDUCE_ONLY) !== 0 ? ", reduce only" : ""}
                  </td>
                  <td>
                    {stop.triggerAbove ? "≥ " : "≤ "}
                    {price(stop.market, stop.triggerPrice)}
                  </td>
                  <td>{price(stop.market, stop.price)}</td>
                  <td>{size(stop.market, stop.qty)}</td>
                  <td>
                    <button type="button" disabled={busy} onClick={() => cancel(stop.nonce)}>
                      Cancel
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}

      {tab === "history" &&
        (history.data === null ? (
          <p>This node keeps no history. Another access node may.</p>
        ) : history.data === undefined ? (
          <p>{history.isError ? "The node does not answer." : "Loading…"}</p>
        ) : history.data.length === 0 ? (
          <p>Nothing yet.</p>
        ) : (
          <table className="book">
            <thead>
              <tr>
                <th>Time</th>
                <th>What</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {history.data.map((event) => (
                <tr key={event.seq.toString()}>
                  <td>{timeText(event.timeMs)}</td>
                  <td>{event.kind.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}</td>
                  <td className="mono">
                    {Object.entries(event.fields)
                      .map(
                        ([key, value]) =>
                          `${key} ${typeof value === "object" ? JSON.stringify(value) : String(value)}`,
                      )
                      .join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}

      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </section>
  );
}
