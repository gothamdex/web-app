import {
  AccessClient,
  batchManagerAbi,
  type ExitEvidence,
  escapeHatchAbi,
  exitEvidence,
  exitWaitsFor,
  type NodeInfo,
} from "@gothamdex/sdk";
import { useState } from "react";
import type { Address } from "viem";
import { usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { errorText } from "../format";
import type { ChainId } from "../wagmi";
import { useAccess } from "./nodes";
import type { Note } from "./send";

type Props = {
  account: Address;
  chainId: ChainId;
  hatch: Address;
  /** What the node in use says of the network, when one answers. */
  info: NodeInfo | undefined;
};

/**
 * The way out when the exchange is frozen: the account's funds are paid on
 * Ethereum by the escape hatch, against proofs any access node can serve.
 * The proofs are checked here against the roots the escape hatch holds
 * before the wallet is asked for anything, and the contract checks them
 * again. Shows nothing while the exchange runs.
 */
export function Escape({ account, chainId, hatch, info }: Props) {
  const { client: current } = useAccess();
  const reader = usePublicClient({ chainId });
  const write = useWriteContract();
  const [node, setNode] = useState("");
  const [found, setFound] = useState<ExitEvidence>();
  const [note, setNote] = useState<Note>();
  const [busy, setBusy] = useState(false);

  const read = { address: hatch, abi: escapeHatchAbi, chainId } as const;
  const manager = useReadContract({ ...read, functionName: "batchManager" });
  const at = { address: manager.data, abi: batchManagerAbi, chainId } as const;
  const chain = useReadContracts({
    contracts: [
      { ...at, functionName: "frozen" },
      { ...at, functionName: "tip" },
      { ...at, functionName: "finalizedTip" },
      { ...read, functionName: "begun" },
      { ...read, functionName: "sealedForExit" },
      { ...read, functionName: "vaultOpened" },
      { ...read, functionName: "exitAccountsRoot" },
      { ...read, functionName: "exitPricesRoot" },
      { ...read, functionName: "exited", args: [account] },
      { ...read, functionName: "LP_VAULT" },
    ],
    allowFailure: false,
    query: { enabled: manager.data !== undefined, refetchInterval: 30_000 },
  });

  if (!chain.data) return null;
  const [
    frozen,
    tip,
    finalizedTip,
    begun,
    sealed,
    vaultOpened,
    accountsRoot,
    pricesRoot,
    exited,
    lpVault,
  ] = chain.data;
  // While the exchange runs there is nothing to escape from.
  if (!frozen) return null;
  const waits = exitWaitsFor({ frozen, tip, finalizedTip, begun, sealed });
  const source = node.trim() === "" ? current : new AccessClient(node.trim());
  const symbol = (token: number) =>
    info?.tokens.find((t) => t.id === token)?.symbol ?? `token ${token}`;
  const market = (id: number) => info?.markets.find((m) => m.id === id)?.name ?? `market ${id}`;
  const needsVault = found !== undefined && found.holds.lpShares > 0n && !vaultOpened;

  async function check() {
    if (!source) {
      setNote({ text: "No access node answers. Type the address of one.", ok: false });
      return;
    }
    setBusy(true);
    setNote(undefined);
    setFound(undefined);
    try {
      setFound(await exitEvidence(source, account, accountsRoot, pricesRoot));
      setNote({ text: "The proofs hold against the roots on Ethereum.", ok: true });
    } catch (error) {
      setNote({ text: errorText(error), ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function send(what: "exit" | "openVault") {
    if (!reader || !source) return;
    setBusy(true);
    setNote(undefined);
    try {
      // The LP vault's own leaf is read once, by anyone, before its shares are paid.
      const proofs =
        what === "exit" ? found : await exitEvidence(source, lpVault, accountsRoot, pricesRoot);
      if (!proofs) return;
      const args = [proofs.leaf, proofs.siblings, proofs.prices, proofs.priceProofs] as const;
      // Tried first, so a call Ethereum would refuse costs nothing.
      await reader.simulateContract({ ...read, functionName: what, args, account });
      const hash = await write.mutateAsync({ ...read, functionName: what, args });
      setNote({ text: "Sent. Waiting for Ethereum to include it.", ok: true });
      const receipt = await reader.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction failed on Ethereum.");
      setNote({
        text:
          what === "exit"
            ? "Done. Your funds were paid to your address on Ethereum."
            : "Done. You can exit now.",
        ok: true,
      });
      await chain.refetch();
    } catch (error) {
      setNote({ text: errorText(error), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel wide">
      <h2>The exchange is frozen</h2>
      <p>
        Trading has stopped for good. Every account is paid on Ethereum what it held in the last
        state that became final, by a contract nobody controls. You need no server of ours for it:
        any access node can serve the proofs, and they are checked here and again on Ethereum.
      </p>
      {exited ? (
        <p className="ok">This account has exited: its funds were paid to its address.</p>
      ) : waits ? (
        <p className="hint">Exits are not open yet. {waits}</p>
      ) : (
        <>
          <label>
            Access node to ask (leave empty for the one in use)
            <input
              value={node}
              spellCheck={false}
              placeholder="https://"
              onChange={(e) => {
                setNode(e.target.value);
                setFound(undefined);
              }}
            />
          </label>
          <button type="button" disabled={busy} onClick={check}>
            {busy ? "Waiting…" : "Check what I am owed"}
          </button>
          {found && (
            <>
              <h3>What the last final state holds for you</h3>
              <table className="book">
                <tbody>
                  {found.holds.balances.map((held) => (
                    <tr key={held.token}>
                      <td>{symbol(held.token)}</td>
                      <td>{held.amount.toString()} (smallest units)</td>
                    </tr>
                  ))}
                  {found.holds.positions.map((position) => (
                    <tr key={position.market}>
                      <td>{market(position.market)}</td>
                      <td>{position.size.toString()} lots, closed at the last final price</td>
                    </tr>
                  ))}
                  {found.holds.lpShares > 0n && (
                    <tr>
                      <td>LP vault</td>
                      <td>{found.holds.lpShares.toString()} shares</td>
                    </tr>
                  )}
                </tbody>
              </table>
              <p className="hint">
                If the Vault holds less of a token than all accounts are owed, every account is paid
                the same share of it.
              </p>
              {needsVault ? (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => send("openVault")}
                >
                  First: open the LP vault (once, for everyone)
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => send("exit")}
                >
                  Exit to my address
                </button>
              )}
            </>
          )}
        </>
      )}
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </section>
  );
}
