// The whole signing path through a wallet that is not viem: wagmi sends the
// typed data of the SDK over JSON-RPC to anvil, whose signer is written in
// Rust. Runs only when an anvil node is given:
//
//   anvil --port 8546 &
//   VITE_ANVIL_RPC=http://127.0.0.1:8546 pnpm --filter @gothamdex/web test

import { defineChain } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { createConfig, http } from "wagmi";
import { connect, disconnect, signTypedData } from "wagmi/actions";
import { foundry } from "wagmi/chains";
import { mock } from "wagmi/connectors";
import { check, sampleTypedData } from "./signing";

const rpc: string | undefined = import.meta.env.VITE_ANVIL_RPC;

describe.skipIf(!rpc)("signing through a JSON-RPC wallet (anvil)", () => {
  // The first account of every anvil node.
  const account = mnemonicToAccount("test test test test test test test test test test test junk");

  it("gets the signature the SDK makes on its own", async () => {
    // The mock connector sends wallet requests to the RPC URL of the chain.
    const chain = defineChain({ ...foundry, rpcUrls: { default: { http: [rpc ?? ""] } } });
    const config = createConfig({
      chains: [chain],
      connectors: [mock({ accounts: [account.address] })],
      transports: { [chain.id]: http(rpc) },
    });
    const [connector] = config.connectors;
    if (!connector) throw new Error("no connector");
    await connect(config, { connector });

    const typed = sampleTypedData(foundry.id, account.address, 7n);
    const fromWallet = await signTypedData(config, typed);
    expect(fromWallet).toBe(await account.signTypedData(typed));
    expect(await check(typed, fromWallet, account.address)).toEqual({
      signature: fromWallet,
      problem: undefined,
    });

    await disconnect(config);
  });
});
