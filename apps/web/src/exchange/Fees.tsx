import {
  type AccessAccount,
  type NodeInfo,
  setReferralSplitTypedData,
  setReferrerTypedData,
} from "@gothamdex/sdk";
import { useState } from "react";
import { type Address, formatUnits, getAddress, isAddress, isAddressEqual } from "viem";
import { deadlineIn, freshNonce, LIFETIME, useSend } from "./send";

type Props = {
  account: Address;
  chainId: number;
  info: NodeInfo;
  /** Decimals of the settlement token. */
  decimals: number;
  snapshot: AccessAccount | null | undefined;
};

/** A share in basis points as a percentage. */
function percent(bps: number): string {
  return `${(bps / 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
}

/** The referrer a link to the app names, when it names one. */
function linkedReferrer(): Address | undefined {
  const named = new URLSearchParams(window.location.search).get("ref");
  return named && isAddress(named) ? getAddress(named) : undefined;
}

/** The link that names `account` as the referrer. */
function referralLink(account: Address): string {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("ref", account);
  return url.toString();
}

/**
 * Where the account stands with the fees: its tier, the maker rebate, who
 * referred it, and what it shares with those it referred.
 */
export function Fees({ account, chainId, info, decimals, snapshot }: Props) {
  const { send, vault, note, busy } = useSend(account, chainId, info);
  const settlement = info.tokens.find((t) => t.id === info.settlementToken);
  const money = (amount: bigint) => `${formatUnits(amount, decimals)} ${settlement?.symbol ?? ""}`;
  const fees = snapshot?.fees;
  const rules = info.fees;
  const [referrer, setReferrer] = useState(() => linkedReferrer() ?? "");
  const [keep, setKeep] = useState<number>();
  const [copied, setCopied] = useState(false);

  const next = fees ? rules.tiers.find((tier) => tier.volume > fees.volume) : undefined;
  // The share of all maker volume the account made, in millionths.
  const made =
    fees && fees.allMakerVolume > 0n
      ? Number((fees.makerVolume * 1_000_000n) / fees.allMakerVolume)
      : 0;
  const keeps = keep ?? fees?.referrerShareBps ?? 0;
  const named = isAddress(referrer) ? getAddress(referrer) : undefined;
  const ownLink = referralLink(account);

  async function refer() {
    const to = vault();
    if (!to || !named) return;
    await send(
      setReferrerTypedData(chainId, to, {
        account,
        signer: account,
        referrer: named,
        nonce: freshNonce(),
        deadline: deadlineIn(LIFETIME.request),
      }),
    );
  }

  async function split() {
    const to = vault();
    if (!to) return;
    await send(
      setReferralSplitTypedData(chainId, to, {
        account,
        signer: account,
        referrerShareBps: keeps,
        nonce: freshNonce(),
        deadline: deadlineIn(LIFETIME.request),
      }),
    );
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(ownLink);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="panel wide">
      <h2>Fees</h2>
      {snapshot === null && <p>This account has not deposited yet.</p>}
      {fees && (
        <>
          <h3>Your tier</h3>
          <dl className="estimate">
            <div>
              <dt>Traded in the last 14 days (a spot trade counts twice)</dt>
              <dd>{money(fees.volume)}</dd>
            </div>
            <div>
              <dt>Taken off your fees</dt>
              <dd>{percent(fees.discountBps)}</dd>
            </div>
            {next && (
              <div>
                <dt>Next tier</dt>
                <dd>
                  {percent(next.discountBps)} off from {money(next.volume)}
                </dd>
              </div>
            )}
          </dl>
          {rules.tiers.length === 0 ? (
            <p className="hint">This network has no fee tiers: every account pays the same.</p>
          ) : (
            <table className="book">
              <thead>
                <tr>
                  <th>Traded in 14 days, from</th>
                  <th>Taken off the fees</th>
                </tr>
              </thead>
              <tbody>
                {rules.tiers.map((tier) => (
                  <tr key={tier.volume.toString()}>
                    <td>{money(tier.volume)}</td>
                    <td>{percent(tier.discountBps)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h3>Maker rebate</h3>
          {rules.makerRebateSharePpm === 0 ? (
            <p className="hint">This network pays no maker rebate.</p>
          ) : (
            <p>
              {fees.makerRebate
                ? "You get the maker rebate now: "
                : "You do not get the maker rebate now. It is for accounts that made at least "}
              {fees.makerRebate
                ? `no maker fee, and ${(rules.makerRebatePpm / 10_000).toLocaleString(undefined, { maximumFractionDigits: 4 })}% of each perp trade you make. `
                : `${(rules.makerRebateSharePpm / 10_000).toLocaleString(undefined, { maximumFractionDigits: 4 })}% of all maker volume of the last 14 days. `}
              You made {money(fees.makerVolume)}, which is{" "}
              {(made / 10_000).toLocaleString(undefined, { maximumFractionDigits: 4 })}% of all.
            </p>
          )}

          <h3>Referral</h3>
          <p className="hint">
            {percent(rules.referralBps)} of the taker fees of a referred account go to whoever
            referred it and back to the account itself.
          </p>
          {fees.referrer ? (
            <p>You were referred by {fees.referrer}. This cannot be changed.</p>
          ) : (
            <>
              <label>
                Who referred you (an address; it can be set once)
                <input
                  value={referrer}
                  spellCheck={false}
                  onChange={(e) => setReferrer(e.target.value.trim())}
                />
              </label>
              {named && isAddressEqual(named, account) && (
                <p className="error">An account cannot refer itself.</p>
              )}
              <button
                type="button"
                disabled={busy || !named || isAddressEqual(named, account)}
                onClick={refer}
              >
                Set my referrer
              </button>
            </>
          )}
          <label>
            Your referral link
            <input readOnly value={ownLink} onFocus={(e) => e.target.select()} />
          </label>
          <button type="button" onClick={copy}>
            {copied ? "Copied" : "Copy the link"}
          </button>
          <label>
            Of each referral you keep {percent(keeps)}; those you referred get back{" "}
            {percent(10_000 - keeps)}
            <input
              type="range"
              min={0}
              max={10_000}
              step={100}
              value={keeps}
              onChange={(e) => setKeep(Number(e.target.value))}
            />
          </label>
          <button
            type="button"
            disabled={busy || keep === undefined || keep === fees.referrerShareBps}
            onClick={split}
          >
            Set the split
          </button>
          <p className="hint">A new split counts from the next trade of those you referred.</p>

          {rules.ordersPerFill > 0 && (
            <>
              <h3>Orders that do not trade</h3>
              <p className="hint">
                Each day you may place {rules.freeOrders} orders, and {rules.ordersPerFill} more for
                each fill you had that day. Every order beyond that costs {money(rules.spamFee)}.
                Cancelling is always free.
              </p>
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
