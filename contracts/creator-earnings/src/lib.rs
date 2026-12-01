//! Creator Earnings — Soroban contract
//!
//! Tracks accumulated earnings per creator (farmer) and allows them to claim
//! their balance. A platform fee (in basis points) is deducted on each credit.
//!
//! Invariants (verified by deterministic boundary and invariant tests):
//!   I1 — credited amount is always positive.
//!   I2 — fee_bps is always ≤ 10_000.
//!   I3 — farmer_amount + fee_amount == total credited amount (no value created/destroyed).
//!   I4 — balance never goes negative.
//!   I5 — claim resets balance to zero.
//!   I6 — double-claim on zero balance returns ZeroBalance error.
//!
//! ## Events
//!
//! ### credit
//! Topic: `("creator_earnings", "credit")`
//! Data: `(creator: Address, farmer_amount: i128, fee_amount: i128)`
//! Emitted whenever earnings are credited to a creator.
//!
//! ### claim
//! Topic: `("creator_earnings", "claim")`
//! Data: `(creator: Address, amount_claimed: i128)`
//! Emitted whenever a creator claims their balance.
//!
//! ### upgrade
//! Topic: `("creator_earnings", "upgrade")`
//! Data: `()`
//! Emitted whenever the contract is upgraded.
//!
//! ## Upgrade
//!
//! The contract supports in-place upgrades via the `upgrade()` function, which is
//! gated by platform authentication. This allows fixing bugs and security issues
//! without requiring creators to migrate to a new contract address, preserving
//! balance history and integrity.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, BytesN, Env,
    Vec,
};

/// Maximum number of entries accepted by `batch_credit` in a single call —
/// keeps the transaction under Stellar's operation limit.
const MAX_BATCH_CREDIT: u32 = 20;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EarningsError {
    /// fee_bps exceeds 10 000 (100 %).
    InvalidFeeBps = 1,
    /// Credited amount must be > 0.
    InvalidAmount = 2,
    /// Creator has no balance to claim.
    ZeroBalance = 3,
    /// Platform address has not been initialised.
    NotInitialised = 4,
    /// `batch_credit` was called with more than `MAX_BATCH_CREDIT` entries.
    BatchTooLarge = 5,
    /// Contract is paused; credit() and claim() are disabled.
    Paused = 6,
    /// Invalid WASM hash (all zeros).
    InvalidWasmHash = 7,
    /// Creator address cannot also be the configured platform fee recipient.
    CreatorIsPlatform = 8,
    /// A stored claimable or lifetime balance would overflow `i128`.
    Overflow = 9,
}

// ---------------------------------------------------------------------------
// Storage keys
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// Accumulated claimable balance for a creator.
    Balance(Address),
    /// Platform fee recipient address.
    Platform,
    /// Admin pause flag: if true, credit() and claim() return Paused error.
    PausedState,
    /// Lifetime total earnings for a creator (farmer_amount only, never reset).
    LifetimeEarned(Address),
    /// Authorized address that can call credit() (e.g., escrow contract).
    AuthorizedCaller,
    /// Flag indicating the contract has been initialized.
    Initialized,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct CreatorEarningsContract;

#[contractimpl]
impl CreatorEarningsContract {
    /// Calculate a basis-point fee without allowing multiplication to wrap.
    fn compute_fee(amount: i128, bps: u32) -> i128 {
        let bps = bps as i128;
        (amount / 10_000) * bps + ((amount % 10_000) * bps) / 10_000
    }

    /// One-time initialisation: register the platform fee recipient.
    /// After first call, only the currently-configured platform address can call this to update itself.
    pub fn init(env: Env, platform: Address) -> Result<(), EarningsError> {
        let initialized = env.storage().instance().has(&DataKey::Initialized);

        if initialized {
            // Contract already initialized; only the current platform can update the address.
            let current_platform: Address = env
                .storage()
                .instance()
                .get(&DataKey::Platform)
                .expect("Platform not found when Initialized flag is set");
            current_platform.require_auth();
        }
        // First-time init or platform updating its own address: proceed.
        env.storage().instance().set(&DataKey::Platform, &platform);
        env.storage().instance().set(&DataKey::Initialized, &true);
        Ok(())
    }

    /// Admin-only: set the authorized caller permitted to invoke `credit()`
    /// (typically the escrow contract). Gated by the current platform address. (#959)
    pub fn set_authorized_caller(
        env: Env,
        authorized_caller: Address,
    ) -> Result<(), EarningsError> {
        let platform: Address = env
            .storage()
            .instance()
            .get(&DataKey::Platform)
            .ok_or(EarningsError::NotInitialised)?;
        platform.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::AuthorizedCaller, &authorized_caller);
        Ok(())
    }

    /// Admin-only: set or clear the pause flag.
    /// When paused, credit() and claim() return Paused error.
    /// balance() continues to work.
    pub fn set_paused(env: Env, paused: bool) -> Result<(), EarningsError> {
        let platform: Address = env
            .storage()
            .instance()
            .get(&DataKey::Platform)
            .ok_or(EarningsError::NotInitialised)?;
        platform.require_auth();
        env.storage().instance().set(&DataKey::PausedState, &paused);
        Ok(())
    }

    /// Credit `amount` tokens to `creator`, splitting off `fee_bps` basis
    /// points to the platform. Restricted to the authorized caller (typically escrow).
    /// The caller must have already transferred `amount` tokens to this contract
    /// address before calling. (#959, #960)
    ///
    /// Returns `(farmer_amount, fee_amount)` for the caller's convenience.
    /// Emits a `credit` event on success.
    pub fn credit(
        env: Env,
        creator: Address,
        amount: i128,
        fee_bps: u32,
    ) -> Result<(i128, i128), EarningsError> {
        let paused: bool = env
            .storage()
            .instance()
            .get(&DataKey::PausedState)
            .unwrap_or(false);
        if paused {
            return Err(EarningsError::Paused);
        }
        let authorized_caller: Address = env
            .storage()
            .instance()
            .get(&DataKey::AuthorizedCaller)
            .ok_or(EarningsError::NotInitialised)?;
        authorized_caller.require_auth();

        Self::credit_internal(&env, creator, amount, fee_bps)
    }

    fn credit_internal(
        env: &Env,
        creator: Address,
        amount: i128,
        fee_bps: u32,
    ) -> Result<(i128, i128), EarningsError> {
        if amount <= 0 {
            return Err(EarningsError::InvalidAmount);
        }
        if fee_bps > 10_000 {
            return Err(EarningsError::InvalidFeeBps);
        }

        let platform: Address = env
            .storage()
            .instance()
            .get(&DataKey::Platform)
            .ok_or(EarningsError::NotInitialised)?;
        if creator == platform {
            return Err(EarningsError::CreatorIsPlatform);
        }

        let fee_amount: i128 = Self::compute_fee(amount, fee_bps);
        let farmer_amount: i128 = amount - fee_amount;

        // Accumulate the creator's claimable balance.
        let key = DataKey::Balance(creator.clone());
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        let next_balance = prev
            .checked_add(farmer_amount)
            .ok_or(EarningsError::Overflow)?;
        // Accumulate lifetime earnings (independent of claimable balance, never reset).
        let lifetime_key = DataKey::LifetimeEarned(creator.clone());
        let lifetime_prev: i128 = env.storage().persistent().get(&lifetime_key).unwrap_or(0);
        let next_lifetime = lifetime_prev
            .checked_add(farmer_amount)
            .ok_or(EarningsError::Overflow)?;
        // Accumulate the platform's claimable fee balance.
        let platform_key = DataKey::Balance(platform);
        let platform_prev: i128 = env.storage().persistent().get(&platform_key).unwrap_or(0);
        let next_platform_balance = platform_prev
            .checked_add(fee_amount)
            .ok_or(EarningsError::Overflow)?;

        env.storage().persistent().set(&key, &next_balance);
        env.storage()
            .persistent()
            .set(&lifetime_key, &next_lifetime);
        env.storage()
            .persistent()
            .set(&platform_key, &next_platform_balance);

        // Emit credit event.
        env.events().publish(
            ("creator_earnings", "credit"),
            (creator, farmer_amount, fee_amount),
        );

        Ok((farmer_amount, fee_amount))
    }

    /// Batch credit multiple (creator, amount, fee_bps) tuples in a single call.
    /// - At most `MAX_BATCH_CREDIT` (20) entries are accepted; otherwise
    ///   `EarningsError::BatchTooLarge`.
    /// - Each credit is independent: a failing one emits
    ///   ("earnings", "batch_credit_error", creator) and the batch continues.
    /// - Returns one `(creator, succeeded)` pair per input entry, in order.
    pub fn batch_credit(
        env: Env,
        entries: Vec<(Address, i128, u32)>,
    ) -> Result<Vec<(Address, bool)>, EarningsError> {
        if entries.len() > MAX_BATCH_CREDIT {
            return Err(EarningsError::BatchTooLarge);
        }

        let paused: bool = env
            .storage()
            .instance()
            .get(&DataKey::PausedState)
            .unwrap_or(false);
        if paused {
            return Err(EarningsError::Paused);
        }
        let authorized_caller: Address = env
            .storage()
            .instance()
            .get(&DataKey::AuthorizedCaller)
            .ok_or(EarningsError::NotInitialised)?;
        authorized_caller.require_auth();

        let mut results: Vec<(Address, bool)> = Vec::new(&env);
        for (creator, amount, fee_bps) in entries.iter() {
            match Self::credit_internal(&env, creator.clone(), amount, fee_bps) {
                Ok(_) => results.push_back((creator.clone(), true)),
                Err(_) => {
                    env.events().publish(
                        (
                            symbol_short!("earnings"),
                            soroban_sdk::Symbol::new(&env, "batch_credit_error"),
                            creator.clone(),
                        ),
                        (),
                    );
                    results.push_back((creator.clone(), false));
                }
            }
        }
        Ok(results)
    }

    /// Transfer the caller's entire accumulated balance to themselves via
    /// `token`.  Resets their on-chain balance to zero.
    /// Emits a `claim` event on success.
    pub fn claim(env: Env, creator: Address, token: Address) -> Result<i128, EarningsError> {
        let paused: bool = env
            .storage()
            .instance()
            .get(&DataKey::PausedState)
            .unwrap_or(false);
        if paused {
            return Err(EarningsError::Paused);
        }

        creator.require_auth();

        let key = DataKey::Balance(creator.clone());
        let balance: i128 = env.storage().persistent().get(&key).unwrap_or(0);

        if balance <= 0 {
            return Err(EarningsError::ZeroBalance);
        }

        env.storage().persistent().set(&key, &0_i128);

        token::Client::new(&env, &token).transfer(
            &env.current_contract_address(),
            &creator,
            &balance,
        );

        // Emit claim event.
        env.events()
            .publish(("creator_earnings", "claim"), (creator, balance));

        Ok(balance)
    }

    /// Read-only: return the current claimable balance for `creator`.
    pub fn balance(env: Env, creator: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(creator))
            .unwrap_or(0)
    }

    /// Read-only: return the lifetime total earnings (farmer_amount only) for
    /// `creator`. This counter is incremented on every credit() and never reset
    /// by claim() — it reflects total earnings across all time.
    pub fn lifetime_earned(env: Env, creator: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::LifetimeEarned(creator))
            .unwrap_or(0)
    }

    /// Read-only: return the platform's accumulated fee balance. (#960)
    pub fn platform_balance(env: Env) -> i128 {
        let platform: Address = match env.storage().instance().get(&DataKey::Platform) {
            Some(p) => p,
            None => return 0,
        };
        env.storage()
            .persistent()
            .get(&DataKey::Balance(platform))
            .unwrap_or(0)
    }

    /// Read-only: return the currently-configured platform fee recipient address.
    /// Returns NotInitialised if the contract has not been initialized yet.
    pub fn platform(env: Env) -> Result<Address, EarningsError> {
        env.storage()
            .instance()
            .get(&DataKey::Platform)
            .ok_or(EarningsError::NotInitialised)
    }

    /// Admin-gated contract upgrade.
    /// Only the current platform address can upgrade the contract.
    /// `new_wasm_hash` must not be all zeros.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), EarningsError> {
        let platform: Address = env
            .storage()
            .instance()
            .get(&DataKey::Platform)
            .ok_or(EarningsError::NotInitialised)?;

        platform.require_auth();

        let zero = BytesN::<32>::from_array(&env, &[0u8; 32]);
        if new_wasm_hash == zero {
            return Err(EarningsError::InvalidWasmHash);
        }

        env.deployer().update_current_contract_wasm(new_wasm_hash);
        env.events().publish(("creator_earnings", "upgrade"), ());
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::Address as _,
        token::{Client as TokenClient, StellarAssetClient},
        Address, Env, Vec,
    };

    fn setup() -> (Env, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();

        let platform = Address::generate(&env);
        let authorized_caller = Address::generate(&env);
        let contract_id = env.register(CreatorEarningsContract, ());
        env.as_contract(&contract_id, || {
            CreatorEarningsContract::init(env.clone(), platform.clone()).unwrap();
            CreatorEarningsContract::set_authorized_caller(env.clone(), authorized_caller).unwrap();
        });

        (env, platform, contract_id)
    }

    fn credit(
        env: &Env,
        contract_id: &Address,
        creator: Address,
        amount: i128,
        fee_bps: u32,
    ) -> Result<(i128, i128), EarningsError> {
        env.as_contract(contract_id, || {
            CreatorEarningsContract::credit(env.clone(), creator, amount, fee_bps)
        })
    }

    fn batch_credit(
        env: &Env,
        contract_id: &Address,
        entries: Vec<(Address, i128, u32)>,
    ) -> Result<Vec<(Address, bool)>, EarningsError> {
        env.as_contract(contract_id, || {
            CreatorEarningsContract::batch_credit(env.clone(), entries)
        })
    }

    fn claim(
        env: &Env,
        contract_id: &Address,
        creator: Address,
        token: Address,
    ) -> Result<i128, EarningsError> {
        env.as_contract(contract_id, || {
            CreatorEarningsContract::claim(env.clone(), creator, token)
        })
    }

    fn balance(env: &Env, contract_id: &Address, account: Address) -> i128 {
        env.as_contract(contract_id, || {
            CreatorEarningsContract::balance(env.clone(), account)
        })
    }

    fn lifetime_earned(env: &Env, contract_id: &Address, creator: Address) -> i128 {
        env.as_contract(contract_id, || {
            CreatorEarningsContract::lifetime_earned(env.clone(), creator)
        })
    }

    fn platform_balance(env: &Env, contract_id: &Address) -> i128 {
        env.as_contract(contract_id, || {
            CreatorEarningsContract::platform_balance(env.clone())
        })
    }

    fn seed_balance(env: &Env, contract_id: &Address, creator: Address, amount: i128) {
        env.as_contract(contract_id, || {
            env.storage()
                .persistent()
                .set(&DataKey::Balance(creator), &amount);
        });
    }

    #[test]
    fn platform_getter_requires_initialization() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(CreatorEarningsContract, ());
        let result = env.as_contract(&contract_id, || {
            CreatorEarningsContract::platform(env.clone())
        });
        assert_eq!(result, Err(EarningsError::NotInitialised));
    }

    #[test]
    fn platform_can_update_its_address() {
        let (env, _, contract_id) = setup();
        let replacement = Address::generate(&env);
        env.as_contract(&contract_id, || {
            CreatorEarningsContract::init(env.clone(), replacement.clone()).unwrap();
        });
        let platform = env.as_contract(&contract_id, || {
            CreatorEarningsContract::platform(env.clone())
        });
        assert_eq!(platform, Ok(replacement));
    }

    #[test]
    fn credit_splits_fee_and_tracks_platform_balance() {
        let (env, platform, contract_id) = setup();
        let creator = Address::generate(&env);
        let (farmer_amount, fee_amount) =
            credit(&env, &contract_id, creator.clone(), 10_000, 2500).unwrap();

        assert_eq!((farmer_amount, fee_amount), (7_500, 2_500));
        assert_eq!(balance(&env, &contract_id, creator), 7_500);
        assert_eq!(platform_balance(&env, &contract_id), 2_500);
        assert_ne!(platform, Address::generate(&env));
    }

    #[test]
    fn credit_boundaries_conserve_amount_and_do_not_overflow() {
        let (env, _, contract_id) = setup();
        let amounts: &[i128] = &[1, 10_000, 1_000_000, i128::MAX / 2];
        let fee_rates: &[u32] = &[0, 1, 250, 5_000, 9_999, 10_000];

        for &amount in amounts {
            for &fee_bps in fee_rates {
                let platform = Address::generate(&env);
                env.as_contract(&contract_id, || {
                    env.storage().instance().set(&DataKey::Platform, &platform);
                });
                let creator = Address::generate(&env);
                let (farmer_amount, fee_amount) =
                    credit(&env, &contract_id, creator.clone(), amount, fee_bps).unwrap();
                assert_eq!(farmer_amount + fee_amount, amount);
                assert_eq!(
                    fee_amount,
                    CreatorEarningsContract::compute_fee(amount, fee_bps)
                );
                assert_eq!(balance(&env, &contract_id, creator), farmer_amount);
            }
        }
    }

    #[test]
    fn credit_rejects_invalid_amount_and_fee() {
        let (env, _, contract_id) = setup();
        let creator = Address::generate(&env);
        assert_eq!(
            credit(&env, &contract_id, creator.clone(), 0, 250),
            Err(EarningsError::InvalidAmount)
        );
        assert_eq!(
            credit(&env, &contract_id, creator.clone(), -1, 250),
            Err(EarningsError::InvalidAmount)
        );
        assert_eq!(
            credit(&env, &contract_id, creator, 1_000, 10_001),
            Err(EarningsError::InvalidFeeBps)
        );
    }

    #[test]
    fn credit_rejects_platform_as_creator() {
        let (env, platform, contract_id) = setup();
        assert_eq!(
            credit(&env, &contract_id, platform, 1_000, 250),
            Err(EarningsError::CreatorIsPlatform)
        );
    }

    #[test]
    fn credit_requires_authorized_caller_configuration() {
        let env = Env::default();
        env.mock_all_auths();
        let platform = Address::generate(&env);
        let contract_id = env.register(CreatorEarningsContract, ());
        env.as_contract(&contract_id, || {
            CreatorEarningsContract::init(env.clone(), platform).unwrap();
        });
        let result = credit(&env, &contract_id, Address::generate(&env), 1_000, 0);
        assert_eq!(result, Err(EarningsError::NotInitialised));
    }

    #[test]
    fn batch_credit_rejects_more_than_twenty_entries() {
        let (env, _, contract_id) = setup();
        let mut entries: Vec<(Address, i128, u32)> = Vec::new(&env);
        for _ in 0..21 {
            entries.push_back((Address::generate(&env), 1_000, 0));
        }
        assert_eq!(
            batch_credit(&env, &contract_id, entries),
            Err(EarningsError::BatchTooLarge)
        );
    }

    #[test]
    fn batch_credit_continues_after_an_invalid_entry() {
        let (env, _, contract_id) = setup();
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let charlie = Address::generate(&env);
        let mut entries: Vec<(Address, i128, u32)> = Vec::new(&env);
        entries.push_back((alice.clone(), 1_000, 0));
        entries.push_back((bob.clone(), 0, 0));
        entries.push_back((charlie.clone(), 2_000, 250));

        let results = batch_credit(&env, &contract_id, entries).unwrap();
        assert_eq!(results.len(), 3);
        assert_eq!(results.get(0), Some((alice.clone(), true)));
        assert_eq!(results.get(1), Some((bob.clone(), false)));
        assert_eq!(results.get(2), Some((charlie.clone(), true)));
        assert_eq!(balance(&env, &contract_id, alice), 1_000);
        assert_eq!(balance(&env, &contract_id, bob), 0);
        assert_eq!(balance(&env, &contract_id, charlie), 1_950);
    }

    #[test]
    fn empty_batch_succeeds() {
        let (env, _, contract_id) = setup();
        let entries: Vec<(Address, i128, u32)> = Vec::new(&env);
        assert!(batch_credit(&env, &contract_id, entries)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn lifetime_earned_accumulates_across_credits() {
        let (env, _, contract_id) = setup();
        let creator = Address::generate(&env);
        credit(&env, &contract_id, creator.clone(), 1_000, 0).unwrap();
        credit(&env, &contract_id, creator.clone(), 500, 250).unwrap();
        assert_eq!(lifetime_earned(&env, &contract_id, creator), 1_488);
    }

    #[test]
    fn claim_rejects_empty_balance() {
        let (env, _, contract_id) = setup();
        let creator = Address::generate(&env);
        let token = Address::generate(&env);
        assert_eq!(
            claim(&env, &contract_id, creator, token),
            Err(EarningsError::ZeroBalance)
        );
    }

    #[test]
    fn failed_token_transfer_restores_the_claimable_balance() {
        let (env, _, contract_id) = setup();
        let creator = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        seed_balance(&env, &contract_id, creator.clone(), 500);

        let client = CreatorEarningsContractClient::new(&env, &contract_id);
        assert!(client.try_claim(&creator, &token).is_err());
        assert_eq!(balance(&env, &contract_id, creator), 500);
    }

    #[test]
    fn claim_transfers_funds_and_keeps_lifetime_earnings() {
        let (env, _, contract_id) = setup();
        let creator = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let token_admin = StellarAssetClient::new(&env, &token);

        credit(&env, &contract_id, creator.clone(), 1_000, 250).unwrap();
        token_admin.mint(&contract_id, &975);
        assert_eq!(
            claim(&env, &contract_id, creator.clone(), token.clone()),
            Ok(975)
        );
        assert_eq!(balance(&env, &contract_id, creator.clone()), 0);
        assert_eq!(lifetime_earned(&env, &contract_id, creator.clone()), 975);
        assert_eq!(TokenClient::new(&env, &token).balance(&creator), 975);
    }

    #[test]
    fn pause_blocks_credit_and_claim_but_keeps_balance_readable() {
        let (env, _, contract_id) = setup();
        let creator = Address::generate(&env);
        let token = Address::generate(&env);
        seed_balance(&env, &contract_id, creator.clone(), 500);

        env.as_contract(&contract_id, || {
            CreatorEarningsContract::set_paused(env.clone(), true).unwrap();
        });
        assert_eq!(
            credit(&env, &contract_id, creator.clone(), 1_000, 0),
            Err(EarningsError::Paused)
        );
        assert_eq!(
            claim(&env, &contract_id, creator.clone(), token),
            Err(EarningsError::Paused)
        );
        assert_eq!(balance(&env, &contract_id, creator.clone()), 500);

        env.as_contract(&contract_id, || {
            CreatorEarningsContract::set_paused(env.clone(), false).unwrap();
        });
        assert!(credit(&env, &contract_id, creator.clone(), 1_000, 0).is_ok());
    }

    #[test]
    fn upgrade_rejects_zero_hash() {
        let (env, _, contract_id) = setup();
        let zero_hash = BytesN::<32>::from_array(&env, &[0u8; 32]);
        let result = env.as_contract(&contract_id, || {
            CreatorEarningsContract::upgrade(env.clone(), zero_hash)
        });
        assert_eq!(result, Err(EarningsError::InvalidWasmHash));
    }

    #[test]
    fn upgrade_requires_initialization() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(CreatorEarningsContract, ());
        let hash = BytesN::<32>::from_array(&env, &[1u8; 32]);
        let result = env.as_contract(&contract_id, || {
            CreatorEarningsContract::upgrade(env.clone(), hash)
        });
        assert_eq!(result, Err(EarningsError::NotInitialised));
    }
}
