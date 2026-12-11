/**
 * GothamDEX TypeScript SDK.
 *
 * Shared by the web app and by bots: EIP-712 order signing and the access node
 * client. Every signed format is checked against the test vectors published by
 * the validator-node repository.
 */

/** Version of the wire and state formats this SDK speaks. */
export const FORMAT_VERSION = 0;

export {
  type AccessAccount,
  type AccessBook,
  AccessClient,
  type AccessProof,
  type AccessReceipt,
  type AccessStatus,
  type AccessStop,
  AccessStream,
  type AccountEvent,
  type AccountFees,
  applyBookChange,
  CANDLE_INTERVALS,
  type Candle,
  type CandleInterval,
  type Channel,
  type GrantedWithdrawal,
  type HistoryTrade,
  receiptDigest,
  receiptSigned,
  type StreamEvent,
} from "./access";
export {
  type AccountSnapshot,
  type BookSnapshot,
  type FeeInfo,
  type Level,
  type MarketInfo,
  NodeClient,
  type NodeInfo,
  type NodeStatus,
  type OpenOrder,
  parseInfo,
  type Receipt,
} from "./client";
export {
  type ActionKind,
  type Cancel,
  type CancelAll,
  cancelAllTypedData,
  cancelTypedData,
  DOMAIN_NAME,
  DOMAIN_VERSION,
  domain,
  type LpDeposit,
  type LpWithdraw,
  lpDepositTypedData,
  lpWithdrawTypedData,
  normalizeSignature,
  ORDER_FLAGS,
  type Order,
  orderFlagsValid,
  orderTypedData,
  type SetReferralSplit,
  type SetReferrer,
  type Signature,
  type SignatureProblem,
  type Stop,
  setReferralSplitTypedData,
  setReferrerTypedData,
  signatureProblem,
  stopTypedData,
  types,
  type Withdraw,
  withdrawTypedData,
} from "./eip712";
export { erc7730Descriptor } from "./erc7730";
export {
  batchManagerAbi,
  type ExitEvidence,
  type ExitLeaf,
  type ExitPrice,
  type ExitStage,
  escapeHatchAbi,
  exitEvidence,
  exitWaitsFor,
  inStateTree,
  readExitLeaf,
  sortedPairRoot,
} from "./escape";
export {
  fee,
  initialMargin,
  liquidationPrice,
  maintenanceMargin,
  marketableLimit,
  maxLeverage,
  maxQty,
  notional,
  priceBand,
  priceText,
  sizeText,
  spotHold,
  spotMaxQty,
  units,
  unrealized,
} from "./estimate";
export { accessNodeRegistryAbi, faucetAbi, vaultAbi, withdrawArgs } from "./l1";
export {
  choose,
  MAX_ROUNDS_BEHIND,
  nodeUrl,
  type Probe,
  probe,
  type RegisteredNode,
  rank,
  readRegistry,
} from "./registry";
