// The private tip jar's off-chain flow: deploy, tip, withdraw, read the pot.
// It calls midnight-js directly. The caller (TypeScript) supplies what MoonBit
// cannot build itself: the wallet-backed providers and the compiled contract
// with a ledger decoder (`Jar`), both of which are generated TypeScript.

///|
/// Midnight.js providers (MidnightProviders), opaque to MoonBit.
#external
pub type Providers

///|
/// `{ compiledContract, decode }`: the compiled contract and a function that
/// turns a ContractStateRead into the generated `Ledger`.
#external
pub type Jar

///|
/// A ShieldedCoinInfo argument `{ nonce, color, value }`, built by the caller.
#external
pub type Coin

///|
#external
priv type JsAny

// ---- midnight-js -----------------------------------------------------------

///|
#module("@midnightntwrk/midnight-js-contracts")
extern "js" fn deploy_contract(
  providers : Providers,
  options : JsAny,
) -> @js_async.Promise[JsAny] = "deployContract"

///|
#module("@midnightntwrk/midnight-js-contracts")
extern "js" fn submit_call_tx(
  providers : Providers,
  options : JsAny,
) -> @js_async.Promise[JsAny] = "submitCallTx"

///|
extern "js" fn query_contract_state(
  providers : Providers,
  address : String,
) -> @js_async.Promise[JsAny] =
  #|(p, a) => p.publicDataProvider.queryContractState(a)

// ---- object shapes midnight-js expects --------------------------------------

///|
extern "js" fn deploy_options(
  jar : Jar,
  private_state_id : String,
  owner_sk : Bytes,
  tip_color : Bytes,
) -> JsAny =
  #|(jar, id, sk, color) => ({
  #|  compiledContract: jar.compiledContract,
  #|  privateStateId: id,
  #|  initialPrivateState: { ownerSecretKey: sk },
  #|  args: [color],
  #|})

///|
extern "js" fn call_options(
  jar : Jar,
  address : String,
  private_state_id : String,
  circuit_id : String,
  arg : JsAny,
) -> JsAny =
  #|(jar, address, id, circuit, arg) => ({
  #|  compiledContract: jar.compiledContract,
  #|  contractAddress: address,
  #|  privateStateId: id,
  #|  circuitId: circuit,
  #|  args: [arg],
  #|})

///|
extern "js" fn deployed_address(deployed : JsAny) -> String =
  #|(d) => d.deployTxData.public.contractAddress

///|
extern "js" fn is_null(v : JsAny) -> Bool =
  #|(v) => v === null || v === undefined

///|
extern "js" fn decode_pot_keys(jar : Jar, read : JsAny) -> FixedArray[Bytes] =
  #|(jar, read) => [...jar.decode(read).pot].map(([key]) => key)

///|
fn[X] to_any(x : X) -> JsAny = "%identity"

// ---- the flow ------------------------------------------------------------------

///|
/// Deploys a jar for `tip_color` and returns its address. Only a hash of
/// `owner_sk` goes on chain; the key itself stays in this caller's private state.
pub async fn deploy_jar(
  providers : Providers,
  jar : Jar,
  private_state_id : String,
  owner_sk : Bytes,
  tip_color : Bytes,
) -> String {
  guard owner_sk.length() == 32 else {
    fail("deployJar: the owner secret must be 32 bytes")
  }
  guard tip_color.length() == 32 else {
    fail("deployJar: the tip color must be 32 bytes")
  }
  let options = deploy_options(jar, private_state_id, owner_sk, tip_color)
  deployed_address(deploy_contract(providers, options).wait())
}

///|
/// Puts one coin in the jar.
pub async fn tip(
  providers : Providers,
  jar : Jar,
  address : String,
  private_state_id : String,
  coin : Coin,
) -> Unit {
  let options = call_options(
    jar,
    address,
    private_state_id,
    "tip",
    to_any(coin),
  )
  ignore(submit_call_tx(providers, options).wait())
}

///|
/// Withdraws the pot entry under `key` into the caller's wallet. Only the
/// owner's private state can prove this.
pub async fn withdraw(
  providers : Providers,
  jar : Jar,
  address : String,
  private_state_id : String,
  key : Bytes,
) -> Unit {
  let options = call_options(
    jar,
    address,
    private_state_id,
    "withdraw",
    to_any(key),
  )
  ignore(submit_call_tx(providers, options).wait())
}

///|
/// The keys of every coin in the pot.
pub async fn pot_keys(
  providers : Providers,
  jar : Jar,
  address : String,
) -> FixedArray[Bytes] {
  let read = query_contract_state(providers, address).wait()
  if is_null(read) {
    fail("potKeys: no contract at \{address}")
  }
  decode_pot_keys(jar, read)
}

///|
/// Withdraws every tip, one transaction per coin, and returns the keys taken.
pub async fn withdraw_all(
  providers : Providers,
  jar : Jar,
  address : String,
  private_state_id : String,
) -> FixedArray[Bytes] {
  let keys = pot_keys(providers, jar, address)
  for key in keys {
    withdraw(providers, jar, address, private_state_id, key)
  }
  keys
}

// ---- exports: each async function becomes a JS Promise ----------------------

///|
#export_name("deployJar")
pub fn deploy_jar_js(
  providers : Providers,
  jar : Jar,
  private_state_id : String,
  owner_sk : Bytes,
  tip_color : Bytes,
) -> @js_async.Promise[String] {
  @js_async.Promise::from_async(() => {
    deploy_jar(providers, jar, private_state_id, owner_sk, tip_color)
  })
}

///|
#export_name("tip")
pub fn tip_js(
  providers : Providers,
  jar : Jar,
  address : String,
  private_state_id : String,
  coin : Coin,
) -> @js_async.Promise[Unit] {
  @js_async.Promise::from_async(() => {
    tip(providers, jar, address, private_state_id, coin)
  })
}

///|
#export_name("withdraw")
pub fn withdraw_js(
  providers : Providers,
  jar : Jar,
  address : String,
  private_state_id : String,
  key : Bytes,
) -> @js_async.Promise[Unit] {
  @js_async.Promise::from_async(() => {
    withdraw(providers, jar, address, private_state_id, key)
  })
}

///|
#export_name("potKeys")
pub fn pot_keys_js(
  providers : Providers,
  jar : Jar,
  address : String,
) -> @js_async.Promise[FixedArray[Bytes]] {
  @js_async.Promise::from_async(() => pot_keys(providers, jar, address))
}

///|
#export_name("withdrawAll")
pub fn withdraw_all_js(
  providers : Providers,
  jar : Jar,
  address : String,
  private_state_id : String,
) -> @js_async.Promise[FixedArray[Bytes]] {
  @js_async.Promise::from_async(() => {
    withdraw_all(providers, jar, address, private_state_id)
  })
}
