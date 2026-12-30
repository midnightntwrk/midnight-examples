import { UnknownProtocolVersionError } from "@midnightntwrk/midnight-js-protocol/errors";
import { LEDGER_ERAS, type LedgerEra, protocolVersionToLedger } from "@midnightntwrk/midnight-js-protocol/version";
import {
  SerializedContractState,
  SerializedLedgerParameters,
  SerializedZswapChainState,
} from "@midnightntwrk/midnight-js-types";
import { ledgerVersionOfContractState, ledgerVersionOfLedgerParameters } from "@midnightntwrk/midnight-js-utils";

import { UmbraDBProviderError } from "./errors.js";
import { ZswapChainState } from "./ledger.js";

/**
 * The ledger era of a protocol version, with midnight-js's own mapping. A version this build cannot place is refused,
 * as the `PublicDataProvider` interface requires of every read that resolves an era.
 */
export const eraOf = (protocolVersion: number, what: string): LedgerEra => {
  try {
    return protocolVersionToLedger(protocolVersion, "read");
  } catch (error) {
    if (error instanceof UnknownProtocolVersionError) {
      throw new UmbraDBProviderError(
        `${what} has protocol version ${protocolVersion}, which this midnight-js build cannot place on a ledger era; use a midnight-js release that knows it`,
        { cause: error },
      );
    }
    throw error;
  }
};

/** A contract state's bytes, tagged with the era that wrote them; a state newer than the block that dates it is refused. */
export const contractStateOf = (bytes: Uint8Array, blockEra: LedgerEra, what: string): SerializedContractState => {
  const era = ledgerVersionOfContractState(bytes);
  if (LEDGER_ERAS.indexOf(era) > LEDGER_ERAS.indexOf(blockEra)) {
    throw new UmbraDBProviderError(`${what}: the state was written by the ${era} ledger, after its ${blockEra} block`);
  }
  return SerializedContractState.fromBytes(era, bytes);
};

/** Ledger parameters' bytes, which must be of their block's era. */
export const parametersOf = (bytes: Uint8Array, blockEra: LedgerEra, what: string): SerializedLedgerParameters => {
  const era = ledgerVersionOfLedgerParameters(bytes);
  if (era !== blockEra) {
    throw new UmbraDBProviderError(`${what}: the ledger parameters were written by the ${era} ledger, but their block is ${blockEra}`);
  }
  return SerializedLedgerParameters.fromBytes(era, bytes);
};

/** A ledger 9 zswap chain state from its bytes. */
export const zswapChainStateOf = (bytes: Uint8Array): SerializedZswapChainState<"v9"> => SerializedZswapChainState.fromBytes("v9", bytes);

let emptyZswap: Uint8Array | undefined;

/**
 * An empty ledger 9 zswap chain state. UmbraDB serves no contract zswap state; midnight-js reads it only for a call
 * that spends a coin the contract owns, which then fails inside midnight-js with the ledger's own error unless the
 * provider was given `zswapChainState`.
 */
export const emptyZswapChainState = (): SerializedZswapChainState<"v9"> => {
  emptyZswap ??= new ZswapChainState().serialize();
  return SerializedZswapChainState.fromBytes("v9", emptyZswap);
};
