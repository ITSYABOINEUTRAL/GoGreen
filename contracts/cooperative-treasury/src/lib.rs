#![no_std]
//! Cooperative Treasury — Soroban contract (issue #416)
//!
//! Tracks cooperative treasury signers and requires member approval before a
//! treasury withdrawal executes.
//!
//! ## Invariants
//!   I1 — A withdrawal proposal records destination, asset, amount, expiration,
//!        a canonical proposal hash and its approvals.
//!   I2 — Approvals bind to the canonical proposal hash. Changing proposal
//!        details produces a new hash and clears earlier approvals.
//!   I3 — Only distinct active signers count toward the threshold.
//!   I4 — Execution requires the configured threshold, a live (not expired)
//!        proposal and a pending status. Execution records the final
//!        transaction hash and ledger sequence.
//!
//! ## Events
//! ### proposed
//! Topic: `("coop_treasury", "proposed")`
//! Data: `(proposal_id: u64, proposer: Address, amount: i128, expires_at_ledger: u32)`
//!
//! ### approved
//! Topic: `("coop_treasury", "approved")`
//! Data: `(proposal_id: u64, signer: Address)`
//!
//! ### executed
//! Topic: `("coop_treasury", "executed")`
//! Data: `(proposal_id: u64, executor: Address, tx_hash: BytesN<32>)`

use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Bytes, BytesN, Env,
    Vec,
};

pub const MAX_SIGNERS: u32 = 20;
pub const STATUS_PENDING: u32 = 0;
pub const STATUS_EXECUTED: u32 = 1;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TreasuryError {
    NotInitialised = 1,
    AlreadyInitialised = 2,
    Unauthorized = 3,
    EmptySignerSet = 4,
    DuplicateSigner = 5,
    InvalidThreshold = 6,
    ThresholdExceedsSigners = 7,
    SignerLimitExceeded = 8,
    ProposalNotFound = 9,
    ProposalNotPending = 10,
    InvalidAmount = 11,
    InvalidExpiry = 12,
    Expired = 13,
    AlreadyApproved = 14,
    ThresholdNotMet = 15,
}

// ---------------------------------------------------------------------------
// Types and storage keys
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryPolicy {
    pub signers: Vec<Address>,
    pub threshold: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawalApproval {
    pub signer: Address,
    pub proposal_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawalProposal {
    pub id: u64,
    pub proposer: Address,
    pub destination: Address,
    pub asset: Address,
    pub amount: i128,
    pub expires_at_ledger: u32,
    pub proposal_hash: BytesN<32>,
    pub approvals: Vec<WithdrawalApproval>,
    pub status: u32,
    pub tx_hash: Option<BytesN<32>>,
    pub executed_ledger: Option<u32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawalPreview {
    pub proposal_id: u64,
    pub destination: Address,
    pub asset: Address,
    pub amount: i128,
    pub expires_at_ledger: u32,
    pub required_approvals: u32,
    pub approval_count: u32,
    pub can_execute: bool,
    pub expired: bool,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Policy,
    NextProposalId,
    Proposal(u64),
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct CooperativeTreasuryContract;

#[contractimpl]
impl CooperativeTreasuryContract {
    fn validate_policy(env: &Env, signers: &Vec<Address>, threshold: u32) -> Result<(), TreasuryError> {
        if signers.is_empty() {
            return Err(TreasuryError::EmptySignerSet);
        }
        if signers.len() > MAX_SIGNERS {
            return Err(TreasuryError::SignerLimitExceeded);
        }
        if threshold == 0 {
            return Err(TreasuryError::InvalidThreshold);
        }
        if threshold > signers.len() {
            return Err(TreasuryError::ThresholdExceedsSigners);
        }
        let mut seen: Vec<Address> = Vec::new(env);
        for signer in signers.iter() {
            if seen.contains(&signer) {
                return Err(TreasuryError::DuplicateSigner);
            }
            seen.push_back(signer);
        }
        Ok(())
    }

    fn canonical_hash(
        env: &Env,
        destination: &Address,
        asset: &Address,
        amount: i128,
        expires_at_ledger: u32,
    ) -> BytesN<32> {
        let mut payload: Bytes = destination.clone().to_xdr(env);
        payload.append(&asset.clone().to_xdr(env));
        payload.append(&amount.to_xdr(env));
        payload.append(&expires_at_ledger.to_xdr(env));
        env.crypto().sha256(&payload).to_bytes()
    }

    fn load_policy(env: &Env) -> Result<TreasuryPolicy, TreasuryError> {
        env.storage()
            .instance()
            .get(&DataKey::Policy)
            .ok_or(TreasuryError::NotInitialised)
    }

    fn load_proposal(env: &Env, id: u64) -> Result<WithdrawalProposal, TreasuryError> {
        env.storage()
            .persistent()
            .get(&DataKey::Proposal(id))
            .ok_or(TreasuryError::ProposalNotFound)
    }

    fn validate_expiry(env: &Env, expires_at_ledger: u32) -> Result<(), TreasuryError> {
        if expires_at_ledger <= env.ledger().sequence() {
            return Err(TreasuryError::InvalidExpiry);
        }
        Ok(())
    }

    /// Initialise treasury signers and approval threshold.
    pub fn init(
        env: Env,
        admin: Address,
        signers: Vec<Address>,
        threshold: u32,
    ) -> Result<TreasuryPolicy, TreasuryError> {
        if env.storage().instance().has(&DataKey::Policy) {
            return Err(TreasuryError::AlreadyInitialised);
        }
        admin.require_auth();
        Self::validate_policy(&env, &signers, threshold)?;
        let policy = TreasuryPolicy {
            signers,
            threshold,
        };
        env.storage().instance().set(&DataKey::Policy, &policy);
        env.storage().instance().set(&DataKey::NextProposalId, &1u64);
        Ok(policy)
    }

    pub fn get_policy(env: Env) -> Result<TreasuryPolicy, TreasuryError> {
        Self::load_policy(&env)
    }

    /// Update the signer set and threshold. Only an active signer may change it.
    pub fn set_policy(
        env: Env,
        caller: Address,
        signers: Vec<Address>,
        threshold: u32,
    ) -> Result<TreasuryPolicy, TreasuryError> {
        let current = Self::load_policy(&env)?;
        caller.require_auth();
        if !current.signers.contains(&caller) {
            return Err(TreasuryError::Unauthorized);
        }
        Self::validate_policy(&env, &signers, threshold)?;
        let policy = TreasuryPolicy {
            signers,
            threshold,
        };
        env.storage().instance().set(&DataKey::Policy, &policy);
        Ok(policy)
    }

    /// Create a withdrawal proposal. Details and expiration are visible before voting.
    pub fn create_withdrawal(
        env: Env,
        proposer: Address,
        destination: Address,
        asset: Address,
        amount: i128,
        expires_at_ledger: u32,
    ) -> Result<WithdrawalProposal, TreasuryError> {
        let policy = Self::load_policy(&env)?;
        proposer.require_auth();
        if !policy.signers.contains(&proposer) {
            return Err(TreasuryError::Unauthorized);
        }
        if amount <= 0 {
            return Err(TreasuryError::InvalidAmount);
        }
        Self::validate_expiry(&env, expires_at_ledger)?;

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextProposalId)
            .unwrap_or(1);
        let proposal_hash =
            Self::canonical_hash(&env, &destination, &asset, amount, expires_at_ledger);
        let proposal = WithdrawalProposal {
            id,
            proposer: proposer.clone(),
            destination: destination.clone(),
            asset: asset.clone(),
            amount,
            expires_at_ledger,
            proposal_hash: proposal_hash.clone(),
            approvals: Vec::new(&env),
            status: STATUS_PENDING,
            tx_hash: None,
            executed_ledger: None,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Proposal(id), &proposal);
        env.storage()
            .instance()
            .set(&DataKey::NextProposalId, &(id + 1));

        env.events().publish(
            (symbol_short!("coop_treasury"), symbol_short!("proposed")),
            (id, proposer, amount, expires_at_ledger),
        );
        Ok(proposal)
    }

    /// Change proposal details. Recomputes the canonical hash and clears all
    /// earlier approvals so they cannot authorize the new details.
    pub fn update_withdrawal(
        env: Env,
        caller: Address,
        id: u64,
        destination: Address,
        asset: Address,
        amount: i128,
        expires_at_ledger: u32,
    ) -> Result<WithdrawalProposal, TreasuryError> {
        let policy = Self::load_policy(&env)?;
        caller.require_auth();
        if !policy.signers.contains(&caller) {
            return Err(TreasuryError::Unauthorized);
        }
        if amount <= 0 {
            return Err(TreasuryError::InvalidAmount);
        }
        Self::validate_expiry(&env, expires_at_ledger)?;

        let mut proposal = Self::load_proposal(&env, id)?;
        if proposal.status != STATUS_PENDING {
            return Err(TreasuryError::ProposalNotPending);
        }
        proposal.destination = destination.clone();
        proposal.asset = asset.clone();
        proposal.amount = amount;
        proposal.expires_at_ledger = expires_at_ledger;
        proposal.proposal_hash =
            Self::canonical_hash(&env, &destination, &asset, amount, expires_at_ledger);
        // Earlier approvals bound to the old hash are invalidated.
        proposal.approvals = Vec::new(&env);
        env.storage()
            .persistent()
            .set(&DataKey::Proposal(id), &proposal);
        Ok(proposal)
    }

    /// Approve the current proposal hash. Only distinct active signers count.
    pub fn approve_withdrawal(
        env: Env,
        approver: Address,
        id: u64,
    ) -> Result<WithdrawalProposal, TreasuryError> {
        let policy = Self::load_policy(&env)?;
        approver.require_auth();
        if !policy.signers.contains(&approver) {
            return Err(TreasuryError::Unauthorized);
        }
        let mut proposal = Self::load_proposal(&env, id)?;
        if proposal.status != STATUS_PENDING {
            return Err(TreasuryError::ProposalNotPending);
        }
        if env.ledger().sequence() >= proposal.expires_at_ledger {
            return Err(TreasuryError::Expired);
        }
        for approval in proposal.approvals.iter() {
            if approval.signer == approver {
                return Err(TreasuryError::AlreadyApproved);
            }
        }
        proposal.approvals.push_back(WithdrawalApproval {
            signer: approver.clone(),
            proposal_hash: proposal.proposal_hash.clone(),
        });
        env.storage()
            .persistent()
            .set(&DataKey::Proposal(id), &proposal);

        env.events().publish(
            (symbol_short!("coop_treasury"), symbol_short!("approved")),
            (id, approver),
        );
        Ok(proposal)
    }

    /// Count distinct active signers whose approval matches the current proposal hash.
    pub fn approval_count(env: Env, id: u64) -> Result<u32, TreasuryError> {
        let policy = Self::load_policy(&env)?;
        let proposal = Self::load_proposal(&env, id)?;
        Ok(Self::valid_approval_count(&env, &policy, &proposal))
    }

    fn valid_approval_count(env: &Env, policy: &TreasuryPolicy, proposal: &WithdrawalProposal) -> u32 {
        let mut counted: Vec<Address> = Vec::new(env);
        for approval in proposal.approvals.iter() {
            if approval.proposal_hash != proposal.proposal_hash {
                continue;
            }
            if !policy.signers.contains(&approval.signer) {
                continue;
            }
            if !counted.contains(&approval.signer) {
                counted.push_back(approval.signer);
            }
        }
        counted.len()
    }

    /// Preview a proposal's details, approval progress and whether it can execute.
    pub fn preview_withdrawal(env: Env, id: u64) -> Result<WithdrawalPreview, TreasuryError> {
        let policy = Self::load_policy(&env)?;
        let proposal = Self::load_proposal(&env, id)?;
        let approval_count = Self::valid_approval_count(&env, &policy, &proposal);
        let expired = env.ledger().sequence() >= proposal.expires_at_ledger;
        let can_execute =
            proposal.status == STATUS_PENDING && !expired && approval_count >= policy.threshold;
        Ok(WithdrawalPreview {
            proposal_id: proposal.id,
            destination: proposal.destination,
            asset: proposal.asset,
            amount: proposal.amount,
            expires_at_ledger: proposal.expires_at_ledger,
            required_approvals: policy.threshold,
            approval_count,
            can_execute,
            expired,
        })
    }

    /// Execute a withdrawal only after the required distinct signer approvals.
    /// Records the final transaction hash and execution ledger.
    pub fn execute_withdrawal(
        env: Env,
        executor: Address,
        id: u64,
        tx_hash: BytesN<32>,
    ) -> Result<WithdrawalProposal, TreasuryError> {
        let policy = Self::load_policy(&env)?;
        executor.require_auth();
        if !policy.signers.contains(&executor) {
            return Err(TreasuryError::Unauthorized);
        }
        let mut proposal = Self::load_proposal(&env, id)?;
        if proposal.status != STATUS_PENDING {
            return Err(TreasuryError::ProposalNotPending);
        }
        if env.ledger().sequence() >= proposal.expires_at_ledger {
            return Err(TreasuryError::Expired);
        }
        let approvals = Self::valid_approval_count(&env, &policy, &proposal);
        if approvals < policy.threshold {
            return Err(TreasuryError::ThresholdNotMet);
        }

        let ledger = env.ledger().sequence();
        proposal.status = STATUS_EXECUTED;
        proposal.tx_hash = Some(tx_hash.clone());
        proposal.executed_ledger = Some(ledger);
        env.storage()
            .persistent()
            .set(&DataKey::Proposal(id), &proposal);

        env.events().publish(
            (symbol_short!("coop_treasury"), symbol_short!("executed")),
            (id, executor, tx_hash),
        );
        Ok(proposal)
    }

    pub fn get_withdrawal(env: Env, id: u64) -> Result<WithdrawalProposal, TreasuryError> {
        Self::load_proposal(&env, id)
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger as _},
        vec, Env,
    };

    fn setup() -> (Env, Address, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let a = Address::generate(&env);
        let b = Address::generate(&env);
        let c = Address::generate(&env);
        let contract_id = env.register(CooperativeTreasuryContract, ());
        let client = CooperativeTreasuryContractClient::new(&env, &contract_id);
        client.init(&a, &vec![&env, a.clone(), b.clone()], &2u32);
        (env, contract_id, a, b, c)
    }

    fn expires(env: &Env) -> u32 {
        env.ledger().sequence() + 100
    }

    #[test]
    fn proposal_shows_destination_asset_amount_and_expiration() {
        let (env, contract_id, a, _b, _c) = setup();
        let client = CooperativeTreasuryContractClient::new(&env, &contract_id);
        let dest = Address::generate(&env);
        let asset = Address::generate(&env);
        let expiry = expires(&env);
        let proposal = client.create_withdrawal(&a, &dest, &asset, &500i128, &expiry);
        assert_eq!(proposal.destination, dest);
        assert_eq!(proposal.asset, asset);
        assert_eq!(proposal.amount, 500);
        assert_eq!(proposal.expires_at_ledger, expiry);
        assert_eq!(proposal.approvals.len(), 0);
        assert_eq!(proposal.status, STATUS_PENDING);
    }

    #[test]
    fn only_distinct_active_signers_count_toward_threshold() {
        let (env, contract_id, a, b, c) = setup();
        let client = CooperativeTreasuryContractClient::new(&env, &contract_id);
        let dest = Address::generate(&env);
        let asset = Address::generate(&env);
        let id = client
            .create_withdrawal(&a, &dest, &asset, &500i128, &expires(&env))
            .id;
        assert_eq!(client.approval_count(&id), 0);
        client.approve_withdrawal(&a, &id);
        assert_eq!(client.approval_count(&id), 1);
        let duplicate = client.try_approve_withdrawal(&a, &id);
        assert_eq!(duplicate, Err(Ok(TreasuryError::AlreadyApproved)));
        assert_eq!(client.approval_count(&id), 1);
        let outsider = client.try_approve_withdrawal(&c, &id);
        assert_eq!(outsider, Err(Ok(TreasuryError::Unauthorized)));
        client.approve_withdrawal(&b, &id);
        assert_eq!(client.approval_count(&id), 2);
    }

    #[test]
    fn changing_proposal_details_invalidates_earlier_approvals() {
        let (env, contract_id, a, b, _c) = setup();
        let client = CooperativeTreasuryContractClient::new(&env, &contract_id);
        let dest = Address::generate(&env);
        let asset = Address::generate(&env);
        let expiry = expires(&env);
        let proposal = client.create_withdrawal(&a, &dest, &asset, &500i128, &expiry);
        client.approve_withdrawal(&a, &proposal.id);
        assert_eq!(client.approval_count(&proposal.id), 1);

        let new_dest = Address::generate(&env);
        let updated = client.update_withdrawal(&a, &proposal.id, &new_dest, &asset, &900i128, &expiry);
        assert_eq!(updated.approvals.len(), 0);
        assert_eq!(updated.proposal_hash == proposal.proposal_hash, false);
        assert_eq!(client.approval_count(&proposal.id), 0);
        let result = client.try_execute_withdrawal(&b, &proposal.id, &BytesN::from_array(&env, &[1u8; 32]));
        assert_eq!(result, Err(Ok(TreasuryError::ThresholdNotMet)));
    }

    #[test]
    fn execution_requires_threshold_and_records_tx_hash() {
        let (env, contract_id, a, b, _c) = setup();
        let client = CooperativeTreasuryContractClient::new(&env, &contract_id);
        let dest = Address::generate(&env);
        let asset = Address::generate(&env);
        let id = client
            .create_withdrawal(&a, &dest, &asset, &500i128, &expires(&env))
            .id;
        client.approve_withdrawal(&a, &id);
        let tx = BytesN::from_array(&env, &[7u8; 32]);
        assert_eq!(
            client.try_execute_withdrawal(&a, &id, &tx),
            Err(Ok(TreasuryError::ThresholdNotMet))
        );
        client.approve_withdrawal(&b, &id);
        let executed = client.execute_withdrawal(&b, &id, &tx);
        assert_eq!(executed.status, STATUS_EXECUTED);
        assert_eq!(executed.tx_hash, Some(tx));
        assert_eq!(executed.executed_ledger, Some(env.ledger().sequence()));
        let again = client.try_execute_withdrawal(&b, &id, &BytesN::from_array(&env, &[8u8; 32]));
        assert_eq!(again, Err(Ok(TreasuryError::ProposalNotPending)));
    }

    #[test]
    fn expired_proposals_cannot_be_approved_or_executed() {
        let (env, contract_id, a, b, _c) = setup();
        let client = CooperativeTreasuryContractClient::new(&env, &contract_id);
        let dest = Address::generate(&env);
        let asset = Address::generate(&env);
        let id = client
            .create_withdrawal(&a, &dest, &asset, &500i128, &expires(&env))
            .id;
        client.approve_withdrawal(&a, &id);
        client.approve_withdrawal(&b, &id);

        env.ledger().set_sequence_number(expires(&env) + 1);

        assert_eq!(
            client.try_approve_withdrawal(&b, &id),
            Err(Ok(TreasuryError::Expired))
        );
        assert_eq!(
            client.try_execute_withdrawal(&b, &id, &BytesN::from_array(&env, &[1u8; 32])),
            Err(Ok(TreasuryError::Expired))
        );
        let preview = client.preview_withdrawal(&id);
        assert!(preview.expired);
        assert!(!preview.can_execute);
    }

    #[test]
    fn preview_reports_approvals_required_and_execute_readiness() {
        let (env, contract_id, a, b, _c) = setup();
        let client = CooperativeTreasuryContractClient::new(&env, &contract_id);
        let dest = Address::generate(&env);
        let asset = Address::generate(&env);
        let id = client
            .create_withdrawal(&a, &dest, &asset, &500i128, &expires(&env))
            .id;
        client.approve_withdrawal(&a, &id);
        let preview = client.preview_withdrawal(&id);
        assert_eq!(preview.required_approvals, 2);
        assert_eq!(preview.approval_count, 1);
        assert!(!preview.can_execute);
        client.approve_withdrawal(&b, &id);
        let preview = client.preview_withdrawal(&id);
        assert_eq!(preview.approval_count, 2);
        assert!(preview.can_execute);
    }
}
