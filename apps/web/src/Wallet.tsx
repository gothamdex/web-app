import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { errorText, shortAddress } from "./format";
import { chainName, DEFAULT_CHAIN, isSupported } from "./wagmi";

export function Wallet() {
  const { address, chainId, status } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();

  if (status === "connected" && address) {
    return (
      <div className="wallet">
        {isSupported(chainId) ? (
          <span className="chip">{chainName(chainId)}</span>
        ) : (
          <button
            type="button"
            className="warn"
            disabled={switchChain.isPending}
            onClick={() => switchChain.mutate({ chainId: DEFAULT_CHAIN.id })}
          >
            Switch to {DEFAULT_CHAIN.name}
          </button>
        )}
        <span className="chip mono" title={address}>
          {shortAddress(address)}
        </span>
        <button type="button" onClick={() => disconnect.mutate()}>
          Disconnect
        </button>
        {switchChain.error && (
          <span className="error" role="alert">
            {errorText(switchChain.error)}
          </span>
        )}
      </div>
    );
  }

  // Wallets that announce themselves are listed by name. The unnamed entry is
  // for a wallet that does not, so it is only shown when nothing else is.
  const named = connectors.filter((connector) => connector.id !== "injected");
  const shown = named.length > 0 ? named : connectors;

  return (
    <div className="wallet">
      {shown.map((connector) => (
        <button
          key={connector.uid}
          type="button"
          className="primary"
          disabled={connect.isPending || status === "reconnecting"}
          onClick={() => connect.mutate({ connector })}
        >
          {connector.id === "injected" ? "Connect wallet" : `Connect ${connector.name}`}
        </button>
      ))}
      {connect.error && (
        <span className="error" role="alert">
          {errorText(connect.error)}
        </span>
      )}
    </div>
  );
}
