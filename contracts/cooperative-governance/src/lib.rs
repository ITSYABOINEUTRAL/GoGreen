#![no_std]
//! Cooperative Governance — Soroban contract (issue #415)
//!
//! Stores the signer set and approval threshold for a cooperative treasury and
//! records every policy change in an auditable history.
//!
//! ## Invariants
//!   I1 — A policy always has at least one signer and no duplicate signers.
//!   I2 — 1 <= threshold <= signer_count. A threshold larger than the signer
//!        set can never be met; an empty signer set cannot recover.
//!   I3 — Only an address in the current signer set may change the policy.
//!   I4 — Every change appends an entry to the on-chain history.
//!
//! ## Events
//! ### policy_updated
//! Topic: `("coop_gov", "policy_updated")`
//! Data: `(changed_by: Address, signer_count: u32, threshold: u32, effective_ledger: u32)`

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Env, Vec,
};

/// Upper bound on cooperative signer slots to keep on-chain validation bounded.
pub const MAX_SIGNERS: u32 = 20;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GovernanceError {
    /// Contract has not been initialised yet.
    NotInitialised = 1,
    /// Contract was already initialised.
    AlreadyInitialised = 2,
    /// Caller is not part of the current authorized signer set.
    Unauthorized = 3,
    /// Signer set is empty; the policy could never be met or recovered.
    EmptySignerSet = 4,
    /// The same address appears more than once in the signer set.
    DuplicateSigner = 5,
    /// Threshold is zero; no approval would be required.
    InvalidThreshold = 6,
    /// Threshold exceeds the active signer count; it can never be met.
    ThresholdExceedsSigners = 7,
    /// Signer set exceeds MAX_SIGNERS.
    SignerLimitExceeded = 8,
}

// ---------------------------------------------------------------------------
// Types and storage keys
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GovernancePolicy {
    pub signers: Vec<Address>,
    pub threshold: u32,
    pub effective_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GovernancePolicyPreview {
    pub signers: Vec<Address>,
    pub signer_count: u32,
    pub required_approvals: u32,
    pub effective_ledger: u32,
    pub valid: bool,
    /// 0 when valid; otherwise the GovernanceError discriminant that applies.
    pub reason_code: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyHistoryEntry {
    pub changed_by: Address,
    pub old_signers: Vec<Address>,
    pub old_threshold: u32,
    pub new_signers: Vec<Address>,
    pub new_threshold: u32,
    pub effective_ledger: u32,
    pub ledger: u32,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Policy,
    History,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct CooperativeGovernanceContract;

#[contractimpl]
impl CooperativeGovernanceContract {
    fn validate_policy(env: &Env, signers: &Vec<Address>, threshold: u32) -> Result<(), GovernanceError> {
        if signers.is_empty() {
            return Err(GovernanceError::EmptySignerSet);
        }
        if signers.len() > MAX_SIGNERS {
            return Err(GovernanceError::SignerLimitExceeded);
        }
        if threshold == 0 {
            return Err(GovernanceError::InvalidThreshold);
        }
        if threshold > signers.len() {
            return Err(GovernanceError::ThresholdExceedsSigners);
        }

        let mut seen: Vec<Address> = Vec::new(env);
        for signer in signers.iter() {
            if seen.contains(&signer) {
                return Err(GovernanceError::DuplicateSigner);
            }
            seen.push_back(signer);
        }
        Ok(())
    }

    /// Initialise the cooperative governance policy.
    pub fn init(
        env: Env,
        admin: Address,
        signers: Vec<Address>,
        threshold: u32,
    ) -> Result<GovernancePolicy, GovernanceError> {
        if env.storage().instance().has(&DataKey::Policy) {
            return Err(GovernanceError::AlreadyInitialised);
        }
        admin.require_auth();
        Self::validate_policy(&env, &signers, threshold)?;

        let ledger = env.ledger().sequence();
        let policy = GovernancePolicy {
            signers: signers.clone(),
            threshold,
            effective_ledger: ledger.saturating_add(1),
        };
        env.storage().instance().set(&DataKey::Policy, &policy);

        let mut history: Vec<PolicyHistoryEntry> = Vec::new(&env);
        history.push_back(PolicyHistoryEntry {
            changed_by: admin.clone(),
            old_signers: Vec::new(&env),
            old_threshold: 0,
            new_signers: signers.clone(),
            new_threshold: threshold,
            effective_ledger: policy.effective_ledger,
            ledger,
        });
        env.storage().instance().set(&DataKey::History, &history);

        env.events().publish(
            (symbol_short!("coop_gov"), symbol_short!("policy")),
            (admin, signers.len(), threshold, policy.effective_ledger),
        );

        Ok(policy)
    }

    /// Return the current policy, or NotInitialised before `init`.
    pub fn get_policy(env: Env) -> Result<GovernancePolicy, GovernanceError> {
        env.storage()
            .instance()
            .get(&DataKey::Policy)
            .ok_or(GovernanceError::NotInitialised)
    }

    /// Preview the policy that would result from `signers` and `threshold`.
    /// Shows signer count, required approvals and the effective ledger.
    pub fn preview_policy(
        env: Env,
        signers: Vec<Address>,
        threshold: u32,
    ) -> GovernancePolicyPreview {
        let effective_ledger = env.ledger().sequence().saturating_add(1);
        let signer_count = signers.len();
        match Self::validate_policy(&env, &signers, threshold) {
            Ok(()) => GovernancePolicyPreview {
                signers,
                signer_count,
                required_approvals: threshold,
                effective_ledger,
                valid: true,
                reason_code: 0,
            },
            Err(err) => GovernancePolicyPreview {
                signers,
                signer_count,
                required_approvals: threshold,
                effective_ledger,
                valid: false,
                reason_code: err as u32,
            },
        }
    }

    /// Change the signer set and/or threshold.
    /// Requires the caller to be a signer in the current policy and pass
    /// `require_auth`. Invalid policies (empty signers, duplicates, threshold 0
    /// or threshold greater than the signer count) are rejected.
    pub fn update_policy(
        env: Env,
        caller: Address,
        signers: Vec<Address>,
        threshold: u32,
    ) -> Result<GovernancePolicy, GovernanceError> {
        let current: GovernancePolicy = env
            .storage()
            .instance()
            .get(&DataKey::Policy)
            .ok_or(GovernanceError::NotInitialised)?;

        caller.require_auth();
        if !current.signers.contains(&caller) {
            return Err(GovernanceError::Unauthorized);
        }
        Self::validate_policy(&env, &signers, threshold)?;

        let ledger = env.ledger().sequence();
        let policy = GovernancePolicy {
            signers: signers.clone(),
            threshold,
            effective_ledger: ledger.saturating_add(1),
        };
        env.storage().instance().set(&DataKey::Policy, &policy);

        let mut history: Vec<PolicyHistoryEntry> = env
            .storage()
            .instance()
            .get(&DataKey::History)
            .unwrap_or_else(|| Vec::new(&env));
        history.push_back(PolicyHistoryEntry {
            changed_by: caller.clone(),
            old_signers: current.signers,
            old_threshold: current.threshold,
            new_signers: signers.clone(),
            new_threshold: threshold,
            effective_ledger: policy.effective_ledger,
            ledger,
        });
        env.storage().instance().set(&DataKey::History, &history);

        env.events().publish(
            (symbol_short!("coop_gov"), symbol_short!("policy")),
            (caller, signers.len(), threshold, policy.effective_ledger),
        );

        Ok(policy)
    }

    /// Auditable history of every policy change, oldest first.
    pub fn get_history(env: Env) -> Vec<PolicyHistoryEntry> {
        env.storage()
            .instance()
            .get(&DataKey::History)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// True when `address` is an active signer in the current policy.
    pub fn is_signer(env: Env, address: Address) -> bool {
        match env
            .storage()
            .instance()
            .get::<DataKey, GovernancePolicy>(&DataKey::Policy)
        {
            Some(policy) => policy.signers.contains(&address),
            None => false,
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, vec, Env};

    fn setup() -> (Env, Address, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let a = Address::generate(&env);
        let b = Address::generate(&env);
        let contract_id = env.register(CooperativeGovernanceContract, ());
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        client.init(&admin, &vec![&env, a.clone(), b.clone(), admin.clone()], &2u32);
        (env, contract_id, admin, a, b)
    }

    #[test]
    fn init_sets_policy_and_effective_ledger() {
        let (env, contract_id, admin, a, b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let policy = client.get_policy();
        assert_eq!(policy.threshold, 2);
        assert_eq!(policy.signers.len(), 3);
        assert_eq!(policy.effective_ledger, env.ledger().sequence() + 1);
        assert!(client.is_signer(&admin));
        assert!(client.is_signer(&a));
        assert!(client.is_signer(&b));
    }

    #[test]
    fn preview_reports_signer_count_and_required_approvals() {
        let (env, contract_id, _admin, a, b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let preview = client.preview_policy(&vec![&env, a, b], &1u32);
        assert!(preview.valid);
        assert_eq!(preview.signer_count, 2);
        assert_eq!(preview.required_approvals, 1);
        assert_eq!(preview.reason_code, 0);
    }

    #[test]
    fn preview_rejects_threshold_above_signer_count() {
        let (env, contract_id, _admin, a, _b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let preview = client.preview_policy(&vec![&env, a], &2u32);
        assert!(!preview.valid);
        assert_eq!(preview.reason_code, GovernanceError::ThresholdExceedsSigners as u32);
    }

    #[test]
    fn preview_rejects_empty_signer_set_as_unrecoverable() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(CooperativeGovernanceContract, ());
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let preview = client.preview_policy(&vec![&env], &1u32);
        assert!(!preview.valid);
        assert_eq!(preview.reason_code, GovernanceError::EmptySignerSet as u32);
    }

    #[test]
    fn update_policy_requires_current_signer_authorization() {
        let (env, contract_id, _admin, _a, b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let outsider = Address::generate(&env);
        let result = client.try_update_policy(&outsider, &vec![&env, b], &1u32);
        assert_eq!(result, Err(Ok(GovernanceError::Unauthorized)));
    }

    #[test]
    fn update_policy_rejects_threshold_that_cannot_be_met() {
        let (env, contract_id, admin, a, _b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let result = client.try_update_policy(&admin, &vec![&env, a], &2u32);
        assert_eq!(result, Err(Ok(GovernanceError::ThresholdExceedsSigners)));
    }

    #[test]
    fn update_policy_rejects_duplicate_signers_and_zero_threshold() {
        let (env, contract_id, admin, a, _b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let dup = client.try_update_policy(&admin, &vec![&env, a.clone(), a.clone()], &1u32);
        assert_eq!(dup, Err(Ok(GovernanceError::DuplicateSigner)));
        let zero = client.try_update_policy(&admin, &vec![&env, a], &0u32);
        assert_eq!(zero, Err(Ok(GovernanceError::InvalidThreshold)));
    }

    #[test]
    fn update_policy_records_history_with_effective_ledger() {
        let (env, contract_id, admin, a, b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let updated = client.update_policy(&admin, &vec![&env, a.clone(), b.clone()], &1u32);
        assert_eq!(updated.threshold, 1);
        assert_eq!(updated.signers.len(), 2);
        assert_eq!(updated.effective_ledger, env.ledger().sequence() + 1);

        let history = client.get_history();
        assert_eq!(history.len(), 2);
        let last = history.get(1).unwrap();
        assert_eq!(last.changed_by, admin);
        assert_eq!(last.old_threshold, 2);
        assert_eq!(last.new_threshold, 1);
        assert_eq!(last.new_signers.len(), 2);
        assert_eq!(last.effective_ledger, updated.effective_ledger);
    }

    #[test]
    fn cannot_initialise_twice() {
        let (env, contract_id, admin, a, _b) = setup();
        let client = CooperativeGovernanceContractClient::new(&env, &contract_id);
        let again = client.try_init(&admin, &vec![&env, a], &1u32);
        assert_eq!(again, Err(Ok(GovernanceError::AlreadyInitialised)));
    }
}
