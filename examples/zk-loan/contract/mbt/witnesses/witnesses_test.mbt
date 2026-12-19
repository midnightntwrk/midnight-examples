///|
test "reduction of a small hash" {
  let red = @witnesses.schnorr_reduction(12345N)
  inspect(red.q, content="0")
  inspect(red.r, content="12345")
}

///|
test "reduction at the 2^248 boundary" {
  let red = @witnesses.schnorr_reduction(@witnesses.two_248 * 7N + 1N)
  inspect(red.q, content="7")
  inspect(red.r, content="1")
}

///|
/// quickcheck generates small magnitudes, so spread each limb over 64 bits.
fn spread(v : UInt64) -> UInt64 {
  v * 6364136223846793005UL + 1442695040888963407UL
}

///|
/// Property: q * 2^248 + r == h and 0 <= r < 2^248 for h in [0, 2^255).
/// The BLS12-381 scalar field is just under 2^255.
test "reduction recombines" {
  @quickcheck.check((limbs : (UInt64, UInt64, UInt64, UInt64)) => {
    let (a, b, c, d) = limbs
    let mut h = 0N
    for limb in [a, b, c, d] {
      h = (h << 64) | @bigint.BigInt::from_uint64(spread(limb))
    }
    let h = h % (1N << 255)
    let red = @witnesses.schnorr_reduction(h)
    guard red.q * @witnesses.two_248 + red.r == h else { return false }
    red.r >= 0N && red.r < @witnesses.two_248
  })
}

///|
test "user secret of 32 bytes passes through" {
  let key = Bytes::make(32, b'\x01')
  assert_eq(@witnesses.check_user_secret(Some(key)).length(), 32)
}

///|
test "panic short user secret" {
  ignore(@witnesses.check_user_secret(Some(Bytes::make(31, b'\x00'))))
}

///|
test "panic missing user secret" {
  ignore(@witnesses.check_user_secret(None))
}

///|
test "credit profile field names" {
  let p = @witnesses.credit_profile(700N, 5000N, 24N)
  assert_eq(p.creditScore, 700N)
  assert_eq(p.monthlyIncome, 5000N)
  assert_eq(p.monthsAsCustomer, 24N)
}
