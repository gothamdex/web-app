import { createConfig, http } from "wagmi";
import { foundry, sepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";

/** The public testnet. A wallet on another network is asked to switch to it. */
export const DEFAULT_CHAIN = sepolia;

/**
 * Wallet connection. `injected` covers browser wallets, including every one
 * that announces itself through EIP-6963. `foundry` is the local anvil chain
 * used in development.
 */
export const config = createConfig({
  chains: [sepolia, foundry],
  connectors: [injected()],
  transports: {
    [sepolia.id]: http(),
    [foundry.id]: http(),
  },
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}

/** Chain ids the app works on. */
export type ChainId = (typeof config)["chains"][number]["id"];

export function isSupported(chainId: number | undefined): chainId is ChainId {
  return config.chains.some((chain) => chain.id === chainId);
}

export function chainName(chainId: ChainId): string {
  return config.chains.find((chain) => chain.id === chainId)?.name ?? String(chainId);
}
