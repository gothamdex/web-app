import {
  AccessClient,
  AccessStream,
  choose,
  type Probe,
  probe,
  type RegisteredNode,
  readRegistry,
} from "@gothamdex/sdk";
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Hex } from "viem";
import { usePublicClient } from "wagmi";
import { ACCESS_NODE_REGISTRY } from "../deployments";
import { type ChainId, DEFAULT_CHAIN } from "../wagmi";

/**
 * Access nodes the app knows without asking L1, separated by commas. The
 * testnet opens with this list; the registry adds to it once deployed.
 */
const FIXED: string[] = (import.meta.env.VITE_ACCESS_URLS ?? "")
  .split(",")
  .map((url: string) => url.trim().replace(/\/+$/, ""))
  .filter((url: string) => /^https?:\/\//.test(url));

/** Whether the app has any way to find an access node. */
export function accessConfigured(chainId: ChainId = DEFAULT_CHAIN.id): boolean {
  return FIXED.length > 0 || ACCESS_NODE_REGISTRY[chainId] !== undefined;
}

export type KnownNode = {
  url: string;
  /** The key the node registered on L1; `null` for a node of the fixed list. */
  pubkey: Hex | null;
};

/** A node is given up after this many checks in a row without an answer. */
const FAILURES_BEFORE_SWITCH = 2;
const CHECK_EVERY_MS = 5_000;

type Access = {
  nodes: KnownNode[];
  /** The last measurement of each node, by URL. */
  probes: ReadonlyMap<string, Probe>;
  current: KnownNode | undefined;
  /** Set when the user chose the node; the app still leaves a node that stops answering. */
  pinned: boolean;
  /** What the app last did by itself, for the user to read. */
  notice: string | undefined;
  client: AccessClient | undefined;
  stream: AccessStream | undefined;
  /** Uses this node, or the best one when `null`. */
  pick: (url: string | null) => void;
  measure: (toBest?: boolean) => Promise<void>;
};

const Context = createContext<Access | undefined>(undefined);

export function useAccess(): Access {
  const access = useContext(Context);
  if (!access) throw new Error("useAccess outside of AccessProvider");
  return access;
}

export function AccessProvider({ chainId, children }: { chainId: ChainId; children: ReactNode }) {
  const registry = ACCESS_NODE_REGISTRY[chainId];
  const reader = usePublicClient({ chainId });
  const registered = useQuery({
    queryKey: ["access", "registry", chainId, registry],
    queryFn: async (): Promise<RegisteredNode[]> =>
      registry && reader
        ? readRegistry(reader as unknown as Parameters<typeof readRegistry>[0], registry)
        : [],
    staleTime: 10 * 60_000,
    retry: 1,
  });

  const nodes = useMemo<KnownNode[]>(() => {
    const known = new Map<string, KnownNode>();
    for (const url of FIXED) known.set(url, { url, pubkey: null });
    for (const node of registered.data ?? []) {
      if (node.url) known.set(node.url, { url: node.url, pubkey: node.pubkey });
    }
    return [...known.values()];
  }, [registered.data]);

  const [probes, setProbes] = useState<ReadonlyMap<string, Probe>>(new Map());
  const [currentUrl, setCurrentUrl] = useState<string>();
  const [pinned, setPinned] = useState(false);
  const [notice, setNotice] = useState<string>();
  // What the timers read: they outlive a render.
  const state = useRef({ currentUrl });
  state.current = { currentUrl };

  /**
   * Measures every node. A node that works is left only for a dead one,
   * not for a faster one, because moving costs the user a reconnect;
   * `toBest` moves to the fastest all the same.
   */
  const measure = useCallback(
    async (toBest = false) => {
      if (nodes.length === 0) return;
      const urls = nodes.map((node) => node.url);
      const ranked = await choose(urls);
      setProbes(
        new Map(
          urls.map((url) => [
            url,
            ranked.find((p) => p.url === url) ?? { url, latencyMs: null, status: null },
          ]),
        ),
      );
      const now = state.current.currentUrl;
      const alive = ranked.some((p) => p.url === now);
      if (alive && !toBest) return;
      const best = ranked[0]?.url;
      if (best === undefined) {
        setNotice("No access node answers. Trying again.");
        return;
      }
      if (best === now) return;
      setNotice(
        now !== undefined && !alive
          ? `${new URL(now).host} stopped answering. Now using ${new URL(best).host}.`
          : undefined,
      );
      setPinned(false);
      setCurrentUrl(best);
    },
    [nodes],
  );

  useEffect(() => {
    void measure();
  }, [measure]);

  // Watches the node in use and looks for another when it is gone.
  useEffect(() => {
    let failures = 0;
    let stopped = false;
    const timer = setInterval(async () => {
      const url = state.current.currentUrl;
      if (url === undefined) {
        await measure();
        return;
      }
      const result = await probe(url);
      if (stopped) return;
      if (result.status?.synced) {
        failures = 0;
        setProbes((old) => new Map(old).set(url, result));
        return;
      }
      failures += 1;
      if (failures >= FAILURES_BEFORE_SWITCH) {
        failures = 0;
        await measure();
      }
    }, CHECK_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [measure]);

  const current = nodes.find((node) => node.url === currentUrl);
  const client = useMemo(
    () => (currentUrl === undefined ? undefined : new AccessClient(currentUrl)),
    [currentUrl],
  );
  const [stream, setStream] = useState<AccessStream>();
  useEffect(() => {
    if (currentUrl === undefined) {
      setStream(undefined);
      return;
    }
    const opened = new AccessStream(currentUrl);
    setStream(opened);
    return () => opened.close();
  }, [currentUrl]);

  const pick = useCallback(
    (url: string | null) => {
      setNotice(undefined);
      if (url === null) {
        setPinned(false);
        void measure(true);
        return;
      }
      setPinned(true);
      setCurrentUrl(url);
    },
    [measure],
  );

  const value = useMemo<Access>(
    () => ({ nodes, probes, current, pinned, notice, client, stream, pick, measure }),
    [nodes, probes, current, pinned, notice, client, stream, pick, measure],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Which access node the app uses, how fast each one answers, and a way to choose. */
export function NodeChooser() {
  const { nodes, probes, current, pinned, notice, pick, measure } = useAccess();
  const [busy, setBusy] = useState(false);
  const speed = (url: string): string => {
    const measured = probes.get(url);
    if (!measured) return "not measured";
    if (measured.latencyMs === null) return "no answer";
    return measured.status?.synced ? `${measured.latencyMs} ms` : "behind";
  };

  return (
    <section className="panel nodes">
      <h2>Access node</h2>
      <p>
        Access nodes are run by anyone. One cannot move your funds or change what you sign; it can
        only be slow or stop serving, and then the app uses another.
      </p>
      <label>
        Node
        <select
          value={pinned && current ? current.url : ""}
          onChange={(e) => pick(e.target.value === "" ? null : e.target.value)}
        >
          <option value="">
            Automatic{!pinned && current ? ` (${new URL(current.url).host})` : ""}
          </option>
          {nodes.map((node) => (
            <option key={node.url} value={node.url}>
              {new URL(node.url).host} · {speed(node.url)}
              {node.pubkey ? " · registered" : ""}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await measure();
          setBusy(false);
        }}
      >
        {busy ? "Measuring…" : "Measure again"}
      </button>
      {nodes.length === 0 && <p className="error">No access node is known.</p>}
      {notice && (
        <p className="error" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
