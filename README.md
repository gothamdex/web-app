# web-app

> **Under active development.** Not ready to run. Not audited. Do not use with real funds.

Trading app and TypeScript SDK for GothamDEX.

| Path           | Purpose                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------- |
| `apps/web`     | Trading app (React + Vite). Builds to static files that run from any host, IPFS, or the desktop app |
| `packages/sdk` | `@gothamdex/sdk`: EIP-712 order signing and the access node client, shared by the app and by bots   |

The app has no backend of its own: it reads the list of access nodes from an
on-chain registry and every action is signed by the user's wallet.

## What is here

The app shell: connect a browser wallet (wagmi, any wallet that announces
itself through EIP-6963), see the account and network, and sign a sample
order to try the signing path. There is no trading yet. The sample order can
never be traded: it has expired, and it is signed against a placeholder
address in place of the Vault contract, which is not deployed yet.

With a one-node development network running, the app also trades on it:
order book, placing limit, post-only and immediate-or-cancel orders,
cancelling, balances and positions. It talks to the node's temporary HTTP
interface through `NodeClient` of the SDK, which the access node client
replaces later. The Vault address a user signs for is pinned in the app; the
node's word for it is taken only on the local development chain.

With access nodes to reach, the app is the exchange (`apps/web/src/exchange`):

- **Market screen:** order book, recent trades and a candle chart, kept
  current from the node's stream. Market data shows without a wallet.
- **Orders:** limit, market, stop limit, stop market, take profit and stop
  loss, with post-only, immediate-or-cancel and reduce-only. Before signing,
  the form shows the margin, the fee and an estimated liquidation price,
  worked out with the engine's own arithmetic (`packages/sdk/src/estimate.ts`).
- **Spot markets:** limit and market orders that are paid in full, with what
  each order holds while it is open.
- **Account:** positions, balances of every token, open orders, stops and
  history.
- **Fees:** the fee tier of the account, the maker rebate, who referred it,
  its own referral link and how it splits a referral.
- **Funds:** deposit into the Vault on L1, ask for a withdrawal, and collect
  a granted one against a Merkle proof once its batch is final. The Vault
  checks the proof; the access node is not trusted with it. Shares of the LP
  vault are bought and given back here.
- **Escape:** when the exchange is frozen, the app shows the way out: it
  takes the proofs of the account from any access node, checks them against
  the roots the escape hatch holds on L1 (`packages/sdk/src/escape.ts`), and
  has the wallet send the exit. It is found by the wallet's network alone,
  so it shows even when no access node answers.
- **Test tokens:** on a testnet, a faucet contract gives each wallet a fixed
  amount of each test token once a day.
- **Access nodes:** the app measures the nodes it knows, uses the fastest one
  that keeps up, and moves to another when that one stops answering. The
  nodes come from a fixed list and from the registry on L1. A node cannot
  move funds or change what a user signs.

`packages/sdk/src/erc7730.ts` builds the ERC-7730 description of a
deployment, so that a wallet shows the market name and the meaning of each
field of what is signed.

The supported networks are Sepolia and a local anvil node
(`apps/web/src/wagmi.ts`). Contract addresses go in
`apps/web/src/deployments.ts`.

## Signing

`packages/sdk/src/eip712.ts` holds the EIP-712 messages users sign and the
rules the node applies to a signature (65 bytes, `v` 27 or 28, low `s`, signed
by the account itself). The definitions in the validator-node repository are
normative (`spec/eip712.md`). The SDK is tested against the vectors that
repository publishes: `packages/sdk/vectors/eip712.json` is a copy of its
`crates/types/vectors/eip712.json` and must stay byte for byte the same. When
the vectors change there, copy the file again.

The tests sign with viem. Two more send the same typed data through wagmi to
a wallet that is not viem (anvil) and compare the signatures.

## Colours

The palette in `apps/web/src/theme.css` is temporary. Components use its
names only, so the brand colours are set in that one file.

## Status

Under active development: the team is still updating this repository, and
setup and build instructions will be added once it is ready. Not audited. Do
not use with real funds.

## License

Apache-2.0
