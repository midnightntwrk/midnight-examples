import type { ContractAddress, RawTokenType, TransactionId } from "@midnightntwrk/midnight-js-protocol/v9";
import type {
  BlockHashConfig,
  BlockHeightConfig,
  BlockInfo,
  ContractEvent,
  ContractEventCursor,
  ContractEventQueryFilter,
  ContractEventsPage,
  ContractEventSubscriptionFilter,
  ContractStateAndParametersRead,
  ContractStateObservableConfig,
  ContractStateRead,
  FinalizedTx,
  FinalizedTxRead,
  MidnightProvider,
  PositionedRecord,
  PublicDataProvider,
  PublicStatesRead,
  StateReadMethod,
  UnshieldedBalances,
  WatchOptions,
} from "@midnightntwrk/midnight-js-types";
import type { Observable } from "rxjs";

import { contractStateOf, emptyZswapChainState, eraOf, parametersOf, zswapChainStateOf } from "./era.js";
import { UmbraDBProviderError } from "./errors.js";
import { EventsReader } from "./events.js";
import { plainHex, toWire32 } from "./hex.js";
import { ContractState } from "./ledger.js";
import { pollUntil, sleep, validMaxWaitMs } from "./poll.js";
import { buildRecord, decodeSubmission, deployAddressesOf, type KeptSubmission } from "./records.js";
import { type Fetch, type Head, Routes, type StateAnswer, type TransactionRow } from "./routes.js";
import { positioned, recordedStates } from "./streams.js";

export type UmbraDBProviderConfig = {
  /** The UmbraDB server's API base URL, e.g. `https://umbradb.example.org`. */
  readonly url: string;
  /** How often waits and streams poll, in milliseconds. Default 1,000. */
  readonly pollIntervalMs?: number;
  /** Events per page when a query names no `limit`. Default 100. */
  readonly pageSize?: number;
  /** The `fetch` to send requests with. Default the global one. */
  readonly fetch?: Fetch;
  /**
   * The serialized ledger 9 zswap chain state `queryZSwapAndContractState` gives for a contract at a height or later,
   * for a call that spends a coin the contract holds. Default, and where it gives undefined: an empty state.
   */
  readonly zswapChainState?: (address: string, height: number) => Promise<Uint8Array | undefined>;
};

export type UmbraDBPublicDataProvider = PublicDataProvider & {
  /**
   * Wraps the dApp's `MidnightProvider`. Each transaction submitted through the wrapper is decoded first (a handle
   * that does not decode submits nothing), submitted through `midnightProvider`, and kept in memory under the id it
   * returned, so this provider can find it by hash and give its handle as the record's `tx`.
   */
  keepSubmissions(midnightProvider: MidnightProvider): MidnightProvider;
  /** Every event a filter matches, in id order, on one snapshot, walking the events route's cursor. */
  allContractEvents(filter: ContractEventQueryFilter): AsyncIterable<ContractEvent>;
};

/** A head read this recent is reused, so the version read and the block read of one call cost one request. */
const HEAD_REUSE_MS = 1000;
/** How long a read pinned above the server's head is retried before it fails. */
const AHEAD_WAIT_MS = 60_000;
/** Recent block hashes and their heights, from head and block reads, to turn a pinned hash into a height. */
const KNOWN_HASHES = 256;

const positiveInteger = (value: number | undefined, name: string, fallback: number): number => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new UmbraDBProviderError(`${name} must be a positive integer, got ${value}`);
  return value;
};

const blockConfigOf = (config: BlockHeightConfig | BlockHashConfig | undefined): { height?: number; hash?: string } => {
  if (config === undefined) return {};
  if (config.type === "blockHeight") {
    if (!Number.isSafeInteger(config.blockHeight) || config.blockHeight < 0) {
      throw new UmbraDBProviderError(`blockHeight must be a non-negative integer, got ${config.blockHeight}`);
    }
    return { height: config.blockHeight };
  }
  return { hash: plainHex(toWire32(config.blockHash, "blockHash")) };
};

class Provider implements UmbraDBPublicDataProvider {
  readonly #routes: Routes;
  readonly #pollIntervalMs: number;
  readonly #events: EventsReader;
  readonly #zswapChainState: NonNullable<UmbraDBProviderConfig["zswapChainState"]>;
  readonly #kept = new Map<string, KeptSubmission>();
  readonly #keptDeploys = new Map<string, KeptSubmission>();
  readonly #hashes = new Map<string, number>();
  #head: { readonly head: Head; readonly at: number } | undefined;
  /** The highest block any answer has shown; a remembered head below it is not reused. */
  #seenHeight = -1;

  constructor(config: UmbraDBProviderConfig) {
    const fetchImpl = config.fetch ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
    this.#routes = new Routes(config.url, fetchImpl);
    this.#zswapChainState = config.zswapChainState ?? (async () => undefined);
    this.#pollIntervalMs = positiveInteger(config.pollIntervalMs, "pollIntervalMs", 1000);
    const pageSize = positiveInteger(config.pageSize, "pageSize", 100);
    this.#events = new EventsReader({ routes: this.#routes, pageSize, pollIntervalMs: this.#pollIntervalMs });
  }

  #know(hash: string, height: number): void {
    this.#seen(height);
    this.#hashes.delete(hash);
    this.#hashes.set(hash, height);
    if (this.#hashes.size > KNOWN_HASHES) this.#hashes.delete(this.#hashes.keys().next().value as string);
  }

  #seen(height: number): void {
    if (height > this.#seenHeight) this.#seenHeight = height;
  }

  /**
   * The server's head, reusing one read at most `maxAgeMs` ago unless a later answer showed a higher block: a call
   * built right after its own deploy's record must not be pinned below the deploy.
   */
  async #readHead(maxAgeMs: number): Promise<Head | null> {
    const remembered = this.#head;
    if (remembered !== undefined && Date.now() - remembered.at <= maxAgeMs && remembered.head.height >= this.#seenHeight) return remembered.head;
    const head = await this.#routes.head();
    if (head !== null) {
      this.#head = { head, at: Date.now() };
      this.#know(head.hash, head.height);
    }
    return head;
  }

  /**
   * The state route at a height (the head when omitted). A height above the server's head is retried until
   * {@link AHEAD_WAIT_MS}: UmbraDB stores finalized blocks only, so a block another source pinned can be ahead of it.
   */
  async #stateAt(address: string, height: number | undefined): Promise<StateAnswer | null> {
    const deadline = Date.now() + AHEAD_WAIT_MS;
    for (;;) {
      const answer = await this.#routes.state(address, height);
      if (answer === "not-found") return null;
      if (answer !== "ahead") {
        this.#know(answer.block.hash, answer.block.height);
        return answer;
      }
      if (Date.now() >= deadline) {
        throw new UmbraDBProviderError(`block ${height} is still above this UmbraDB server's head after ${AHEAD_WAIT_MS / 1000} s`);
      }
      await sleep(this.#pollIntervalMs, new AbortController().signal);
    }
  }

  /** The state route at a block given by height or hash; a hash is checked against the block the answer was read at. */
  async #stateAtBlock(address: string, config: BlockHeightConfig | BlockHashConfig | undefined): Promise<StateAnswer | null> {
    const { height, hash } = blockConfigOf(config);
    let at = height;
    if (hash !== undefined) {
      at = this.#hashes.get(hash);
      if (at === undefined) {
        const block = await this.#routes.block({ hash });
        if (block === null) return null;
        this.#know(block.hash, block.height);
        at = block.height;
      }
    }
    const answer = await this.#stateAt(address, at);
    if (answer !== null && hash !== undefined && answer.block.hash !== hash) {
      throw new UmbraDBProviderError(
        `the state of ${plainHex(address)} was asked at block ${hash}, but the server answered for block ${answer.block.hash} at height ${answer.block.height}`,
      );
    }
    return answer;
  }

  #contractStateRead(answer: StateAnswer, method: StateReadMethod): ContractStateRead {
    const what = `${method} at block ${answer.block.height}`;
    const blockEra = eraOf(answer.block.protocolVersion, what);
    return { protocolVersion: answer.block.protocolVersion, contractState: contractStateOf(answer.state.bytes, blockEra, what) };
  }

  /** The state with the ledger parameters after the same block, asked for when the state's answer does not hold them. */
  async #withParameters(answer: StateAnswer, method: StateReadMethod): Promise<ContractStateAndParametersRead> {
    const read = this.#contractStateRead(answer, method);
    const blockEra = eraOf(answer.block.protocolVersion, method);
    const parameters = answer.parameters ?? (await this.#routes.parameters(answer.block.height));
    return { ...read, ledgerParameters: parametersOf(parameters, blockEra, `${method} at block ${answer.block.height}`) };
  }

  #balances(answer: StateAnswer): UnshieldedBalances {
    const state = ContractState.deserialize(answer.state.bytes);
    const balances: UnshieldedBalances = [];
    for (const [tokenType, balance] of state.balance) {
      if (tokenType.tag === "unshielded") balances.push({ balance, tokenType: tokenType.raw as RawTokenType });
    }
    return balances;
  }

  async queryBlock(config?: BlockHeightConfig | BlockHashConfig): Promise<BlockInfo | null> {
    const { height, hash } = blockConfigOf(config);
    if (height === undefined && hash === undefined) {
      const head = await this.#readHead(HEAD_REUSE_MS);
      return head === null ? null : { hash: head.hash, height: head.height, protocolVersion: head.protocolVersion };
    }
    const block = await this.#routes.block(height !== undefined ? { height } : { hash: hash as string });
    if (block === null) return null;
    this.#know(block.hash, block.height);
    return { hash: block.hash, height: block.height, protocolVersion: block.protocolVersion };
  }

  async queryLatestProtocolVersion(): Promise<number> {
    const head = await this.#readHead(HEAD_REUSE_MS);
    if (head === null) throw new UmbraDBProviderError("the server has committed no block yet, so there is no latest protocol version");
    return head.protocolVersion;
  }

  async queryContractState(address: ContractAddress, config?: BlockHeightConfig | BlockHashConfig): Promise<ContractStateAndParametersRead | null> {
    const answer = await this.#stateAtBlock(address, config);
    return answer === null ? null : this.#withParameters(answer, "queryContractState");
  }

  async queryZSwapAndContractState(address: ContractAddress, config?: BlockHeightConfig | BlockHashConfig): Promise<PublicStatesRead | null> {
    const answer = await this.#stateAtBlock(address, config);
    if (answer === null) return null;
    const read = await this.#withParameters(answer, "queryZSwapAndContractState");
    if (read.ledgerParameters.era !== "v9" || read.contractState.era !== "v9") {
      throw new UmbraDBProviderError(
        `a ${read.contractState.era} contract state with ${read.ledgerParameters.era} parameters has no zswap state here; the provider builds ledger 9 zswap states only`,
      );
    }
    const zswap = await this.#zswapChainState(plainHex(toWire32(address, "contractAddress")), answer.block.height);
    return { ...read, zswapChainState: zswap === undefined ? emptyZswapChainState() : zswapChainStateOf(zswap) };
  }

  async queryDeployContractState(address: ContractAddress): Promise<ContractStateRead | null> {
    const deploy = await this.#routes.deploy(address);
    if (deploy === null) return null;
    const answer = await this.#stateAt(address, deploy.height);
    return answer === null ? null : this.#contractStateRead(answer, "queryDeployContractState");
  }

  async queryUnshieldedBalances(address: ContractAddress, config?: BlockHeightConfig | BlockHashConfig): Promise<UnshieldedBalances | null> {
    const answer = await this.#stateAtBlock(address, config);
    return answer === null ? null : this.#balances(answer);
  }

  watchForContractState(address: ContractAddress, options?: WatchOptions): Promise<ContractStateRead> {
    const maxWaitMs = validMaxWaitMs(options);
    toWire32(address, "contractAddress");
    return pollUntil(
      async () => {
        const answer = await this.#stateAt(address, undefined);
        return answer === null ? undefined : this.#contractStateRead(answer, "watchForContractState");
      },
      this.#pollIntervalMs,
      { operation: "watchForContractState", target: address, maxWaitMs },
    );
  }

  watchForUnshieldedBalances(address: ContractAddress, options?: WatchOptions): Promise<UnshieldedBalances> {
    const maxWaitMs = validMaxWaitMs(options);
    toWire32(address, "contractAddress");
    return pollUntil(
      async () => {
        const answer = await this.#stateAt(address, undefined);
        return answer === null ? undefined : this.#balances(answer);
      },
      this.#pollIntervalMs,
      { operation: "watchForUnshieldedBalances", target: address, maxWaitMs },
    );
  }

  /** Polls the transaction route for a kept transaction until a row above the head it was submitted after appears. */
  #watchKept(kept: KeptSubmission, operation: "watchForTxData" | "watchForDeployTxData", target: string, maxWaitMs: number | undefined): Promise<FinalizedTxRead> {
    return pollUntil(
      async () => {
        const rows = await this.#routes.transaction(kept.hash);
        const row = rows.find((r) => r.height > kept.headHeight);
        if (row === undefined) return undefined;
        this.#seen(row.height);
        return buildRecord(row, { kept }, operation);
      },
      this.#pollIntervalMs,
      { operation, target, maxWaitMs },
    );
  }

  watchForTxData(txId: TransactionId, options?: WatchOptions): Promise<FinalizedTxRead> {
    const maxWaitMs = validMaxWaitMs(options);
    const kept = this.#kept.get(txId);
    if (kept === undefined) {
      return Promise.reject(
        new UmbraDBProviderError(
          `transaction id ${txId} was not submitted through this provider, which finds transactions by hash only; ` +
            "wrap the MidnightProvider with keepSubmissions, or look the hash up",
        ),
      );
    }
    return this.#watchKept(kept, "watchForTxData", txId, maxWaitMs);
  }

  watchForDeployTxData(address: ContractAddress, options?: WatchOptions): Promise<FinalizedTxRead> {
    const maxWaitMs = validMaxWaitMs(options);
    const kept = this.#keptDeploys.get(plainHex(toWire32(address, "contractAddress")));
    if (kept !== undefined) return this.#watchKept(kept, "watchForDeployTxData", address, maxWaitMs);
    return pollUntil(
      async () => {
        const deploy = await this.#routes.deploy(address);
        if (deploy === null) return undefined;
        const rows = await this.#routes.transaction(deploy.txHash);
        const row: TransactionRow | undefined = rows.find((r) => r.height === deploy.height && r.txIndex === deploy.txIndex);
        if (row === undefined) {
          throw new UmbraDBProviderError(
            `the deploy of ${plainHex(address)} is at height ${deploy.height}, index ${deploy.txIndex}, but the transaction route has no such row for ${deploy.txHash}`,
          );
        }
        this.#seen(row.height);
        return buildRecord(row, { txHash: deploy.txHash }, "watchForDeployTxData");
      },
      this.#pollIntervalMs,
      { operation: "watchForDeployTxData", target: address, maxWaitMs },
    );
  }

  contractStateObservable(address: ContractAddress, config: ContractStateObservableConfig): Observable<PositionedRecord<ContractStateRead>> {
    return positioned(recordedStates(this.#routes, address, config, this.#pollIntervalMs), ({ answer }) => {
      const what = `contractStateObservable at block ${answer.state.height}`;
      const era = eraOf(answer.state.protocolVersion, what);
      return { protocolVersion: answer.state.protocolVersion, contractState: contractStateOf(answer.state.bytes, era, what) };
    });
  }

  unshieldedBalancesObservable(address: ContractAddress, config: ContractStateObservableConfig): Observable<PositionedRecord<UnshieldedBalances>> {
    return positioned(recordedStates(this.#routes, address, config, this.#pollIntervalMs), ({ answer }) => {
      eraOf(answer.state.protocolVersion, `unshieldedBalancesObservable at block ${answer.state.height}`);
      return this.#balances(answer);
    });
  }

  queryContractEvents(filter: ContractEventQueryFilter, page?: ContractEventsPage): Promise<ContractEvent[]> {
    return this.#events.query(filter, page);
  }

  allContractEvents(filter: ContractEventQueryFilter): AsyncIterable<ContractEvent> {
    return this.#events.all(filter);
  }

  contractEventsObservable(filter: ContractEventSubscriptionFilter, opts?: { startAt?: ContractEventCursor }): Observable<ContractEvent> {
    return this.#events.observe(filter, opts);
  }

  keepSubmissions(midnightProvider: MidnightProvider): MidnightProvider {
    return {
      supportedEras: midnightProvider.supportedEras,
      submitTx: async (tx: FinalizedTx): Promise<TransactionId> => {
        const { handle, transaction } = decodeSubmission(tx);
        const head = this.#head?.head ?? (await this.#readHead(0));
        if (head === null) throw new UmbraDBProviderError("the server has committed no block yet; a submission cannot be followed");
        const txId = await midnightProvider.submitTx(tx);
        const kept: KeptSubmission = {
          txId,
          handle,
          transaction,
          hash: plainHex(transaction.transactionHash()),
          identifiers: transaction.identifiers(),
          deployAddresses: deployAddressesOf(transaction),
          headHeight: head.height,
        };
        this.#kept.set(txId, kept);
        for (const address of kept.deployAddresses) this.#keptDeploys.set(address, kept);
        return txId;
      },
    };
  }
}

/** A midnight-js `PublicDataProvider` that reads an UmbraDB server's chain and contract routes. */
export const umbradbPublicDataProvider = (config: UmbraDBProviderConfig): UmbraDBPublicDataProvider => new Provider(config);
