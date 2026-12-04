mod common;

use {anchor_lang::prelude::Pubkey, common::*, safecrack::state::*, solana_signer::Signer};

/// SOL 100 -> 100.5, BTC 50_000 -> 49_900 settles as 0b11101.
const MASK: u8 = 0b11101;
const DUEL_STAKE: u64 = 10 * USDC;

fn finish(env: &mut Env) {
    env.finish_round(0, 100.5, 49_900.0);
    assert_eq!(env.round_state(0).result_mask, MASK);
}

struct Setup {
    env: Env,
    alice: solana_keypair::Keypair,
    alice_t: Pubkey,
    bob: solana_keypair::Keypair,
    bob_t: Pubkey,
    d: DuelKeys,
}

/// Alice challenges Bob on round 0, Bob accepts; each holds one ticket.
fn accepted(alice_picks: u8, bob_picks: u8) -> Setup {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    assert_ok(env.open_round(0));
    let (alice, alice_t) = env.user();
    let (bob, bob_t) = env.user();
    assert_ok(env.enter(0, &alice, alice_t, alice_picks, Pubkey::default()));
    assert_ok(env.enter(0, &bob, bob_t, bob_picks, Pubkey::default()));
    let (d, res) = env.create_duel(0, &alice, alice_t, 1, DUEL_STAKE, bob.pubkey());
    assert_ok(res);
    assert_ok(env.accept_duel(&d, &bob, bob_t));
    assert_eq!(env.balance(&escrow_pda(&d.duel)), 2 * DUEL_STAKE);
    Setup {
        env,
        alice,
        alice_t,
        bob,
        bob_t,
        d,
    }
}

#[test]
fn more_calls_right_takes_both_stakes() {
    let mut s = accepted(MASK, 0b00000);
    assert_ok(s.env.link_ticket(&s.d, &s.alice, &s.alice.pubkey(), MASK));
    assert_ok(s.env.link_ticket(&s.d, &s.bob, &s.bob.pubkey(), 0b00000));
    let duel = s.env.duel_state(&s.d.duel);
    assert_eq!((duel.challenger_picks, duel.opponent_picks), (MASK, 0));

    let payer = s.env.payer.pubkey();
    let rent_before = s.env.lamports(&payer);
    finish(&mut s.env);
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));
    // 100 - 5 ticket - 10 duel + 20 pot
    assert_eq!(s.env.balance(&s.alice_t), 105 * USDC);
    assert_eq!(s.env.balance(&s.bob_t), 85 * USDC);
    assert!(!s.env.exists(&s.d.duel));
    assert!(!s.env.exists(&escrow_pda(&s.d.duel)));
    assert!(s.env.lamports(&payer) > rent_before);
}

#[test]
fn opponent_wins_when_challenger_has_fewer() {
    // Against 0b11101, 0b00010 gets nothing right and 0b11100 gets four.
    let mut s = accepted(0b00010, 0b11100);
    assert_ok(
        s.env
            .link_ticket(&s.d, &s.alice, &s.alice.pubkey(), 0b00010),
    );
    assert_ok(s.env.link_ticket(&s.d, &s.bob, &s.bob.pubkey(), 0b11100));
    finish(&mut s.env);
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));
    assert_eq!(s.env.balance(&s.alice_t), 85 * USDC);
    assert_eq!(s.env.balance(&s.bob_t), 105 * USDC);
}

#[test]
fn tie_refunds_both() {
    // Same score with different picks: each misses one call.
    let mut s = accepted(0b11100, 0b11001);
    assert_ok(
        s.env
            .link_ticket(&s.d, &s.alice, &s.alice.pubkey(), 0b11100),
    );
    assert_ok(s.env.link_ticket(&s.d, &s.bob, &s.bob.pubkey(), 0b11001));
    finish(&mut s.env);
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));
    assert_eq!(s.env.balance(&s.alice_t), 95 * USDC);
    assert_eq!(s.env.balance(&s.bob_t), 95 * USDC);
}

/// A side that never linked a ticket can't be scored, so nobody wins:
/// both stakes go back (ADR 0004 B).
#[test]
fn an_unlinked_side_refunds_both() {
    let mut s = accepted(MASK, 0b00000);
    assert_ok(s.env.link_ticket(&s.d, &s.alice, &s.alice.pubkey(), MASK));
    finish(&mut s.env);
    let res = s.env.settle_duel(&s.d, s.bob_t);
    let settled: safecrack::DuelSettled = event(&res).expect("DuelSettled event");
    assert_ok(res);
    assert_eq!(settled.winner, Pubkey::default());
    assert_eq!(
        (settled.to_challenger, settled.to_opponent),
        (DUEL_STAKE, DUEL_STAKE)
    );
    // 100 - 5 ticket, duel stake back
    assert_eq!(s.env.balance(&s.alice_t), 95 * USDC);
    assert_eq!(s.env.balance(&s.bob_t), 95 * USDC);

    let mut s = accepted(0b00000, 0b00000);
    finish(&mut s.env);
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));
    assert_eq!(s.env.balance(&s.alice_t), 95 * USDC);
    assert_eq!(s.env.balance(&s.bob_t), 95 * USDC);
}

/// Once linked, a side can't switch tickets, so the second linker can't keep
/// copying the first side's latest picks.
#[test]
fn each_side_links_once() {
    let mut s = accepted(MASK, 0b00000);
    let (alice, bob) = (s.alice.pubkey(), s.bob.pubkey());
    assert_ok(
        s.env
            .enter(0, &s.alice, s.alice_t, 0b00001, Pubkey::default()),
    );
    assert_ok(s.env.enter(0, &s.bob, s.bob_t, MASK, Pubkey::default()));
    assert_ok(s.env.link_ticket(&s.d, &s.alice, &alice, MASK));
    assert_fails(
        s.env.link_ticket(&s.d, &s.alice, &alice, 0b00001),
        "AlreadyLinked",
    );
    assert_ok(s.env.link_ticket(&s.d, &s.bob, &bob, 0b00000));
    assert_fails(s.env.link_ticket(&s.d, &s.bob, &bob, MASK), "AlreadyLinked");
    let duel = s.env.duel_state(&s.d.duel);
    assert_eq!((duel.challenger_picks, duel.opponent_picks), (MASK, 0));
}

#[test]
fn stake_is_at_least_one_token() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    assert_ok(env.open_round(0));
    let (alice, alice_t) = env.user();
    let (_, res) = env.create_duel(0, &alice, alice_t, 1, USDC - 1, Pubkey::default());
    assert_fails(res, "StakeTooSmall");
    let (_, res) = env.create_duel(0, &alice, alice_t, 1, USDC, Pubkey::default());
    assert_ok(res);
}

/// Payouts go only to the players' associated token accounts, not to another
/// account they own.
#[test]
fn payouts_only_to_associated_token_accounts() {
    let mut s = accepted(MASK, 0b00000);
    assert_ok(s.env.link_ticket(&s.d, &s.alice, &s.alice.pubkey(), MASK));
    assert_ok(s.env.link_ticket(&s.d, &s.bob, &s.bob.pubkey(), 0b00000));
    finish(&mut s.env);
    let bob = s.bob.pubkey();
    let bob_stray = s.env.stray_token_for(&bob, 0);
    assert_fails(
        s.env.settle_duel(&s.d, bob_stray),
        "NotAssociatedTokenAccount",
    );
    let alice = s.alice.pubkey();
    let mut d = s.d.clone();
    d.challenger_token = s.env.stray_token_for(&alice, 0);
    assert_fails(s.env.settle_duel(&d, s.bob_t), "NotAssociatedTokenAccount");
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));

    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    assert_ok(env.open_round(0));
    let (alice, alice_t) = env.user();
    let (d, res) = env.create_duel(0, &alice, alice_t, 1, DUEL_STAKE, Pubkey::default());
    assert_ok(res);
    let mut stray = d.clone();
    stray.challenger_token = env.stray_token_for(&alice.pubkey(), 0);
    assert_fails(env.cancel_duel(&stray, &alice), "NotAssociatedTokenAccount");
    assert_ok(env.cancel_duel(&d, &alice));
}

/// The crank closes tickets after paying them; the duel kept the picks.
#[test]
fn picks_survive_the_ticket_being_closed() {
    let mut s = accepted(MASK, 0b00000);
    assert_ok(s.env.link_ticket(&s.d, &s.alice, &s.alice.pubkey(), MASK));
    assert_ok(s.env.link_ticket(&s.d, &s.bob, &s.bob.pubkey(), 0b00000));
    finish(&mut s.env);
    let alice = s.alice.pubkey();
    assert_ok(s.env.claim(0, &alice, s.alice_t, MASK, None));
    assert!(!s
        .env
        .exists(&ticket_pda(&round_pda(&s.env.pool, 0), &alice, MASK)));
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));
    // ticket: 100 - 5 + 10 pot; duel: -10 + 20
    assert_eq!(s.env.balance(&s.alice_t), 115 * USDC);
}

#[test]
fn voided_round_refunds_both() {
    let mut s = accepted(MASK, 0b00000);
    assert_ok(s.env.link_ticket(&s.d, &s.alice, &s.alice.pubkey(), MASK));
    // No start price ever comes; void after the window.
    s.env.set_time(Env::lock_of(0) + WINDOW as i64 + 1);
    let payer = s.env.payer.insecure_clone();
    assert_ok(s.env.void_round(0, &payer));
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));
    assert_eq!(s.env.balance(&s.alice_t), 95 * USDC);
    assert_eq!(s.env.balance(&s.bob_t), 95 * USDC);
}

#[test]
fn settle_waits_for_the_round_and_for_acceptance() {
    let mut s = accepted(MASK, 0b00000);
    assert_fails(s.env.settle_duel(&s.d, s.bob_t), "RoundNotFinished");

    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    assert_ok(env.open_round(0));
    let (alice, alice_t) = env.user();
    let (d, res) = env.create_duel(0, &alice, alice_t, 7, DUEL_STAKE, Pubkey::default());
    assert_ok(res);
    env.finish_round(0, 100.5, 49_900.0);
    // Nobody accepted, so the opponent is still the default key.
    let nobody_t = env.token_for(&Pubkey::default(), 0);
    assert_fails(env.settle_duel(&d, nobody_t), "DuelNotAccepted");
}

#[test]
fn cancel_paths() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    assert_ok(env.open_round(0));
    let (alice, alice_t) = env.user();
    let (bob, bob_t) = env.user();
    let stranger = env.funded_signer();

    // Challenger cancels before the lock.
    let (d, res) = env.create_duel(0, &alice, alice_t, 1, DUEL_STAKE, Pubkey::default());
    assert_ok(res);
    assert_eq!(env.balance(&alice_t), 90 * USDC);
    assert_fails(env.cancel_duel(&d, &stranger), "CannotCancelYet");
    assert_ok(env.cancel_duel(&d, &alice));
    assert_eq!(env.balance(&alice_t), 100 * USDC);
    assert!(!env.exists(&d.duel));

    // Nobody accepts; anyone can cancel once the round locks.
    let (d, res) = env.create_duel(0, &alice, alice_t, 2, DUEL_STAKE, Pubkey::default());
    assert_ok(res);
    env.set_time(Env::lock_of(0));
    assert_fails(env.accept_duel(&d, &bob, bob_t), "RoundLocked");
    assert_ok(env.cancel_duel(&d, &stranger));
    assert_eq!(env.balance(&alice_t), 100 * USDC);

    // An accepted duel cannot be cancelled.
    let mut s = accepted(MASK, 0);
    let alice = s.alice.insecure_clone();
    assert_fails(s.env.cancel_duel(&s.d, &alice), "DuelNotOpen");
}

#[test]
fn guards() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    assert_ok(env.open_round(0));
    let (alice, alice_t) = env.user();
    let (bob, bob_t) = env.user();
    let (carol, carol_t) = env.user();
    assert_ok(env.enter(0, &carol, carol_t, 0b00001, Pubkey::default()));

    let (_, res) = env.create_duel(0, &alice, alice_t, 1, 0, Pubkey::default());
    assert_fails(res, "ZeroAmount");
    let (_, res) = env.create_duel(0, &alice, alice_t, 1, DUEL_STAKE, alice.pubkey());
    assert_fails(res, "SelfDuel");
    let (_, res) = env.create_duel(0, &alice, bob_t, 1, DUEL_STAKE, Pubkey::default());
    assert_fails(res, "WrongTokenOwner");

    // Invited duel: only Bob can accept, and only once.
    let (d, res) = env.create_duel(0, &alice, alice_t, 1, DUEL_STAKE, bob.pubkey());
    assert_ok(res);
    assert_fails(env.accept_duel(&d, &carol, carol_t), "NotInvited");
    assert_fails(env.accept_duel(&d, &alice, alice_t), "SelfDuel");
    assert_ok(env.accept_duel(&d, &bob, bob_t));
    assert_fails(env.accept_duel(&d, &carol, carol_t), "DuelNotOpen");

    // Only the players link, and only their own tickets.
    assert_fails(
        env.link_ticket(&d, &carol, &carol.pubkey(), 0b00001),
        "NotDuelPlayer",
    );
    assert_fails(
        env.link_ticket(&d, &alice, &carol.pubkey(), 0b00001),
        "WrongTicket",
    );

    // No linking after the lock: the result could already be guessed.
    assert_ok(env.enter(0, &alice, alice_t, 0b00011, Pubkey::default()));
    env.set_time(Env::lock_of(0));
    assert_fails(
        env.link_ticket(&d, &alice, &alice.pubkey(), 0b00011),
        "RoundLocked",
    );

    // A duel needs an open round that has not locked.
    let (_, res) = env.create_duel(0, &alice, alice_t, 2, DUEL_STAKE, Pubkey::default());
    assert_fails(res, "RoundLocked");
}

/// Tokens sent straight to the escrow go to the winner and do not block closing.
#[test]
fn extra_tokens_in_escrow_go_to_the_winner() {
    let mut s = accepted(MASK, 0b00000);
    assert_ok(s.env.link_ticket(&s.d, &s.alice, &s.alice.pubkey(), MASK));
    assert_ok(s.env.link_ticket(&s.d, &s.bob, &s.bob.pubkey(), 0b00000));
    let escrow = escrow_pda(&s.d.duel);
    let mut acc = s.env.svm.get_account(&escrow).unwrap();
    acc.data[64..72].copy_from_slice(&(2 * DUEL_STAKE + 3).to_le_bytes());
    s.env.svm.set_account(escrow, acc).unwrap();
    finish(&mut s.env);
    assert_ok(s.env.settle_duel(&s.d, s.bob_t));
    assert_eq!(s.env.balance(&s.alice_t), 105 * USDC + 3);
    assert!(!s.env.exists(&escrow));
}

#[test]
fn duel_state_is_recorded() {
    let s = accepted(MASK, 0);
    let duel = s.env.duel_state(&s.d.duel);
    assert_eq!(duel.state, DUEL_ACCEPTED);
    assert_eq!(duel.challenger, s.alice.pubkey());
    assert_eq!(duel.opponent, s.bob.pubkey());
    assert_eq!(duel.lock_ts, Env::lock_of(0));
    assert_eq!(duel.challenger_picks, NOT_LINKED);
}
