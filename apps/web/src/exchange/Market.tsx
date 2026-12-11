import { type AccessBook, type MarketInfo, priceText, sizeText, units } from "@gothamdex/sdk";
import { useLiveTrades } from "./live";

const ROWS = 12;

type Props = { market: MarketInfo; decimals: number };

/** The prices of a market in one line. */
export function Prices({ market, book }: { market: MarketInfo; book: AccessBook | undefined }) {
  const show = (ticks: bigint | null | undefined) =>
    ticks == null ? "–" : priceText(market, ticks);
  if (market.spot) {
    // A spot market has no mark price and no open interest.
    return (
      <dl className="stats">
        <div>
          <dt>Reference</dt>
          <dd>{show(book?.oraclePrice)}</dd>
        </div>
        <div>
          <dt>Last</dt>
          <dd>{show(book?.lastPrice)}</dd>
        </div>
      </dl>
    );
  }
  return (
    <dl className="stats">
      <div>
        <dt>Mark</dt>
        <dd>{show(book?.markPrice)}</dd>
      </div>
      <div>
        <dt>Oracle</dt>
        <dd>{show(book?.oraclePrice)}</dd>
      </div>
      <div>
        <dt>Last</dt>
        <dd>{show(book?.lastPrice)}</dd>
      </div>
      <div>
        <dt>Open interest (lots)</dt>
        <dd>{book ? book.openInterest.toString() : "–"}</dd>
      </div>
    </dl>
  );
}

export function Book({
  market,
  decimals,
  book,
  onPick,
}: Props & { book: AccessBook | undefined; onPick: (price: bigint) => void }) {
  const unit = units(market);
  // The best prices meet in the middle: asks are listed from the far one down.
  const asks = (book?.asks ?? []).slice(0, ROWS).reverse();
  const bids = (book?.bids ?? []).slice(0, ROWS);
  const bestAsk = book?.asks[0]?.price;
  const bestBid = book?.bids[0]?.price;
  const spread =
    bestAsk !== undefined && bestBid !== undefined && bestAsk > bestBid
      ? priceText(market, bestAsk - bestBid)
      : undefined;

  const row = (side: "ask" | "bid", level: { price: bigint; qty: bigint }) => (
    <tr key={`${side}${level.price}`} className={side}>
      <td>
        <button type="button" className="link" onClick={() => onPick(level.price)}>
          {priceText(market, level.price)}
        </button>
      </td>
      <td>{sizeText(market, level.qty, decimals)}</td>
    </tr>
  );

  return (
    <section className="panel">
      <h2>Order book</h2>
      <table className="book">
        <thead>
          <tr>
            <th>Price ({unit.price})</th>
            <th>Size ({unit.size})</th>
          </tr>
        </thead>
        <tbody>
          {asks.map((level) => row("ask", level))}
          <tr className="mid">
            <td colSpan={2}>
              {book === undefined
                ? "Loading…"
                : spread === undefined
                  ? "One side is empty"
                  : `Spread ${spread}`}
            </td>
          </tr>
          {bids.map((level) => row("bid", level))}
        </tbody>
      </table>
    </section>
  );
}

export function Trades({ market, decimals }: Props) {
  const trades = useLiveTrades(market.id);
  const unit = units(market);
  return (
    <section className="panel">
      <h2>Recent trades</h2>
      {trades.length === 0 ? (
        <p>None yet.</p>
      ) : (
        <table className="book">
          <thead>
            <tr>
              <th>Price ({unit.price})</th>
              <th>Size ({unit.size})</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {trades.slice(0, 2 * ROWS).map((trade) => (
              <tr key={trade.seq.toString()} className={trade.takerIsBuy ? "bid" : "ask"}>
                <td>{priceText(market, trade.price)}</td>
                <td>{sizeText(market, trade.qty, decimals)}</td>
                <td>{new Date(trade.timeMs).toLocaleTimeString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
