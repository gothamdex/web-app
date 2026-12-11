import {
  type AccountSnapshot,
  cancelTypedData,
  type MarketInfo,
  type NodeInfo,
  type OpenOrder,
  ORDER_FLAGS,
  orderTypedData,
} from "@gothamdex/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type Address, formatUnits } from "viem";
import { useSignTypedData } from "wagmi";
import { resolveVault } from "./deployments";
import { errorText } from "./format";
import { client, useAccount, useBook } from "./node";
import { ORDER_LIFETIME, parseCount, receiptText, signAndSend } from "./trading";

type Props = { account: Address; chainId: number; info: NodeInfo };

/** Amounts of the tokens listed so far have 6 decimals. */
const DECIMALS = 6;

function useSend(account: Address) {
  const sign = useSignTypedData();
  const queries = useQueryClient();
  const [note, setNote] = useState<{ text: string; ok: boolean }>();
  const [busy, setBusy] = useState(false);

  async function send(typed: Parameters<typeof signAndSend>[2]) {
    setBusy(true);
    setNote(undefined);
    try {
      const receipt = await signAndSend(
        client,
        (t) => sign.mutateAsync(t as never),
        typed,
        account,
      );
      setNote({ text: receiptText(receipt), ok: receipt.status === "accepted" });
    } catch (error) {
      setNote({ text: errorText(error), ok: false });
    } finally {
      setBusy(false);
      await queries.invalidateQueries({ queryKey: ["node"] });
    }
  }
  return { send, note, busy };
}

function Book({ market }: { market: MarketInfo }) {
  const book = useBook(market.id);
  const asks = [...(book.data?.asks ?? [])].reverse();
  const bids = book.data?.bids ?? [];
  const last = book.data?.trades.at(-1);
  return (
    <section className="panel">
      <h2>Order book</h2>
      <table className="book">
        <thead>
          <tr>
            <th>Price (ticks)</th>
            <th>Size (lots)</th>
          </tr>
        </thead>
        <tbody>
          {asks.map((level) => (
            <tr key={`a${level.price}`} className="ask">
              <td>{level.price.toString()}</td>
              <td>{level.qty.toString()}</td>
            </tr>
          ))}
          <tr className="mid">
            <td colSpan={2}>{last ? `Last ${last.price} × ${last.volume}` : "No trade yet"}</td>
          </tr>
          {bids.map((level) => (
            <tr key={`b${level.price}`} className="bid">
              <td>{level.price.toString()}</td>
              <td>{level.qty.toString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {book.isError && <p className="error">The node does not answer.</p>}
    </section>
  );
}

type Kind = "limit" | "post-only" | "ioc";

function OrderForm({
  account,
  chainId,
  info,
  market,
  epoch,
}: Props & { market: MarketInfo; epoch: number }) {
  const { send, note, busy } = useSend(account);
  const [isBuy, setIsBuy] = useState(true);
  const [price, setPrice] = useState(market.devPrice?.toString() ?? "");
  const [qty, setQty] = useState(market.minQty.toString());
  const [kind, setKind] = useState<Kind>("limit");
  const [reduceOnly, setReduceOnly] = useState(false);

  const parsedPrice = parseCount(price);
  const parsedQty = parseCount(qty);
  const sizeOk =
    parsedQty !== undefined && parsedQty >= market.minQty && parsedQty <= market.maxQty;
  const ready = parsedPrice !== undefined && sizeOk && !busy;

  async function submit() {
    if (parsedPrice === undefined || parsedQty === undefined) return;
    const now = BigInt(Math.floor(Date.now() / 1_000));
    const flags =
      (kind === "post-only" ? ORDER_FLAGS.POST_ONLY : 0) |
      (kind === "ioc" ? ORDER_FLAGS.IOC : 0) |
      (reduceOnly ? ORDER_FLAGS.REDUCE_ONLY : 0);
    const lifetime = kind === "ioc" ? ORDER_LIFETIME.immediate : ORDER_LIFETIME.resting;
    let vault: Address;
    try {
      vault = resolveVault(chainId, info);
    } catch (error) {
      window.alert(errorText(error));
      return;
    }
    await send(
      orderTypedData(chainId, vault, {
        account,
        signer: account,
        market: market.id,
        isBuy,
        price: parsedPrice,
        qty: parsedQty,
        flags,
        nonce: BigInt(Date.now()),
        epoch,
        deadline: now + BigInt(lifetime),
      }),
    );
  }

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
        Price (ticks)
        <input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} />
      </label>
      <label>
        Size (lots, {market.minQty.toString()} to {market.maxQty.toString()})
        <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>
      <label>
        Type
        <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          <option value="limit">Limit (good for 30 days)</option>
          <option value="post-only">Post only</option>
          <option value="ioc">Immediate or cancel</option>
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={reduceOnly}
          onChange={(e) => setReduceOnly(e.target.checked)}
        />
        Reduce only
      </label>
      <button type="button" className="primary" disabled={!ready} onClick={submit}>
        {busy ? "Waiting…" : `${isBuy ? "Buy" : "Sell"} ${market.name}`}
      </button>
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </section>
  );
}

function OpenOrders({ account, chainId, info, orders }: Props & { orders: OpenOrder[] }) {
  const { send, note, busy } = useSend(account);
  const name = (id: number) => info.markets.find((m) => m.id === id)?.name ?? `#${id}`;

  async function cancel(order: OpenOrder) {
    let vault: Address;
    try {
      vault = resolveVault(chainId, info);
    } catch (error) {
      window.alert(errorText(error));
      return;
    }
    await send(cancelTypedData(chainId, vault, { account, signer: account, nonce: order.nonce }));
  }

  return (
    <section className="panel">
      <h2>Open orders</h2>
      {orders.length === 0 ? (
        <p>None.</p>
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
            {orders.map((order) => (
              <tr key={order.nonce.toString()} className={order.isBuy ? "bid" : "ask"}>
                <td>{name(order.market)}</td>
                <td>{order.isBuy ? "Buy" : "Sell"}</td>
                <td>{order.price.toString()}</td>
                <td>{order.qty.toString()}</td>
                <td>
                  <button type="button" disabled={busy} onClick={() => cancel(order)}>
                    Cancel
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </section>
  );
}

function Holdings({
  account,
  info,
  snapshot,
}: {
  account: Address;
  info: NodeInfo;
  snapshot: AccountSnapshot | null | undefined;
}) {
  const [note, setNote] = useState<string>();
  const symbol = (id: number) => info.tokens.find((t) => t.id === id)?.symbol ?? `token ${id}`;
  const market = (id: number) => info.markets.find((m) => m.id === id)?.name ?? `#${id}`;
  const settlement = info.tokens.find((t) => t.id === info.settlementToken);

  async function faucet() {
    if (!settlement) return;
    try {
      await client.devDeposit(account, settlement.address, 10_000n * 10n ** BigInt(DECIMALS));
      setNote("Test deposit sent. It shows after the next micro-batch.");
    } catch (error) {
      setNote(errorText(error));
    }
  }

  return (
    <section className="panel">
      <h2>Account</h2>
      {snapshot ? (
        <>
          <ul className="plain">
            {snapshot.balances.map((b) => (
              <li key={b.token}>
                {formatUnits(b.amount, DECIMALS)} {symbol(b.token)}
              </li>
            ))}
            {snapshot.balances.length === 0 && <li>No balance.</li>}
          </ul>
          <ul className="plain">
            {snapshot.positions.map((p) => (
              <li key={p.market}>
                {market(p.market)}: {p.size.toString()} lots, cost {formatUnits(p.cost, DECIMALS)}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>This account has not deposited yet.</p>
      )}
      {info.dev && settlement && (
        <button type="button" onClick={faucet}>
          Get 10,000 test {settlement.symbol}
        </button>
      )}
      {note && <p aria-live="polite">{note}</p>}
    </section>
  );
}

/** Trading on a one-node development network. */
export function Trade({ account, chainId, info }: Props) {
  const [marketId, setMarketId] = useState(info.markets[0]?.id);
  const market = info.markets.find((m) => m.id === marketId);
  const snapshot = useAccount(account).data;

  if (!market) {
    return (
      <section className="panel">
        <h2>No market</h2>
        <p>The node lists no market.</p>
      </section>
    );
  }
  return (
    <div className="trade">
      <label className="market">
        Market
        <select value={market.id} onChange={(e) => setMarketId(Number(e.target.value))}>
          {info.markets.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid">
        <Book market={market} />
        <OrderForm
          key={market.id}
          account={account}
          chainId={chainId}
          info={info}
          market={market}
          epoch={snapshot?.cancelEpoch ?? 0}
        />
        <Holdings account={account} info={info} snapshot={snapshot} />
        <OpenOrders
          account={account}
          chainId={chainId}
          info={info}
          orders={snapshot?.orders ?? []}
        />
      </div>
    </div>
  );
}
