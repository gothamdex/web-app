import { NodeClient } from "@gothamdex/sdk";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";

/** The node the app talks to. Set `VITE_NODE_URL` to change it. */
export const NODE_URL: string = import.meta.env.VITE_NODE_URL ?? "http://127.0.0.1:8645";

export const client = new NodeClient(NODE_URL);

/** What the network is. Asked once: it does not change while a node runs. */
export function useNodeInfo(enabled = true) {
  return useQuery({
    queryKey: ["node", "info"],
    queryFn: () => client.info(),
    enabled,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useBook(market: number | undefined) {
  return useQuery({
    queryKey: ["node", "book", market],
    queryFn: () => client.book(market ?? 0),
    enabled: market !== undefined,
    refetchInterval: 500,
  });
}

export function useAccount(address: Address | undefined) {
  return useQuery({
    queryKey: ["node", "account", address],
    queryFn: () => client.account(address as Address),
    enabled: address !== undefined,
    refetchInterval: 1_000,
  });
}
