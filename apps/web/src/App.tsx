import { FORMAT_VERSION } from "@gothamdex/sdk";
import { useConnection } from "wagmi";
import { Exchange } from "./exchange/Exchange";
import { AccessProvider, accessConfigured } from "./exchange/nodes";
import { NODE_URL, useNodeInfo } from "./node";
import { SignTest } from "./SignTest";
import { Trade } from "./Trade";
import { Wallet } from "./Wallet";
import { DEFAULT_CHAIN, isSupported } from "./wagmi";

export function App() {
  const { address, chainId, status } = useConnection();
  const connected = status === "connected" && address !== undefined;
  // With access nodes to reach, the app is the exchange; without, it talks
  // to one validator node of a development network.
  const registryChain = connected && isSupported(chainId) ? chainId : DEFAULT_CHAIN.id;
  const viaAccess = accessConfigured(registryChain);
  const node = useNodeInfo(!viaAccess);
  // Trading needs a node, and the wallet on the network of that node.
  const tradable = connected && node.data !== undefined && node.data.chainId === chainId;

  return (
    <div className="shell">
      <header className="bar">
        <span className="brand">GothamDEX</span>
        <span className="chip">testnet preview</span>
        <Wallet />
      </header>
      <main>
        {viaAccess ? (
          <AccessProvider chainId={registryChain}>
            <Exchange account={connected ? address : undefined} walletChainId={chainId} />
          </AccessProvider>
        ) : tradable && isSupported(chainId) ? (
          <Trade
            key={`${address}:${chainId}`}
            account={address}
            chainId={chainId}
            info={node.data}
          />
        ) : connected && isSupported(chainId) ? (
          <>
            <section className="panel">
              <h2>No node to trade on</h2>
              <p>
                {node.data
                  ? "The node is on another network than your wallet."
                  : `No node answers at ${NODE_URL}. You can still try how signing an order works.`}
              </p>
            </section>
            {/* Keyed so a result never outlives the account or network it was made for. */}
            <SignTest key={`${address}:${chainId}`} account={address} chainId={chainId} />
          </>
        ) : (
          <section className="panel">
            <h2>{connected ? "Wrong network" : "Connect a wallet"}</h2>
            <p>
              {connected
                ? `Switch your wallet to ${DEFAULT_CHAIN.name} to continue.`
                : "Trading is not open yet. You can connect a wallet and try how signing an order works."}
            </p>
          </section>
        )}
      </main>
      <footer>Format version {FORMAT_VERSION}</footer>
    </div>
  );
}
