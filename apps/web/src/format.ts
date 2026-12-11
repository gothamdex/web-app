import { type Address, BaseError } from "viem";

/** `0x1234…abcd`: enough of an address to recognize it, never to copy it. */
export function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** One line about what went wrong, without the stack of details wallets add. */
export function errorText(error: unknown): string {
  if (error instanceof BaseError) return error.shortMessage;
  if (error instanceof Error) return error.message.split("\n")[0] ?? error.name;
  return String(error);
}
