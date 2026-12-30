import { UmbraDBProviderError } from "./errors.js";

// midnight-js writes addresses and hashes as hex without `0x`; UmbraDB's routes take and give lowercase `0x` hex.

const HEX_32 = /^(?:0x)?[0-9a-fA-F]{64}$/;
const WIRE_HEX = /^0x(?:[0-9a-f]{2})*$/;

/** A 32-byte value (contract address, block or transaction hash) as UmbraDB takes it. */
export const toWire32 = (value: string, what: string): string => {
  if (typeof value !== "string" || !HEX_32.test(value)) {
    throw new UmbraDBProviderError(`${what} must be 64 hex digits, got ${JSON.stringify(value)}`);
  }
  return `0x${value.replace(/^0x/, "").toLowerCase()}`;
};

/** A hex value from an UmbraDB answer, as midnight-js gives it: without `0x`. */
export const fromWireHex = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !WIRE_HEX.test(value)) {
    throw new UmbraDBProviderError(`the server gave ${what} as ${JSON.stringify(value)}, not lowercase 0x hex`);
  }
  return value.slice(2);
};

export const hexToBytes = (hex: string): Uint8Array => {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return bytes;
};

/** Lowercase hex without `0x`, as midnight-js and the ledger write hashes and addresses. */
export const plainHex = (value: string): string => value.replace(/^0x/, "").toLowerCase();
