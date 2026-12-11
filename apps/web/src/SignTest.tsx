import { useState } from "react";
import type { Address } from "viem";
import { useSignTypedData } from "wagmi";
import { errorText } from "./format";
import { type Checked, check, PROBLEM_TEXT, sampleTypedData } from "./signing";
import type { ChainId } from "./wagmi";

type Outcome = Checked | { error: string };

/** Lets a user try the signing path of their wallet with an order no node accepts. */
export function SignTest({ account, chainId }: { account: Address; chainId: ChainId }) {
  const sign = useSignTypedData();
  const [outcome, setOutcome] = useState<Outcome>();

  async function onSign() {
    setOutcome(undefined);
    const typed = sampleTypedData(chainId, account, BigInt(Date.now()));
    try {
      setOutcome(await check(typed, await sign.mutateAsync(typed), account));
    } catch (error) {
      setOutcome({ error: errorText(error) });
    }
  }

  return (
    <section className="panel">
      <h2>Try signing an order</h2>
      <p>
        Your wallet will show a sample order and ask you to sign it. Nothing is sent anywhere, and
        the sample can never be traded: it has already expired and names no real exchange contract.
      </p>
      <button type="button" className="primary" disabled={sign.isPending} onClick={onSign}>
        {sign.isPending ? "Waiting for the wallet…" : "Sign a sample order"}
      </button>
      <div aria-live="polite">
        {outcome && "error" in outcome && <p className="error">{outcome.error}</p>}
        {outcome && "signature" in outcome && (
          <>
            {outcome.problem ? (
              <p className="error">{PROBLEM_TEXT[outcome.problem]}</p>
            ) : (
              <p className="ok">Signed. The signature is by your account and in the right form.</p>
            )}
            <code className="signature">{outcome.signature}</code>
          </>
        )}
      </div>
    </section>
  );
}
