import { type Address, isAddress, isAddressEqual } from "viem";
import { foundry } from "wagmi/chains";
import type { ChainId } from "./wagmi";

/**
 * The Vault contract of each network. Its address is part of what a user
 * signs (the EIP-712 domain), so an order signed for one deployment is
 * worthless on any other.
 *
 * No Vault is deployed yet: the contract arrives with milestone M1. Until
 * then the app can only make test signatures against `PLACEHOLDER_VAULT`.
 */
export const VAULT: Partial<Record<ChainId, Address>> = {};

/**
 * The registry of access nodes of each network. Anyone can register a
 * node there; the app measures those it finds and uses the best one. None
 * is deployed yet, so the app uses the nodes named in `VITE_ACCESS_URLS`.
 */
export const ACCESS_NODE_REGISTRY: Partial<Record<ChainId, Address>> = {};

/**
 * The faucet of the test tokens of each testnet. On the local development
 * chain it is named in `VITE_FAUCET`. There is none on mainnet.
 */
export const FAUCET: Partial<Record<ChainId, Address>> = {};

/** The faucet of a network, when it has one. */
export function faucetOf(chainId: number): Address | undefined {
  const pinned = FAUCET[chainId as ChainId];
  if (pinned) return pinned;
  const named: string | undefined = import.meta.env.VITE_FAUCET;
  return chainId === foundry.id && named && isAddress(named) ? named : undefined;
}

/**
 * The escape hatch of each network: the contract that pays accounts out
 * when the exchange is frozen. On the local development chain it is named
 * in `VITE_ESCAPE_HATCH`.
 */
export const ESCAPE_HATCH: Partial<Record<ChainId, Address>> = {};

/** The escape hatch of a network, when it is known. */
export function escapeHatchOf(chainId: number): Address | undefined {
  const pinned = ESCAPE_HATCH[chainId as ChainId];
  if (pinned) return pinned;
  const named: string | undefined = import.meta.env.VITE_ESCAPE_HATCH;
  return chainId === foundry.id && named && isAddress(named) ? named : undefined;
}

/**
 * Stands in for the Vault in test signatures. It is the address of a
 * precompile, where no Vault can ever be deployed, so a signature made
 * against it can never be valid for a real deployment.
 */
export const PLACEHOLDER_VAULT: Address = "0x0000000000000000000000000000000000000001";

/**
 * The Vault to sign orders for, given what a node says about itself.
 *
 * The node is not trusted with this: a node that named the Vault of another
 * deployment would have the user sign orders that are valid there. So the
 * address must be the one pinned in `VAULT`. Only on the local development
 * chain, where nothing of value exists, is the node's word taken.
 */
export function resolveVault(chainId: number, node: { chainId: number; vault: Address }): Address {
  if (node.chainId !== chainId) {
    throw new Error("Your wallet and the node are on different networks.");
  }
  const pinned = VAULT[chainId as ChainId];
  if (pinned) {
    if (!isAddressEqual(pinned, node.vault)) {
      throw new Error("The node belongs to another deployment.");
    }
    return pinned;
  }
  if (chainId === foundry.id) return node.vault;
  throw new Error("Trading is not open on this network yet.");
}
