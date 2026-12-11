/**
 * Choosing an access node. Anyone can register one on L1, so the list is
 * not a list of nodes to trust: a node cannot move funds or change what a
 * user signs, but it can be slow, behind, or refuse to serve. The app
 * measures the nodes and uses the fastest one that keeps up, and moves on
 * when that one stops answering.
 */

import type { Address, Hex } from "viem";
import { AccessClient, type AccessStatus } from "./access";
import { accessNodeRegistryAbi } from "./l1";

export type RegisteredNode = {
  operator: Address;
  /** Ed25519 key that signs the node's receipts. */
  pubkey: Hex;
  registeredAt: bigint;
  /** The domain name the node registered. */
  discovery: string;
  /** Where the app reaches the node; `null` when `discovery` is not a domain name. */
  url: string | null;
};

/** What reads a contract: a viem public client. */
type Reader = {
  readContract(args: {
    address: Address;
    abi: typeof accessNodeRegistryAbi;
    functionName: "list";
    args: readonly [bigint, bigint];
  }): Promise<unknown>;
};

const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const DOMAIN = new RegExp(`^(${LABEL}\\.)+[a-z]{2,63}$`);

/**
 * The address of a node, from the domain name it registered. Only a plain
 * domain name is taken, and only over TLS: the registry is open to
 * anyone, so what it holds is never used as a URL as it stands.
 */
export function nodeUrl(discovery: string): string | null {
  const name = discovery.trim().toLowerCase();
  if (name.length > 253 || !DOMAIN.test(name)) return null;
  return `https://${name}`;
}

/** The access nodes registered on L1, in the order they registered. */
export async function readRegistry(
  reader: Reader,
  registry: Address,
  most = 200,
): Promise<RegisteredNode[]> {
  const nodes: RegisteredNode[] = [];
  const page = 50n;
  for (let from = 0n; nodes.length < most; from += page) {
    const [operators, entries] = (await reader.readContract({
      address: registry,
      abi: accessNodeRegistryAbi,
      functionName: "list",
      args: [from, page],
    })) as [Address[], { pubkey: Hex; registeredAt: bigint; discovery: string }[]];
    operators.forEach((operator, i) => {
      const entry = entries[i];
      if (!entry) return;
      nodes.push({
        operator,
        pubkey: entry.pubkey,
        registeredAt: entry.registeredAt,
        discovery: entry.discovery,
        url: nodeUrl(entry.discovery),
      });
    });
    if (BigInt(operators.length) < page) break;
  }
  return nodes.slice(0, most);
}

export type Probe = {
  url: string;
  /** Time of one status request, in milliseconds; `null` when the node did not answer. */
  latencyMs: number | null;
  status: AccessStatus | null;
};

/** Asks a node for its status once and times the answer. */
export async function probe(
  url: string,
  timeoutMs = 3_000,
  fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<Probe> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  const started = performance.now();
  try {
    const status = await new AccessClient(url, fetcher).status(abort.signal);
    return { url, latencyMs: Math.round(performance.now() - started), status };
  } catch {
    return { url, latencyMs: null, status: null };
  } finally {
    clearTimeout(timer);
  }
}

/** How many rounds a node may be behind the furthest one and still be used. */
export const MAX_ROUNDS_BEHIND = 50n;

/**
 * The nodes worth using, best first: those that answer, say they are in
 * step, and are not far behind the furthest one; among them the fastest.
 * A node that claims a round far ahead of every other gains nothing by it
 * but being measured against itself.
 */
export function rank(probes: Probe[]): Probe[] {
  const alive = probes.filter(
    (p): p is Probe & { latencyMs: number; status: AccessStatus } =>
      p.latencyMs !== null && p.status?.synced === true,
  );
  if (alive.length === 0) return [];
  const rounds = alive.map((p) => p.status.round).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  // The median, so one node that lies about its round does not rule the others out.
  const middle = rounds[Math.floor((rounds.length - 1) / 2)] ?? 0n;
  return alive
    .filter((p) => p.status.round + MAX_ROUNDS_BEHIND >= middle)
    .sort((a, b) => a.latencyMs - b.latencyMs);
}

/** Measures every node at once and ranks them. */
export async function choose(
  urls: string[],
  timeoutMs = 3_000,
  fetcher?: typeof fetch,
): Promise<Probe[]> {
  const unique = [...new Set(urls)];
  return rank(await Promise.all(unique.map((url) => probe(url, timeoutMs, fetcher))));
}
