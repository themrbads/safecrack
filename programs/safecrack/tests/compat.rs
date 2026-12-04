//! The upgraded program must read accounts the live program wrote. The
//! fixtures are raw account data copied from devnet on 2026-12-04 (see
//! fixtures/README.md); nothing here is synthesized.

mod common;

use {
    anchor_lang::{prelude::Pubkey, AccountDeserialize, AccountSerialize, Space},
    common::*,
    safecrack::state::*,
    solana_signer::Signer,
};

const POOL: &str = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
const VAULT: &str = "2SopYTn3qTv6ErLozifjGWdKVBaDYFEPiqSFaCMtMWh1";
const MINT: &str = "4m6RasYPotduEiQqBZAgcrVuSNtCFmPCXfkHSXZv2grg";

const POOL_DATA: &[u8] = include_bytes!("fixtures/pool.bin");
const VAULT_DATA: &[u8] = include_bytes!("fixtures/vault.bin");
const MINT_DATA: &[u8] = include_bytes!("fixtures/mint.bin");
const SETTLED_DATA: &[u8] = include_bytes!("fixtures/round_settled.bin");
const OPEN_DATA: &[u8] = include_bytes!("fixtures/round_open.bin");
const TICKET_DATA: &[u8] = include_bytes!("fixtures/ticket.bin");

/// Decode with the new structs, encode again: the bytes must not change.
fn roundtrip<T: AccountDeserialize + AccountSerialize + Space>(data: &[u8]) -> T {
    assert_eq!(data.len(), 8 + T::INIT_SPACE, "account size changed");
    let value = T::try_deserialize(&mut &data[..]).expect("new program cannot read it");
    let mut out = Vec::new();
    value.try_serialize(&mut out).unwrap();
    assert_eq!(out, data, "layout changed");
    value
}

#[test]
fn live_accounts_keep_their_layout() {
    let pool: Pool = roundtrip(POOL_DATA);
    assert_eq!(pool.kind, POOL_ORACLE);
    assert_eq!(pool.stake, STAKE);
    assert_eq!(pool.round_secs, 900);
    assert_eq!(pool.pool_id, 2);
    assert_eq!(pool.mint, MINT.parse::<Pubkey>().unwrap());
    assert_eq!(pool.vault, VAULT.parse::<Pubkey>().unwrap());
    assert_eq!(off_mask(&pool.legs), 0);

    let settled: Round = roundtrip(SETTLED_DATA);
    assert_eq!(settled.state, ROUND_SETTLED);
    assert_eq!(settled.id, 64);
    assert_eq!(settled.pool, POOL.parse::<Pubkey>().unwrap());

    let open: Round = roundtrip(OPEN_DATA);
    assert_eq!(open.state, ROUND_OPEN);
    assert_eq!(open.id, pool.last_opened);

    let ticket: Ticket = roundtrip(TICKET_DATA);
    assert!(ticket.picks <= ALL_LEGS_MASK);
}

/// Load the live crypto pool, its vault and the play-USDC mint at their real
/// addresses and run old and new instructions against them.
#[test]
fn new_program_runs_the_live_pool() {
    let mut env = Env::new();
    let pool_key: Pubkey = POOL.parse().unwrap();
    let vault_key: Pubkey = VAULT.parse().unwrap();
    let mint_key: Pubkey = MINT.parse().unwrap();
    env.put(pool_key, safecrack::id(), POOL_DATA.to_vec());
    env.put(vault_key, token_program(), VAULT_DATA.to_vec());
    env.put(mint_key, token_program(), MINT_DATA.to_vec());
    env.pool = pool_key;
    env.vault = vault_key;
    env.mint = mint_key;
    let before = env.pool_state();
    env.feeds = before.feed_accounts;
    let vault_before = env.balance(&vault_key);

    // fund_pot adds to the carry of the existing pool.
    let (sponsor, sponsor_t) = env.user();
    assert_ok(env.fund_pot(&sponsor, sponsor_t, 25 * USDC));
    assert_eq!(env.pool_state().carry, before.carry + 25 * USDC);
    assert_eq!(env.balance(&vault_key), vault_before + 25 * USDC);

    // The crank's next open_round, a ticket, and a duel on that round.
    let id = before.next_round;
    let lock = before.first_lock_ts + id as i64 * before.round_secs as i64;
    env.set_time(lock - 100);
    let res = env.open_round(id);
    let opened: safecrack::RoundOpened = event(&res).expect("RoundOpened event");
    assert_ok(res);
    assert_eq!((opened.round_id, opened.prev), (id, before.last_opened));
    let (alice, alice_t) = env.user();
    let (bob, bob_t) = env.user();
    assert_ok(env.enter(id, &alice, alice_t, 0b10101, Pubkey::default()));
    let (d, res) = env.create_duel(id, &alice, alice_t, 1, 5 * USDC, Pubkey::default());
    assert_ok(res);
    assert_ok(env.accept_duel(&d, &bob, bob_t));
    assert_ok(env.link_ticket(&d, &alice, &alice.pubkey(), 0b10101));
    let round = env.round_state(id);
    assert_eq!((round.tickets, round.prev), (1, before.last_opened));
    let after = env.pool_state();
    assert_eq!(after.next_round, id + 1);
    assert_eq!(after.legs, before.legs);
}
