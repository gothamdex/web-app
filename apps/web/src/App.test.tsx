// @vitest-environment jsdom

// The shell as a user meets it, with wagmi's mock wallet in place of a
// browser wallet. The last test signs for real and needs an anvil node (see
// wallet.anvil.test.ts).

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type Chain, defineChain } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { createConfig, http, WagmiProvider } from "wagmi";
import { foundry, mainnet } from "wagmi/chains";
import { type MockParameters, mock } from "wagmi/connectors";
import { App } from "./App";
import { shortAddress } from "./format";
import type { config as appConfig } from "./wagmi";

const rpc: string | undefined = import.meta.env.VITE_ANVIL_RPC;
// The first account of every anvil node.
const account = mnemonicToAccount("test test test test test test test test test test test junk");
const local = defineChain({
  ...foundry,
  rpcUrls: { default: { http: [rpc ?? "http://127.0.0.1:8545"] } },
});

function show(chain: Chain, features?: MockParameters["features"]) {
  const config = createConfig({
    chains: [chain],
    connectors: [mock({ accounts: [account.address], features })],
    transports: { [chain.id]: http() },
    storage: null,
  });
  render(
    <WagmiProvider config={config as unknown as typeof appConfig} reconnectOnMount={false}>
      <QueryClientProvider client={new QueryClient()}>
        <App />
      </QueryClientProvider>
    </WagmiProvider>,
  );
}

const connect = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "Connect Mock Connector" }));

afterEach(cleanup);

describe("the app shell", () => {
  it("offers to connect and shows no signing before that", async () => {
    show(local);
    await screen.findByRole("heading", { name: "Connect a wallet" });
    await screen.findByRole("button", { name: "Connect Mock Connector" });
    expect(screen.queryByRole("button", { name: "Sign a sample order" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("shows the account and network once connected, and forgets them on disconnect", async () => {
    show(local);
    await connect();
    await screen.findByText(shortAddress(account.address));
    await screen.findByText(local.name);
    await screen.findByRole("button", { name: "Sign a sample order" });

    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await screen.findByRole("heading", { name: "Connect a wallet" });
    expect(screen.queryByText(shortAddress(account.address))).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign a sample order" })).toBeNull();
  });

  it("says why a connection failed", async () => {
    show(local, { connectError: true });
    await connect();
    expect((await screen.findByRole("alert")).textContent).toBe("User rejected the request.");
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("does not let a wallet on another network sign", async () => {
    show(mainnet);
    await connect();
    await screen.findByRole("heading", { name: "Wrong network" });
    await screen.findByRole("button", { name: "Switch to Sepolia" });
    await screen.findByText(shortAddress(account.address));
    expect(screen.queryByRole("button", { name: "Sign a sample order" })).toBeNull();

    // The test wallet has no Sepolia, so the switch fails: the user is told.
    fireEvent.click(screen.getByRole("button", { name: "Switch to Sepolia" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/chain/i);
    expect(screen.queryByRole("button", { name: "Sign a sample order" })).toBeNull();
  });

  it("shows no signature when the user refuses in the wallet", async () => {
    show(local, { signTypedDataError: true });
    await connect();
    fireEvent.click(await screen.findByRole("button", { name: "Sign a sample order" }));
    await screen.findByText("User rejected the request.");
    expect(screen.queryByText(/^Signed\./)).toBeNull();
    expect(document.querySelector(".signature")).toBeNull();
  });

  it.skipIf(!rpc)("signs the sample order and confirms the signature (anvil)", async () => {
    show(local);
    await connect();
    fireEvent.click(await screen.findByRole("button", { name: "Sign a sample order" }));
    await screen.findByText(/^Signed\. The signature is by your account/);
    expect(document.querySelector(".signature")?.textContent).toMatch(/^0x[0-9a-f]{128}1[bc]$/);
  });
});
