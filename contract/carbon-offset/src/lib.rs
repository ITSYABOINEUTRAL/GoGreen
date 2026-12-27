#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, Address, Env, String, Symbol};

const ADMIN: Symbol = symbol_short!("ADMIN");

// Conservative TTL bump so offset records don't get archived between writes.
// Values are in ledgers (~5s each): ~6 days threshold, ~30 days bump.
const BUMP_THRESHOLD: u32 = 100_000;
const BUMP_AMOUNT: u32 = 500_000;

// Instance TTL bounds: ~6 days threshold, ~30 days bump. Instance storage holds
// the admin config, so every state-changing entrypoint must extend it to avoid
// the config being archived on a quiet deployment.
const TTL_MIN: u32 = 100_000;
const TTL_MAX: u32 = 500_000;

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Offset(u64),
    Verification(u64),
    Voided(u64),
    Project(u64),
}

/// Review state for a carbon offset project. Only `Approved` projects can
/// record new offsets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[contracttype]
pub enum ProjectStatus {
    Pending,
    Approved,
    ChangesRequested,
    Suspended,
    Rejected,
}

/// On-chain review record for a project. The buyer-visible rationale and
/// private evidence stay in the backend; this record proves who decided what
/// and when.
#[derive(Clone)]
#[contracttype]
pub struct CarbonProject {
    pub project_id: u64,
    pub owner: Address,
    pub status: ProjectStatus,
    pub reviewer: Option<Address>,
    pub updated_at: u64,
}

#[derive(Clone)]
#[contracttype]
pub struct VerifierApproval {
    pub kg_co2: u64,
    pub verifier: Address,
}

/// On-chain carbon offset certificate for a single order.
#[derive(Clone)]
#[contracttype]
pub struct CarbonOffset {
    pub order_id: u64,
    pub kg_co2: u64,
    pub offset_paid: bool,
    pub verifier: Address,
}

/// Proof that an offset was assigned and retired. A certificate is issued only
/// from this record, so the same offset cannot be counted twice.
#[derive(Clone)]
#[contracttype]
pub struct RetirementRecord {
    pub order_id: u64,
    pub kg_co2: u64,
    pub project: String,
    pub methodology: String,
    pub retired_at: u64,
}

#[contract]
pub struct CarbonOffsetContract;

/// Extend the instance storage TTL so admin/config data is never archived.
fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_MIN, TTL_MAX);
}

#[contractimpl]
impl CarbonOffsetContract {
    fn bump_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(BUMP_THRESHOLD, BUMP_AMOUNT);
    }

    fn require_positive_offset(kg_co2: u64) {
        if kg_co2 == 0 {
            panic!("kg_co2 must be positive");
        }
    }

    /// One-time setup: sets the platform admin address allowed to call `record_offset`.
    pub fn initialize(env: Env, admin: Address) {
        admin.require_auth();
        if env.storage().instance().has(&ADMIN) {
            panic!("already initialized");
        }
        env.storage().instance().set(&ADMIN, &admin);
        Self::bump_instance_ttl(&env);
    }

    /// A verifier must authorize the exact offset amount before the platform can record it.
    pub fn authorize_offset(env: Env, order_id: u64, kg_co2: u64, verifier: Address) {
        Self::require_positive_offset(kg_co2);
        verifier.require_auth();
        let key = DataKey::Verification(order_id);
        env.storage().persistent().set(
            &key,
            &VerifierApproval {
                kg_co2,
                verifier: verifier.clone(),
            },
        );
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_AMOUNT);
        env.events().publish(
            (symbol_short!("carbon"), symbol_short!("verify")),
            (order_id, kg_co2, verifier),
        );
        bump_instance(&env);
    }

    /// Register a project before review. The owner must authorize it.
    pub fn submit_project(env: Env, project_id: u64, owner: Address) {
        owner.require_auth();
        let key = DataKey::Project(project_id);
        if env.storage().persistent().has(&key) {
            panic!("project already registered");
        }
        let project = CarbonProject {
            project_id,
            owner: owner.clone(),
            status: ProjectStatus::Pending,
            reviewer: None,
            updated_at: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&key, &project);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_AMOUNT);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("carbon"), symbol_short!("project")),
            (project_id, owner),
        );
    }

    /// Record an administrator review decision. Only the platform admin can
    /// change a project review status.
    pub fn review_project(env: Env, project_id: u64, status: ProjectStatus, reviewer: Address) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialized");
        admin.require_auth();
        let key = DataKey::Project(project_id);
        let mut project: CarbonProject = env
            .storage()
            .persistent()
            .get(&key)
            .expect("project not found");
        project.status = status;
        project.reviewer = Some(reviewer.clone());
        project.updated_at = env.ledger().timestamp();
        env.storage().persistent().set(&key, &project);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_AMOUNT);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("carbon"), symbol_short!("review")),
            (project_id, status, reviewer),
        );
    }

    /// Public, read-only lookup of a project review record.
    pub fn get_project(env: Env, project_id: u64) -> Option<CarbonProject> {
        env.storage()
            .persistent()
            .get(&DataKey::Project(project_id))
    }

    /// Record an offset for a reviewed project. A project that is not approved
    /// cannot accept new offset records.
    pub fn record_project_offset(
        env: Env,
        project_id: u64,
        order_id: u64,
        kg_co2: u64,
        verifier: Address,
    ) {
        let project: CarbonProject = env
            .storage()
            .persistent()
            .get(&DataKey::Project(project_id))
            .expect("project not found");
        if project.status != ProjectStatus::Approved {
            panic!("project is not approved");
        }
        Self::record_offset_inner(&env, order_id, kg_co2, verifier);
    }

    /// Record a verified carbon offset for `order_id`. Callable only by the platform admin.
    /// Emits ("carbon", "offset", order_id, kg_co2).
    pub fn record_offset(env: Env, order_id: u64, kg_co2: u64, verifier: Address) {
        Self::record_offset_inner(&env, order_id, kg_co2, verifier);
    }

    fn record_offset_inner(env: &Env, order_id: u64, kg_co2: u64, verifier: Address) {
        Self::require_positive_offset(kg_co2);
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialized");
        admin.require_auth();

        // A voided record cannot stay retired: its replacement needs its own
        // retirement before a new certificate can be issued.
        env.storage()
            .persistent()
            .remove(&DataKey::Retirement(order_id));

        let key = DataKey::Offset(order_id);
        let void_key = DataKey::Voided(order_id);
        let was_voided: bool = env.storage().persistent().get(&void_key).unwrap_or(false);
        if env.storage().persistent().has(&key) && !was_voided {
            panic!("offset already recorded for this order");
        }

        let verification_key = DataKey::Verification(order_id);
        let approval: VerifierApproval = env
            .storage()
            .persistent()
            .get(&verification_key)
            .expect("verifier approval required");
        if approval.kg_co2 != kg_co2 || approval.verifier != verifier {
            panic!("verifier approval does not match offset");
        }

        let previous: Option<CarbonOffset> = if was_voided {
            env.storage().persistent().get(&key)
        } else {
            None
        };
        let record = CarbonOffset {
            order_id,
            kg_co2,
            // Payment is not handled or verified by this contract.
            offset_paid: false,
            verifier,
        };

        // Write state before publishing the event — no external calls occur in this
        // function, so there is no reentrancy window, but this keeps the pattern
        // consistent with the escrow contracts (state settled before any side effect).
        env.storage().persistent().set(&key, &record);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_AMOUNT);
        env.storage().persistent().remove(&verification_key);
        if was_voided {
            env.storage().persistent().remove(&void_key);
        }
        Self::bump_instance_ttl(env);

        if let Some(previous) = previous {
            env.events().publish(
                (symbol_short!("carbon"), symbol_short!("reissued")),
                (order_id, previous.kg_co2, kg_co2, record.verifier.clone()),
            );
        }

        bump_instance(env);

        env.events().publish(
            (symbol_short!("carbon"), symbol_short!("offset")),
            (order_id, kg_co2),
        );
    }

    /// Public, read-only lookup of an order's carbon offset record.
    pub fn get_offset(env: Env, order_id: u64) -> Option<CarbonOffset> {
        if env
            .storage()
            .persistent()
            .get::<DataKey, bool>(&DataKey::Voided(order_id))
            .unwrap_or(false)
        {
            return None;
        }
        env.storage().persistent().get(&DataKey::Offset(order_id))
    }

    /// Amend an incorrect record. The verifier must authorize the corrected amount.
    pub fn amend_offset(env: Env, order_id: u64, kg_co2: u64, verifier: Address) {
        Self::require_positive_offset(kg_co2);
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialized");
        admin.require_auth();
        verifier.require_auth();
        if env
            .storage()
            .persistent()
            .get::<DataKey, bool>(&DataKey::Voided(order_id))
            .unwrap_or(false)
        {
            panic!("cannot amend a voided offset");
        }
        let key = DataKey::Offset(order_id);
        let mut record: CarbonOffset = env
            .storage()
            .persistent()
            .get(&key)
            .expect("offset not found");
        let previous_kg_co2 = record.kg_co2;
        record.kg_co2 = kg_co2;
        record.verifier = verifier.clone();
        record.offset_paid = false;
        // The corrected record has to be retired again before a certificate can
        // be issued for it.
        env.storage()
            .persistent()
            .remove(&DataKey::Retirement(order_id));
        env.storage().persistent().set(&key, &record);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_AMOUNT);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("carbon"), symbol_short!("amended")),
            (order_id, previous_kg_co2, kg_co2, verifier),
        );
    }

    /// Void an incorrect record so it can be reissued after a new verifier approval.
    pub fn void_offset(env: Env, order_id: u64) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialized");
        admin.require_auth();
        let key = DataKey::Offset(order_id);
        if !env.storage().persistent().has(&key)
            || env
                .storage()
                .persistent()
                .get::<DataKey, bool>(&DataKey::Voided(order_id))
                .unwrap_or(false)
        {
            panic!("active offset not found");
        }
        let record: CarbonOffset = env.storage().persistent().get(&key).unwrap();
        env.storage()
            .persistent()
            .remove(&DataKey::Retirement(order_id));
        let void_key = DataKey::Voided(order_id);
        env.storage().persistent().set(&void_key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&void_key, BUMP_THRESHOLD, BUMP_AMOUNT);
        Self::bump_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("carbon"), symbol_short!("voided")),
            (order_id, record.kg_co2),
        );
    }

    /// Retire a recorded offset so a verifiable certificate can be issued for
    /// it. Callable only by the platform admin, and only once per record.
    /// Emits ("carbon", "retire", order_id, kg_co2).
    pub fn retire_offset(env: Env, order_id: u64, project: String, methodology: String) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ADMIN)
            .expect("not initialized");
        admin.require_auth();

        if env
            .storage()
            .persistent()
            .get::<DataKey, bool>(&DataKey::Voided(order_id))
            .unwrap_or(false)
        {
            panic!("cannot retire a voided offset");
        }

        let record: CarbonOffset = env
            .storage()
            .persistent()
            .get(&DataKey::Offset(order_id))
            .expect("offset not found");

        let key = DataKey::Retirement(order_id);
        if env.storage().persistent().has(&key) {
            panic!("offset already retired");
        }

        let retirement = RetirementRecord {
            order_id,
            kg_co2: record.kg_co2,
            project,
            methodology,
            retired_at: env.ledger().timestamp(),
        };

        env.storage().persistent().set(&key, &retirement);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_AMOUNT);
        bump_instance(&env);

        env.events().publish(
            (symbol_short!("carbon"), symbol_short!("retire")),
            (order_id, retirement.kg_co2),
        );
    }

    /// Public, read-only lookup of an order's retirement record.
    pub fn get_retirement(env: Env, order_id: u64) -> Option<RetirementRecord> {
        env.storage().persistent().get(&DataKey::Retirement(order_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::{storage::Instance as _, Address as _};

    fn setup(env: &Env) -> (Address, CarbonOffsetContractClient<'_>) {
        env.mock_all_auths();
        let contract_id = env.register_contract(None, CarbonOffsetContract);
        let client = CarbonOffsetContractClient::new(env, &contract_id);
        let admin = Address::generate(env);
        client.initialize(&admin);
        (admin, client)
    }

    #[test]
    #[should_panic(expected = "verifier approval does not match offset")]
    fn record_offset_panics_on_kg_co2_mismatch() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let verifier = Address::generate(&env);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_offset(&1u64, &200u64, &verifier);
    }

    #[test]
    #[should_panic(expected = "verifier approval does not match offset")]
    fn record_offset_panics_on_verifier_mismatch() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let verifier = Address::generate(&env);
        let other = Address::generate(&env);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_offset(&1u64, &100u64, &other);
    }

    #[test]
    #[should_panic(expected = "offset already recorded for this order")]
    fn record_offset_panics_on_duplicate_when_not_voided() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let verifier = Address::generate(&env);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_offset(&1u64, &100u64, &verifier);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_offset(&1u64, &100u64, &verifier);
    }

    #[test]
    fn record_offset_succeeds_after_void_and_overwrites_record() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let verifier = Address::generate(&env);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_offset(&1u64, &100u64, &verifier);

        client.void_offset(&1u64);

        client.authorize_offset(&1u64, &250u64, &verifier);
        client.record_offset(&1u64, &250u64, &verifier);

        let record = client.get_offset(&1u64).expect("offset should exist");
        assert_eq!(record.kg_co2, 250u64);
        assert_eq!(record.order_id, 1u64);
        assert_eq!(record.verifier, verifier);
    }

    #[test]
    fn instance_ttl_extended_after_initialize_and_authorize() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register_contract(None, CarbonOffsetContract);
        let client = CarbonOffsetContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        client.initialize(&admin);
        let ttl_after_init = env.as_contract(&contract_id, || env.storage().instance().get_ttl());
        assert!(ttl_after_init >= TTL_MIN);

        let verifier = Address::generate(&env);
        client.authorize_offset(&2u64, &50u64, &verifier);
        let ttl_after_auth = env.as_contract(&contract_id, || env.storage().instance().get_ttl());
        assert!(ttl_after_auth >= TTL_MIN);
    }

    #[test]
    #[should_panic(expected = "project is not approved")]
    fn record_project_offset_panics_when_project_is_pending() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let owner = Address::generate(&env);
        let verifier = Address::generate(&env);
        client.submit_project(&7u64, &owner);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_project_offset(&7u64, &1u64, &100u64, &verifier);
    }

    #[test]
    #[should_panic(expected = "project is not approved")]
    fn suspended_project_cannot_record_offsets() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let owner = Address::generate(&env);
        let reviewer = Address::generate(&env);
        let verifier = Address::generate(&env);
        client.submit_project(&7u64, &owner);
        client.review_project(&7u64, &ProjectStatus::Approved, &reviewer);
        client.review_project(&7u64, &ProjectStatus::Suspended, &reviewer);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_project_offset(&7u64, &1u64, &100u64, &verifier);
    }

    #[test]
    fn approved_project_records_an_offset_and_review() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        let owner = Address::generate(&env);
        let reviewer = Address::generate(&env);
        let verifier = Address::generate(&env);

        client.submit_project(&7u64, &owner);
        client.review_project(&7u64, &ProjectStatus::Approved, &reviewer);
        client.authorize_offset(&1u64, &100u64, &verifier);
        client.record_project_offset(&7u64, &1u64, &100u64, &verifier);

        let project = client.get_project(&7u64).expect("project should exist");
        assert_eq!(project.status, ProjectStatus::Approved);
        assert_eq!(project.reviewer, Some(reviewer));
        assert_eq!(project.owner, owner);

        let offset = client.get_offset(&1u64).expect("offset should exist");
        assert_eq!(offset.kg_co2, 100u64);
    }

    #[test]
    #[should_panic]
    fn authorize_offset_requires_verifier_auth() {
        let env = Env::default();
        // Initialize with auths, then clear so authorize_offset cannot satisfy require_auth.
        let contract_id = env.register_contract(None, CarbonOffsetContract);
        let client = CarbonOffsetContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        env.mock_all_auths();
        client.initialize(&admin);
        env.mock_auths(&[]);
        let verifier = Address::generate(&env);
        client.authorize_offset(&3u64, &10u64, &verifier);
    }

    fn record_verified_offset(env: &Env, client: &CarbonOffsetContractClient<'_>, order_id: u64, kg_co2: u64) {
        let verifier = Address::generate(env);
        client.authorize_offset(&order_id, &kg_co2, &verifier);
        client.record_offset(&order_id, &kg_co2, &verifier);
    }

    #[test]
    fn retire_offset_stores_a_retirement_record() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        record_verified_offset(&env, &client, 7u64, 100u64);

        let project = String::from_str(&env, "Mango farm");
        let methodology = String::from_str(&env, "carbon-estimate-v1");
        client.retire_offset(&7u64, &project, &methodology);

        let record = client.get_retirement(&7u64).expect("retirement should exist");
        assert_eq!(record.order_id, 7u64);
        assert_eq!(record.kg_co2, 100u64);
        assert_eq!(record.project, project);
        assert_eq!(record.methodology, methodology);
    }

    #[test]
    #[should_panic(expected = "offset already retired")]
    fn retire_offset_cannot_be_repeated() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        record_verified_offset(&env, &client, 8u64, 50u64);

        let project = String::from_str(&env, "Mango farm");
        let methodology = String::from_str(&env, "carbon-estimate-v1");
        client.retire_offset(&8u64, &project, &methodology);
        client.retire_offset(&8u64, &project, &methodology);
    }

    #[test]
    #[should_panic(expected = "cannot retire a voided offset")]
    fn retire_offset_rejects_a_voided_record() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        record_verified_offset(&env, &client, 9u64, 50u64);
        client.void_offset(&9u64);

        client.retire_offset(
            &9u64,
            &String::from_str(&env, "Mango farm"),
            &String::from_str(&env, "carbon-estimate-v1"),
        );
    }

    #[test]
    fn void_and_amend_clear_the_retirement_record() {
        let env = Env::default();
        let (_admin, client) = setup(&env);
        record_verified_offset(&env, &client, 10u64, 60u64);
        client.retire_offset(
            &10u64,
            &String::from_str(&env, "Mango farm"),
            &String::from_str(&env, "carbon-estimate-v1"),
        );

        let verifier = Address::generate(&env);
        client.amend_offset(&10u64, &70u64, &verifier);
        assert!(client.get_retirement(&10u64).is_none());

        client.void_offset(&10u64);
        assert!(client.get_retirement(&10u64).is_none());
    }
}
