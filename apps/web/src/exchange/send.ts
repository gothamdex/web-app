import {
  type ActionKind,
  type NodeInfo,
  normalizeSignature,
  receiptSigned,
  signatureProblem,
} from "@gothamdex/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { useSignTypedData } from "wagmi";
import { resolveVault } from "../deployments";
import { errorText } from "../format";
import { PROBLEM_TEXT } from "../signing";
import { useAccess } from "./nodes";

/** Typed data of one of the messages, as the SDK builds it. */
export type Typed = {
  primaryType: ActionKind;
  message: object;
} & Parameters<typeof signatureProblem>[0];

export type Note = { text: string; ok: boolean };

/** How long an order stays good, in seconds. */
export const LIFETIME = {
  /** An order that may wait in the book, and a stop. */
  resting: 30 * 24 * 3_600,
  /** An order that trades at once or not at all. */
  immediate: 60,
  /** A request that is not an order: time enough to confirm it on a hardware wallet. */
  request: 600,
} as const;

/** The deadline of a message signed now. */
export function deadlineIn(seconds: number): bigint {
  return BigInt(Math.floor(Date.now() / 1_000) + seconds);
}

/** A number no message of the account used before: the time, which only grows. */
export function freshNonce(): bigint {
  return BigInt(Date.now());
}

/** Why the engine refused or closed an order, as the node names it. */
function reasonText(reason: unknown): string {
  if (typeof reason === "string") return reason.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  if (reason && typeof reason === "object" && "other" in reason) return `code ${reason.other}`;
  return "no reason given";
}

/**
 * Signs messages of an account and sends them through the access node in
 * use. The node only passes a message on: what the engine made of it
 * comes back in the stream, and is shown when it does.
 */
export function useSend(account: Address, chainId: number, info: NodeInfo) {
  const { client, current, stream } = useAccess();
  const sign = useSignTypedData();
  const [note, setNote] = useState<Note>();
  const [busy, setBusy] = useState(false);
  // The nonce of the message whose outcome is awaited.
  const awaited = useRef<bigint | undefined>(undefined);

  useEffect(() => {
    if (!stream) return;
    const channel = { channel: "account", account } as const;
    stream.subscribe(channel);
    const unlisten = stream.listen((event) => {
      if (event.type !== "account" || awaited.current === undefined) return;
      const nonce = event.fields.nonce;
      if (typeof nonce !== "string" || BigInt(nonce) !== awaited.current) return;
      if (event.change === "orderAccepted") {
        setNote({ text: "The exchange took the order.", ok: true });
      } else if (event.change === "orderRejected") {
        awaited.current = undefined;
        setNote({
          text: `The exchange refused it: ${reasonText(event.fields.reason)}.`,
          ok: false,
        });
      } else if (event.change === "orderClosed") {
        awaited.current = undefined;
        setNote({ text: `The order is closed: ${reasonText(event.fields.reason)}.`, ok: true });
      }
    });
    return () => {
      unlisten();
      stream.unsubscribe(channel);
    };
  }, [stream, account]);

  /** The Vault to sign for, or `undefined` after telling the user why there is none. */
  const vault = useCallback((): Address | undefined => {
    try {
      return resolveVault(chainId, info);
    } catch (error) {
      setNote({ text: errorText(error), ok: false });
      return undefined;
    }
  }, [chainId, info]);

  /** `nonce` names the order whose outcome the stream will bring. */
  const send = useCallback(
    async (typed: Typed, nonce?: bigint): Promise<boolean> => {
      if (!client) {
        setNote({ text: "No access node answers.", ok: false });
        return false;
      }
      setBusy(true);
      setNote(undefined);
      try {
        const signature = normalizeSignature(await sign.mutateAsync(typed as never));
        const problem = await signatureProblem(typed, signature, account);
        if (problem) throw new Error(PROBLEM_TEXT[problem]);
        awaited.current = nonce;
        const receipt = await client.submit(typed.primaryType, typed.message, signature);
        const signed = current?.pubkey
          ? await receiptSigned(chainId, receipt, current.pubkey)
          : false;
        setNote({
          text: signed
            ? "Sent. The node signed that it has your message."
            : "Sent. Waiting for the exchange.",
          ok: true,
        });
        return true;
      } catch (error) {
        awaited.current = undefined;
        setNote({ text: errorText(error), ok: false });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [client, current, sign, account, chainId],
  );

  return { send, vault, note, setNote, busy };
}
