// zk-loan witness logic. Witness output is UNTRUSTED from the circuit's point
// of view: the contract verifies the attestation signature, checks the Schnorr
// reduction arithmetic, and only uses the secret through hashes.
//
// contract/witnesses.ts adapts these functions to the generated
// `Witnesses<ZkLoanPrivateState>` type: it unpacks the WitnessContext and
// builds the [nextPrivateState, value] tuples, which MoonBit tuples can't be
// (they reach JS as { _0, _1 } objects, not arrays).

///|
/// 2^248: schnorr.compact truncates the BLS12-381 challenge hash to 248 bits
/// so it is a valid Jubjub scalar.
pub let two_248 : BigInt = 1N << 248

///|
/// The quotient and remainder of `challenge_hash / 2^248`. The circuit checks
/// `q * 2^248 + r == challengeHash` with q bounded.
pub struct Reduction {
  q : BigInt
  r : BigInt
}

///|
/// getSchnorrReduction: witness-assisted division.
pub fn schnorr_reduction(challenge_hash : BigInt) -> Reduction {
  { q: challenge_hash / two_248, r: challenge_hash % two_248, }
}

///|
#export_name("schnorrQuotient")
pub fn schnorr_quotient(challenge_hash : BigInt) -> BigInt {
  schnorr_reduction(challenge_hash).q
}

///|
#export_name("schnorrRemainder")
pub fn schnorr_remainder(challenge_hash : BigInt) -> BigInt {
  schnorr_reduction(challenge_hash).r
}

///|
/// getUserSecret: the single source of caller identity. Fails loudly on a
/// malformed private state rather than as an opaque circuit error.
#export_name("checkUserSecret")
pub fn check_user_secret(user_secret_key : Bytes?) -> Bytes {
  match user_secret_key {
    Some(key) if key.length() == 32 => key
    _ => abort("getUserSecret: userSecretKey is missing or wrong length")
  }
}

///|
/// The profile fields the circuit hashes and checks against the provider's
/// signature. Field names match the generated Compact struct.
pub struct CreditProfile {
  creditScore : BigInt
  monthlyIncome : BigInt
  monthsAsCustomer : BigInt
}

///|
/// getAttestedScoringWitness, the profile part.
#export_name("creditProfile")
pub fn credit_profile(
  credit_score : BigInt,
  monthly_income : BigInt,
  months_as_customer : BigInt,
) -> CreditProfile {
  {
    creditScore: credit_score,
    monthlyIncome: monthly_income,
    monthsAsCustomer: months_as_customer,
  }
}
