import type { NodeInfo } from "@gothamdex/sdk";
import { useState } from "react";
import type { Address } from "viem";
import { escapeHatchOf } from "../deployments";
import { type ChainId, chainName, isSupported } from "../wagmi";
import { Account } from "./Account";
import { Chart } from "./Chart";
import { Escape } from "./Escape";
import { Fees } from "./Fees";
import { useDecimals, useInfo, useLiveAccount, useLiveBook } from "./live";
import { Book, Prices, Trades } from "./Market";
import { NodeChooser, useAccess } from "./nodes";
import { OrderForm } from "./OrderForm";
import { SpotForm } from "./SpotForm";
import { Transfers } from "./Transfers";

type Props = {
  /** The connected account, when its wallet is on the network of the exchange. */
  account: Address | undefined;
  chainId: ChainId;
  info: NodeInfo;
};

function Screen({ account, chainId, info }: Props) {
  const [marketId, setMarketId] = useState(info.markets[0]?.id);
  const [picked, setPicked] = useState<bigint>();
  const market = info.markets.find((m) => m.id === marketId);
  const settlement = info.tokens.find((t) => t.id === info.settlementToken);
  const decimals = useDecimals(settlement?.address, chainId);
  const book = useLiveBook(market?.id);
  const snapshot = useLiveAccount(account).data;

  if (!market) {
    return (
      <section className="panel">
        <h2>No market</h2>
        <p>The exchange lists no market.</p>
      </section>
    );
  }
  return (
    <div className="exchange">
      <div className="head">
        <label className="market">
          Market
          <select
            value={market.id}
            onChange={(e) => {
              setMarketId(Number(e.target.value));
              setPicked(undefined);
            }}
          >
            {info.markets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <Prices market={market} book={book} />
      </div>
      <div className="desk">
        <Chart key={market.id} market={market} />
        <Book market={market} decimals={decimals} book={book} onPick={setPicked} />
        <Trades market={market} decimals={decimals} />
        {account && market.spot ? (
          <SpotForm
            key={`${account}:${market.id}`}
            account={account}
            chainId={chainId}
            info={info}
            market={market}
            decimals={decimals}
            book={book}
            snapshot={snapshot}
            picked={picked}
          />
        ) : account ? (
          <OrderForm
            key={`${account}:${market.id}`}
            account={account}
            chainId={chainId}
            info={info}
            market={market}
            decimals={decimals}
            book={book}
            snapshot={snapshot}
            picked={picked}
          />
        ) : (
          <section className="panel">
            <h2>Place an order</h2>
            <p>Connect a wallet on the network of the exchange to trade.</p>
          </section>
        )}
      </div>
      {account && (
        <>
          <Account
            key={account}
            account={account}
            chainId={chainId}
            info={info}
            decimals={decimals}
            snapshot={snapshot}
            book={book}
          />
          <Transfers
            key={`funds:${account}`}
            account={account}
            chainId={chainId}
            info={info}
            snapshot={snapshot}
          />
          <Fees
            key={`fees:${account}`}
            account={account}
            chainId={chainId}
            info={info}
            decimals={decimals}
            snapshot={snapshot}
          />
        </>
      )}
    </div>
  );
}

/**
 * The exchange as an access node serves it. Market data shows without a
 * wallet; trading needs one on the network the node is on.
 */
export function Exchange({
  account,
  walletChainId,
}: {
  account: Address | undefined;
  walletChainId: number | undefined;
}) {
  const { current } = useAccess();
  const info = useInfo();
  const chain = info.data?.chainId;
  // The way out must not depend on an access node answering: it is found
  // by the network of the wallet alone.
  const hatch = walletChainId === undefined ? undefined : escapeHatchOf(walletChainId);

  return (
    <>
      {account && hatch && isSupported(walletChainId) && (
        <Escape
          key={`escape:${account}`}
          account={account}
          chainId={walletChainId}
          hatch={hatch}
          info={info.data?.chainId === walletChainId ? info.data : undefined}
        />
      )}
      {info.data && isSupported(chain) ? (
        <>
          {account && walletChainId !== chain && (
            <section className="panel">
              <p>Switch your wallet to {chainName(chain)} to trade.</p>
            </section>
          )}
          <Screen
            account={walletChainId === chain ? account : undefined}
            chainId={chain}
            info={info.data}
          />
        </>
      ) : info.data ? (
        <section className="panel">
          <h2>Wrong network</h2>
          <p>The access node serves a network this app does not work on.</p>
        </section>
      ) : (
        <section className="panel">
          <h2>{current ? "Loading the exchange…" : "Looking for an access node…"}</h2>
          {info.isError && <p className="error">The access node does not answer.</p>}
        </section>
      )}
      <NodeChooser />
    </>
  );
}
