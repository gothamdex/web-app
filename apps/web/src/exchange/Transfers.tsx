import {
  type AccessAccount,
  type GrantedWithdrawal,
  lpDepositTypedData,
  lpWithdrawTypedData,
  type NodeInfo,
  vaultAbi,
  withdrawArgs,
  withdrawTypedData,
} from "@gothamdex/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type Address, erc20Abi, formatUnits, isAddress, isAddressEqual } from "viem";
import { usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { faucetOf, resolveVault } from "../deployments";
import { errorText } from "../format";
import type { ChainId } from "../wagmi";
import { Faucet } from "./Faucet";
import { useDecimals, useWithdrawals } from "./live";
import { useAccess } from "./nodes";
import { deadlineIn, freshNonce, LIFETIME, type Note, useSend } from "./send";
import { parseAmount } from "./units";

type Props = {
  account: Address;
  chainId: ChainId;
  info: NodeInfo;
  snapshot: AccessAccount | null | undefined;
};

function vaultOf(chainId: number, info: NodeInfo): Address | undefined {
  try {
    return resolveVault(chainId, info);
  } catch {
    return undefined;
  }
}

function TokenSelect({
  info,
  value,
  onChange,
}: {
  info: NodeInfo;
  value: Address | undefined;
  onChange: (token: Address) => void;
}) {
  return (
    <label>
      Token
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value as Address)}>
        {info.tokens.map((token) => (
          <option key={token.address} value={token.address}>
            {token.symbol}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Moves a token from the wallet into the Vault on L1. */
function Deposit({ account, chainId, info }: Props) {
  const vault = vaultOf(chainId, info);
  const [token, setToken] = useState<Address | undefined>(info.tokens[0]?.address);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState<Note>();
  const [busy, setBusy] = useState(false);
  const decimals = useDecimals(token, chainId);
  const reader = usePublicClient({ chainId });
  const write = useWriteContract();
  const symbol = info.tokens.find((t) => t.address === token)?.symbol ?? "";

  const held = useReadContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account],
    chainId,
    query: { enabled: token !== undefined, refetchInterval: 10_000 },
  });
  const allowance = useReadContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [account, vault ?? account],
    chainId,
    query: { enabled: token !== undefined && vault !== undefined },
  });
  const allowed = useReadContract({
    address: vault,
    abi: vaultAbi,
    functionName: "tokenAllowed",
    args: [token ?? account],
    chainId,
    query: { enabled: token !== undefined && vault !== undefined },
  });

  const parsed = parseAmount(amount, decimals);
  const enough = parsed !== undefined && held.data !== undefined && parsed <= held.data;
  const approved = parsed !== undefined && allowance.data !== undefined && parsed <= allowance.data;
  const ready =
    vault !== undefined && token !== undefined && enough && allowed.data === true && !busy;

  async function run(what: "approve" | "deposit") {
    if (!vault || !token || parsed === undefined || !reader) return;
    setBusy(true);
    setNote(undefined);
    try {
      // The Vault is allowed to take this deposit and no more.
      const hash =
        what === "approve"
          ? await write.mutateAsync({
              address: token,
              abi: erc20Abi,
              functionName: "approve",
              args: [vault, parsed],
              chainId,
            })
          : await write.mutateAsync({
              address: vault,
              abi: vaultAbi,
              functionName: "deposit",
              args: [token, parsed],
              chainId,
            });
      setNote({ text: "Sent. Waiting for Ethereum to include it.", ok: true });
      const receipt = await reader.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction failed on Ethereum.");
      if (what === "approve") {
        setNote({ text: "Approved. You can deposit now.", ok: true });
      } else {
        setAmount("");
        setNote({
          text: "The deposit is on Ethereum. The exchange credits it once the validators have seen it settle there, which takes some minutes.",
          ok: true,
        });
      }
      await Promise.all([allowance.refetch(), held.refetch()]);
    } catch (error) {
      setNote({ text: errorText(error), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h3>Deposit</h3>
      <TokenSelect info={info} value={token} onChange={setToken} />
      <label>
        Amount ({symbol}
        {held.data === undefined ? "" : `, ${formatUnits(held.data, decimals)} in your wallet`})
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      {vault === undefined && <p className="error">Deposits are not open on this network yet.</p>}
      {allowed.data === false && <p className="error">The exchange does not take this token.</p>}
      {parsed !== undefined && held.data !== undefined && !enough && (
        <p className="error">Your wallet holds less than that.</p>
      )}
      {approved ? (
        <button type="button" className="primary" disabled={!ready} onClick={() => run("deposit")}>
          {busy ? "Waiting…" : "Deposit"}
        </button>
      ) : (
        <button type="button" className="primary" disabled={!ready} onClick={() => run("approve")}>
          {busy ? "Waiting…" : `Approve ${symbol} for this deposit`}
        </button>
      )}
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </div>
  );
}

/** Asks the exchange for a withdrawal, and collects granted ones on L1. */
function Withdraw({ account, chainId, info, snapshot }: Props) {
  const vault = vaultOf(chainId, info);
  const { client } = useAccess();
  const { send, vault: signFor, note, setNote, busy } = useSend(account, chainId, info);
  const [token, setToken] = useState<Address | undefined>(info.tokens[0]?.address);
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState<string>(account);
  const [claiming, setClaiming] = useState<bigint>();
  const decimals = useDecimals(token, chainId);
  const granted = useWithdrawals(account);
  const reader = usePublicClient({ chainId });
  const write = useWriteContract();
  const queries = useQueryClient();

  const balance = snapshot?.balances.find((b) => token && isAddressEqual(b.token, token));
  const free = balance ? balance.total - balance.reserved : 0n;
  const parsed = parseAmount(amount, decimals);
  const symbolOf = (address: Address) =>
    info.tokens.find((t) => isAddressEqual(t.address, address))?.symbol ?? "tokens";
  const list = granted.data?.withdrawals ?? [];
  const final = granted.data?.finalizedBatch ?? null;

  const paid = useReadContracts({
    contracts: list.map((w) => ({
      address: vault,
      abi: vaultAbi,
      functionName: "isWithdrawn" as const,
      args: [w.index] as const,
      chainId,
    })),
    query: { enabled: vault !== undefined && list.length > 0, refetchInterval: 15_000 },
  });

  async function request() {
    if (!token || parsed === undefined || !isAddress(to)) return;
    const signVault = signFor();
    if (!signVault) return;
    const sent = await send(
      withdrawTypedData(chainId, signVault, {
        account,
        signer: account,
        token,
        amount: parsed,
        to,
        nonce: freshNonce(),
        deadline: deadlineIn(LIFETIME.request),
      }),
    );
    if (sent) {
      setAmount("");
      setNote({
        text: "Sent. Once the exchange grants it, it is listed below, and can be collected when its batch is final on Ethereum.",
        ok: true,
      });
    }
  }

  /** Collects a granted withdrawal on L1. The Vault checks the proof; the node is not trusted. */
  async function claim(withdrawal: GrantedWithdrawal) {
    if (!vault || !client || !reader) return;
    setClaiming(withdrawal.index);
    setNote(undefined);
    try {
      const proof = await client.withdrawalProof(withdrawal.batchId, account, withdrawal.index);
      if (!proof) throw new Error("The node has no proof for this withdrawal yet.");
      const args = withdrawArgs(account, withdrawal, proof);
      // Tried first without sending: a proof that does not hold costs no gas.
      await reader.simulateContract({
        address: vault,
        abi: vaultAbi,
        functionName: "withdraw",
        args,
        account,
      });
      const hash = await write.mutateAsync({
        address: vault,
        abi: vaultAbi,
        functionName: "withdraw",
        args,
        chainId,
      });
      setNote({ text: "Sent. Waiting for Ethereum to include it.", ok: true });
      const receipt = await reader.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction failed on Ethereum.");
      setNote({ text: "Paid out on Ethereum.", ok: true });
      await paid.refetch();
      await queries.invalidateQueries({ queryKey: ["access", client.base, "withdrawals"] });
    } catch (error) {
      setNote({ text: errorText(error), ok: false });
    } finally {
      setClaiming(undefined);
    }
  }

  return (
    <div>
      <h3>Withdraw</h3>
      <TokenSelect info={info} value={token} onChange={setToken} />
      <label>
        Amount ({formatUnits(free, decimals)} free)
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>
        Pay to (an address on Ethereum)
        <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} />
      </label>
      {!isAddress(to) && <p className="error">That is not an address.</p>}
      {parsed !== undefined && parsed > free && (
        <p className="error">That is more than your free balance.</p>
      )}
      <button
        type="button"
        className="primary"
        disabled={busy || parsed === undefined || parsed > free || !isAddress(to) || !snapshot}
        onClick={request}
      >
        {busy ? "Waiting for your wallet…" : "Ask for the withdrawal"}
      </button>

      <h3>Granted withdrawals</h3>
      {list.length === 0 ? (
        <p>None.</p>
      ) : (
        <table className="book">
          <thead>
            <tr>
              <th>Amount</th>
              <th>To</th>
              <th>State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((w, i) => {
              const isPaid = paid.data?.[i]?.result === true;
              const isFinal = final !== null && w.batchId <= final;
              return (
                <tr key={w.index.toString()}>
                  <td>
                    {/* Shown with the decimals of the token chosen above when it is that token. */}
                    {token && isAddressEqual(w.token, token)
                      ? formatUnits(w.amount, decimals)
                      : w.amount.toString()}{" "}
                    {symbolOf(w.token)}
                  </td>
                  <td className="mono" title={w.to}>
                    {w.to.slice(0, 6)}…{w.to.slice(-4)}
                  </td>
                  <td>
                    {isPaid
                      ? "Paid"
                      : isFinal
                        ? "Ready to collect"
                        : `Waiting for batch ${w.batchId} to be final on Ethereum`}
                  </td>
                  <td>
                    {!isPaid && isFinal && (
                      <button
                        type="button"
                        disabled={claiming !== undefined || vault === undefined}
                        onClick={() => claim(w)}
                      >
                        {claiming === w.index ? "Waiting…" : "Collect"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </div>
  );
}

/** Shares of the LP vault, which quotes in the markets and takes over liquidated positions. */
function LpVault({ account, chainId, info, snapshot }: Props) {
  const { send, vault, note, busy } = useSend(account, chainId, info);
  const settlement = info.tokens.find((t) => t.id === info.settlementToken);
  const decimals = useDecimals(settlement?.address, chainId);
  const [amount, setAmount] = useState("");
  const [shares, setShares] = useState("");
  const balance = snapshot?.balances.find(
    (b) => settlement && isAddressEqual(b.token, settlement.address),
  );
  const free = balance ? balance.total - balance.reserved : 0n;
  const held = snapshot?.lpShares ?? 0n;
  const leaving = snapshot?.lpSharesLeaving ?? 0n;
  const parsedAmount = parseAmount(amount, decimals);
  const parsedShares = parseAmount(shares, decimals);

  async function deposit() {
    const to = vault();
    if (!to || parsedAmount === undefined) return;
    const sent = await send(
      lpDepositTypedData(chainId, to, {
        account,
        signer: account,
        amount: parsedAmount,
        nonce: freshNonce(),
        deadline: deadlineIn(LIFETIME.request),
      }),
    );
    if (sent) setAmount("");
  }

  async function withdraw() {
    const to = vault();
    if (!to || parsedShares === undefined) return;
    const sent = await send(
      lpWithdrawTypedData(chainId, to, {
        account,
        signer: account,
        shares: parsedShares,
        nonce: freshNonce(),
        deadline: deadlineIn(LIFETIME.request),
      }),
    );
    if (sent) setShares("");
  }

  return (
    <div>
      <h3>LP vault</h3>
      <p>
        The vault quotes in the markets and takes over liquidated positions. Its shares gain and
        lose with it: you can get back less than you put in. Shares are paid out after a waiting
        time, and only while the vault has free funds.
      </p>
      <p>
        Your shares: {formatUnits(held, decimals)}
        {leaving > 0n ? `, of them ${formatUnits(leaving, decimals)} waiting to be paid out` : ""}
      </p>
      <label>
        Put in ({settlement?.symbol ?? ""}, {formatUnits(free, decimals)} free)
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <button
        type="button"
        disabled={busy || parsedAmount === undefined || parsedAmount > free}
        onClick={deposit}
      >
        Buy shares
      </button>
      <label>
        Shares to give back
        <input inputMode="decimal" value={shares} onChange={(e) => setShares(e.target.value)} />
      </label>
      <button
        type="button"
        disabled={
          busy || parsedShares === undefined || parsedShares > held - leaving || leaving > 0n
        }
        onClick={withdraw}
      >
        Ask to be paid out
      </button>
      {leaving > 0n && <p className="hint">One request at a time: wait until it is paid.</p>}
      <p className={note?.ok ? "ok" : "error"} aria-live="polite">
        {note?.text}
      </p>
    </div>
  );
}

export function Transfers(props: Props) {
  const faucet = faucetOf(props.chainId);
  return (
    <section className="panel wide transfers">
      <h2>Funds</h2>
      <div className="columns">
        {faucet && (
          <Faucet
            account={props.account}
            chainId={props.chainId}
            faucet={faucet}
            info={props.info}
          />
        )}
        <Deposit {...props} />
        <Withdraw {...props} />
        <LpVault {...props} />
      </div>
    </section>
  );
}
