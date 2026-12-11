import { faucetAbi, type NodeInfo } from "@gothamdex/sdk";
import { useState } from "react";
import { type Address, formatUnits } from "viem";
import { usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { errorText } from "../format";
import type { ChainId } from "../wagmi";
import { useDecimals } from "./live";
import type { Note } from "./send";
import { timeText } from "./units";

type Props = {
  account: Address;
  chainId: ChainId;
  faucet: Address;
  token: NodeInfo["tokens"][number];
};

/** One test token of the faucet: what a claim gives, and when the wallet may claim. */
function Offer({ account, chainId, faucet, token }: Props) {
  const [note, setNote] = useState<Note>();
  const [busy, setBusy] = useState(false);
  const decimals = useDecimals(token.address, chainId);
  const reader = usePublicClient({ chainId });
  const write = useWriteContract();
  const amount = useReadContract({
    address: faucet,
    abi: faucetAbi,
    functionName: "amountOf",
    args: [token.address],
    chainId,
  });
  const next = useReadContract({
    address: faucet,
    abi: faucetAbi,
    functionName: "nextClaimAt",
    args: [token.address, account],
    chainId,
    query: { refetchInterval: 30_000 },
  });

  if (!amount.data) return null;
  const nextMs = next.data === undefined ? undefined : Number(next.data) * 1_000;
  const waits = nextMs !== undefined && nextMs > Date.now();

  async function claim() {
    if (!reader) return;
    setBusy(true);
    setNote(undefined);
    try {
      const hash = await write.mutateAsync({
        address: faucet,
        abi: faucetAbi,
        functionName: "claim",
        args: [token.address],
        chainId,
      });
      setNote({ text: "Sent. Waiting for Ethereum to include it.", ok: true });
      const receipt = await reader.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction failed on Ethereum.");
      setNote({ text: `${token.symbol} is in your wallet. Deposit it to trade.`, ok: true });
      await next.refetch();
    } catch (error) {
      setNote({ text: errorText(error), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" disabled={busy || waits || next.data === undefined} onClick={claim}>
        {busy ? "Waiting…" : `Get ${formatUnits(amount.data, decimals)} ${token.symbol}`}
      </button>
      {waits && nextMs !== undefined && (
        <p className="hint">
          You had {token.symbol} today. Again from {timeText(nextMs)}.
        </p>
      )}
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </>
  );
}

/**
 * Test tokens for a testnet: a fixed amount of each token per wallet and
 * day, minted by the faucet contract on L1. The tokens have no value.
 */
export function Faucet({
  account,
  chainId,
  faucet,
  info,
}: {
  account: Address;
  chainId: ChainId;
  faucet: Address;
  info: NodeInfo;
}) {
  return (
    <div>
      <h3>Test tokens</h3>
      <p className="hint">
        This is a test network: its tokens are worth nothing. Each wallet can get some of each once
        a day.
      </p>
      {info.tokens.map((token) => (
        <Offer
          key={token.address}
          account={account}
          chainId={chainId}
          faucet={faucet}
          token={token}
        />
      ))}
    </div>
  );
}
