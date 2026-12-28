import type * as __compactRuntime from '@midnightntwrk/compact-runtime-v1';

export type Witnesses<PS> = {
  localSecretKey(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  getCustomName(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
}

export type ImpureCircuits<PS> = {
  submitScore(context: __compactRuntime.CircuitContext<PS>,
              score_0: bigint,
              useCustomName_0: boolean): Promise<__compactRuntime.CircuitResults<PS, []>>;
  verifyOwnership(context: __compactRuntime.CircuitContext<PS>,
                  targetEntryId_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type ProvableCircuits<PS> = {
  submitScore(context: __compactRuntime.CircuitContext<PS>,
              score_0: bigint,
              useCustomName_0: boolean): Promise<__compactRuntime.CircuitResults<PS, []>>;
  verifyOwnership(context: __compactRuntime.CircuitContext<PS>,
                  targetEntryId_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type PureCircuits = {
  ownerCommitment(sk_0: Uint8Array): Uint8Array;
}

export type Circuits<PS> = {
  ownerCommitment(context: __compactRuntime.CircuitContext<PS>, sk_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  submitScore(context: __compactRuntime.CircuitContext<PS>,
              score_0: bigint,
              useCustomName_0: boolean): Promise<__compactRuntime.CircuitResults<PS, []>>;
  verifyOwnership(context: __compactRuntime.CircuitContext<PS>,
                  targetEntryId_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type Ledger = {
  scores: {
    isEmpty(): boolean;
    size(): bigint;
    member(key_0: bigint): boolean;
    lookup(key_0: bigint): { score: bigint,
                             displayName: Uint8Array,
                             ownerHash: Uint8Array
                           };
    [Symbol.iterator](): Iterator<[bigint, { score: bigint, displayName: Uint8Array, ownerHash: Uint8Array }]>
  };
  readonly nextId: bigint;
}

export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  witnesses: W;
  circuits: Circuits<PS>;
  impureCircuits: ImpureCircuits<PS>;
  provableCircuits: ProvableCircuits<PS>;
  constructor(witnesses: W);
  initialState(context: __compactRuntime.ConstructorContext<PS>): Promise<__compactRuntime.ConstructorResult<PS>>;
}

export declare function ledger(state: __compactRuntime.StateValue | __compactRuntime.ChargedState): Ledger;
export declare const pureCircuits: PureCircuits;
export declare const expectedVk: Record<string, string>;
export declare const circuitSignatures: __compactRuntime.CircuitSignatures;
export declare const declaredInterfaces: __compactRuntime.DeclaredInterfaces;
