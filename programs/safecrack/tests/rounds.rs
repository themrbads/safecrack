mod common;

use {anchor_lang::prelude::Pubkey, common::*, safecrack::state::*, solana_signer::Signer};

/// Round 0: nobody hits, the pot carries. Round 1: an original pick and its
/// tail both hit; they split stakes + carry and the poster gets 5% of the tail's share.
#[test]
fn carry_then_win_with_tail_cut() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(8));
    assert_ok(env.open_round(0));
    assert_ok(env.open_round(1));

    let (alice, alice_t) = env.user();
    let (bob, bob_t) = env.user();
    let (carol, carol_t) = env.user();
    assert_ok(env.enter(0, &alice, alice_t, 0b00000, Pubkey::default()));
    assert_ok(env.enter(0, &bob, bob_t, 0b11111, Pubkey::default()));
    assert_ok(env.enter(0, &carol, carol_t, 0b00000, alice.pubkey()));
    assert_eq!(env.balance(&env.vault), 15 * USDC);

    let lock0 = Env::lock_of(0);
    let lock1 = Env::lock_of(1);
    env.price_at(0, 0, lock0 + 5, 100.0, 50_000.0);

    // Round 1 takes tickets while round 0 runs.
    let (dave, dave_t) = env.user();
    let (eve, eve_t) = env.user();
    assert_ok(env.enter(1, &alice, alice_t, 0b00010, Pubkey::default()));
    assert_ok(env.enter(1, &dave, dave_t, 0b00010, alice.pubkey()));
    assert_ok(env.enter(1, &eve, eve_t, 0b00000, Pubkey::default()));

    // SOL +0.5%, BTC -0.2% -> SOL up, BTC down, SOL beats, both move: 0b11101
    env.price_at(0, 1, lock1 + 5, 100.5, 49_900.0);
    env.price_at(1, 0, lock1 + 5, 100.5, 49_900.0);
    assert_ok(env.settle(0));
    let r0 = env.round_state(0);
    assert_eq!(r0.result_mask, 0b11101);
    assert_eq!(r0.winners, 0);
    assert_eq!(env.pool_state().carry, 15 * USDC);
    assert_eq!(env.pool_state().rounds_without_win, 1);

    // Losers' tickets just close.
    assert_ok(env.claim(0, &bob.pubkey(), bob_t, 0b11111, None));
    assert_eq!(env.balance(&bob_t), 95 * USDC);

    // SOL -0.0995%, BTC +0.02% -> only "BTC up": 0b00010
    let end1 = lock1 + ROUND_SECS as i64;
    env.price_at(1, 1, end1 + 5, 100.4, 49_910.0);
    assert_ok(env.settle(1));
    let r1 = env.round_state(1);
    assert_eq!(r1.result_mask, 0b00010);
    assert_eq!(r1.winners, 2);
    assert_eq!(r1.pot, 30 * USDC);
    assert_eq!(r1.share, 15 * USDC);
    assert_eq!(env.pool_state().carry, 0);
    assert_eq!(env.pool_state().rounds_without_win, 0);

    // Tail wins: poster token account is required.
    assert_fails(
        env.claim(1, &dave.pubkey(), dave_t, 0b00010, None),
        "PosterAccountMissing",
    );
    assert_ok(env.claim(1, &dave.pubkey(), dave_t, 0b00010, Some(alice_t)));
    let cut = 15 * USDC * 500 / 10_000;
    assert_eq!(env.balance(&dave_t), 95 * USDC + 15 * USDC - cut);
    assert_eq!(env.balance(&alice_t), 90 * USDC + cut);

    assert_ok(env.claim(1, &alice.pubkey(), alice_t, 0b00010, None));
    assert_eq!(env.balance(&alice_t), 90 * USDC + cut + 15 * USDC);

    // Double claim fails: the ticket is gone.
    assert!(env
        .claim(1, &alice.pubkey(), alice_t, 0b00010, None)
        .is_err());

    // Remaining tickets (round 0 alice/carol, round 1 eve) are losers; the
    // vault holds exactly the carry plus unpaid open stakes: zero here.
    assert_ok(env.claim(0, &alice.pubkey(), alice_t, 0b00000, None));
    assert_ok(env.claim(0, &carol.pubkey(), carol_t, 0b00000, None));
    assert_ok(env.claim(1, &eve.pubkey(), eve_t, 0b00000, None));
    assert_eq!(env.balance(&env.vault), env.pool_state().carry);
    assert_eq!(env.balance(&env.vault), 0);
}

#[test]
fn entry_closes_at_lock() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(8));
    assert_ok(env.open_round(0));
    let (u, t) = env.user();
    env.set_time(Env::lock_of(0));
    assert_fails(env.enter(0, &u, t, 1, Pubkey::default()), "RoundLocked");
    env.set_time(Env::lock_of(0) - 1);
    assert_ok(env.enter(0, &u, t, 1, Pubkey::default()));
    // One ticket per pick combination per wallet.
    assert!(env.enter(0, &u, t, 1, Pubkey::default()).is_err());
    assert_fails(env.enter(0, &u, t, 32, Pubkey::default()), "BadPicks");
}

#[test]
fn rounds_open_on_schedule_only() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(8));
    // Round 2 locks 1900s out; only two rounds (1800s) ahead are allowed.
    assert_fails(env.open_round(2), "RoundTooFarAhead");
    assert_ok(env.open_round(1));
    // Ids only move forward.
    assert_fails(env.open_round(0), "RoundIdTooLow");
    env.set_time(Env::lock_of(1) + 1);
    assert_ok(env.open_round(2));
    env.set_time(Env::lock_of(3));
    assert_fails(env.open_round(3), "RoundAlreadyLocked");
}

#[test]
fn rounds_settle_in_order() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(8));
    assert_ok(env.open_round(0));
    assert_ok(env.open_round(1));
    let (lock0, lock1) = (Env::lock_of(0), Env::lock_of(1));
    let end1 = lock1 + ROUND_SECS as i64;
    env.price_at(0, 0, lock0 + 1, 100.0, 50_000.0);
    env.price_at(0, 1, lock1 + 1, 101.0, 50_000.0);
    env.price_at(1, 0, lock1 + 1, 101.0, 50_000.0);
    env.price_at(1, 1, end1 + 1, 102.0, 50_000.0);
    assert_fails(env.settle(1), "PreviousRoundOpen");
    assert_ok(env.settle(0));
    assert_ok(env.settle(1));
    assert_fails(env.settle(1), "RoundNotOpen");
}

#[test]
fn settle_waits_for_end_and_prices() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(8));
    assert_ok(env.open_round(0));
    let lock0 = Env::lock_of(0);
    env.price_at(0, 0, lock0 + 1, 100.0, 50_000.0);
    assert_fails(env.settle(0), "RoundNotEnded");
    env.set_time(lock0 + ROUND_SECS as i64 + 1);
    assert_fails(env.settle(0), "PricesMissing");
}

#[test]
fn oracle_checks() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(8));
    assert_ok(env.open_round(0));
    let lock0 = Env::lock_of(0);
    env.set_time(lock0 + 3);
    let good_btc = || PythUpdate::new(BTC_FEED_ID, usd(50_000.0), lock0 + 2);

    // Published before the lock: not usable for this round.
    env.set_prices(
        PythUpdate::new(SOL_FEED_ID, usd(100.0), lock0 - 1),
        PythUpdate::new(BTC_FEED_ID, usd(50_000.0), lock0 - 1),
    );
    assert_fails(env.record_price(0, 0), "NoValidPrice");

    // Partially verified update.
    let mut sol = PythUpdate::new(SOL_FEED_ID, usd(100.0), lock0 + 2);
    sol.level = 0;
    env.set_prices(sol, good_btc());
    assert_fails(env.record_price(0, 0), "OracleNotFullyVerified");

    // Wrong feed id behind the right address.
    env.set_prices(
        PythUpdate::new(BTC_FEED_ID, usd(100.0), lock0 + 2),
        good_btc(),
    );
    assert_fails(env.record_price(0, 0), "WrongFeedId");

    // Confidence wider than 0.5%.
    let mut sol = PythUpdate::new(SOL_FEED_ID, usd(100.0), lock0 + 2);
    sol.conf = usd(1.0) as u64;
    env.set_prices(sol, good_btc());
    assert_fails(env.record_price(0, 0), "ConfidenceTooWide");

    // A look-alike account not owned by the Pyth receiver.
    let fake = Pubkey::new_unique();
    let data = PythUpdate::new(SOL_FEED_ID, usd(100.0), lock0 + 2).pack();
    env.put(fake, Pubkey::new_unique(), data);
    let feeds = env.feeds;
    assert_fails(
        env.record_price_with(0, 0, fake, Some(feeds[1])),
        "WrongFeedAccount",
    );
    let data = PythUpdate::new(SOL_FEED_ID, usd(100.0), lock0 + 2).pack();
    env.put(feeds[0], Pubkey::new_unique(), data);
    assert_fails(env.record_price(0, 0), "BadOracleOwner");

    // Missing second feed.
    env.set_prices(
        PythUpdate::new(SOL_FEED_ID, usd(100.0), lock0 + 2),
        good_btc(),
    );
    assert_fails(env.record_price_with(0, 0, feeds[0], None), "MissingFeed");

    // Valid now; the first valid price sticks, later ones are ignored.
    assert_ok(env.record_price(0, 0));
    env.set_time(lock0 + 30);
    env.set_prices(
        PythUpdate::new(SOL_FEED_ID, usd(120.0), lock0 + 29),
        PythUpdate::new(BTC_FEED_ID, usd(60_000.0), lock0 + 29),
    );
    assert_ok(env.record_price(0, 0));
    let r = env.round_state(0);
    assert_eq!(r.start[0].price, usd(100.0));
    assert_eq!(r.start[1].price, usd(50_000.0));

    // Too late for the end window.
    let end0 = lock0 + ROUND_SECS as i64;
    env.set_time(end0 + WINDOW as i64 + 5);
    env.set_prices(
        PythUpdate::new(SOL_FEED_ID, usd(100.0), end0 + WINDOW as i64 + 1),
        PythUpdate::new(BTC_FEED_ID, usd(50_000.0), end0 + WINDOW as i64 + 1),
    );
    assert_fails(env.record_price(0, 1), "NoValidPrice");
}

#[test]
fn void_refunds_and_keeps_carry() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(8));
    assert_ok(env.open_round(0));
    assert_ok(env.open_round(1));
    let (u, t) = env.user();
    assert_ok(env.enter(0, &u, t, 3, Pubkey::default()));
    let (lock0, lock1) = (Env::lock_of(0), Env::lock_of(1));

    env.price_at(0, 0, lock0 + 1, 100.0, 50_000.0);
    let (v, vt) = env.user();
    assert_ok(env.enter(1, &v, vt, 7, Pubkey::default()));

    // Round 0 settles with no winner: 5 carried.
    env.price_at(0, 1, lock1 + 1, 100.0, 50_000.0);
    assert_ok(env.settle(0));
    assert_eq!(env.pool_state().carry, 5 * USDC);

    // Round 1 never gets a start price.
    let anyone = env.payer.insecure_clone();
    env.set_time(lock1 + WINDOW as i64);
    assert_fails(env.void_round(1, &anyone), "CannotVoidYet");
    env.set_time(lock1 + WINDOW as i64 + 1);
    assert_ok(env.void_round(1, &anyone));
    assert_eq!(env.round_state(1).state, ROUND_VOID);
    assert_ok(env.claim(1, &v.pubkey(), vt, 7, None));
    assert_eq!(env.balance(&vt), 100 * USDC);
    assert_eq!(env.pool_state().carry, 5 * USDC);
    assert_eq!(env.balance(&env.vault), 5 * USDC);
}

#[test]
fn valve_pays_best_score_after_dry_spell() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(2));
    assert_ok(env.open_round(0));
    assert_ok(env.open_round(1));
    let (a, at) = env.user();
    let (b, bt) = env.user();
    assert_ok(env.enter(0, &a, at, 0b00000, Pubkey::default()));
    let (lock0, lock1) = (Env::lock_of(0), Env::lock_of(1));
    env.price_at(0, 0, lock0 + 1, 100.0, 50_000.0);
    assert_ok(env.enter(1, &a, at, 0b00000, Pubkey::default()));
    assert_ok(env.enter(1, &b, bt, 0b11100, Pubkey::default()));

    // Both rounds: SOL +0.5%, BTC -0.2% -> mask 0b11101.
    env.price_at(0, 1, lock1 + 1, 100.5, 49_900.0);
    env.price_at(1, 0, lock1 + 1, 100.5, 49_900.0);
    assert_ok(env.settle(0));
    assert_eq!(env.round_state(0).winners, 0);

    let end1 = lock1 + ROUND_SECS as i64;
    env.price_at(1, 1, end1 + 1, 101.0025, 49_800.2);
    assert_ok(env.settle(1));
    let r1 = env.round_state(1);
    assert_eq!(r1.result_mask, 0b11101);
    // b picked 0b11100: 4 of 5 right, the best score; b takes all 15.
    assert_eq!(r1.paid_score, 4);
    assert_eq!(r1.winners, 1);
    assert_ok(env.claim(1, &b.pubkey(), bt, 0b11100, None));
    assert_eq!(env.balance(&bt), 95 * USDC + 15 * USDC);
    assert_ok(env.claim(1, &a.pubkey(), at, 0b00000, None));
    assert_eq!(env.balance(&at), 90 * USDC);
    assert_eq!(env.pool_state().rounds_without_win, 0);
}

#[test]
fn only_classic_spl_mints() {
    let mut env = Env::new();
    let token_2022 = anchor_spl::token_2022::ID;
    let odd_mint = Pubkey::new_unique();
    env.put(odd_mint, token_2022, pack_mint(6));
    let ix = env.create_pool_ix(env.oracle_args(8), odd_mint);
    let creator = env.creator.insecure_clone();
    assert!(env.send(&[ix], &[&creator]).is_err());
}

#[test]
fn pool_settings_are_checked() {
    let mut env = Env::new();
    let creator = env.creator.insecure_clone();
    let mut args = env.oracle_args(1);
    args.pool_id = 9;
    let ix = env.create_pool_ix(args, env.mint);
    assert_fails(env.send(&[ix], &[&creator]), "BadPoolConfig");

    let mut args = env.oracle_args(8);
    args.pool_id = 10;
    args.legs[2].b = 0; // SOL beats SOL
    let ix = env.create_pool_ix(args, env.mint);
    assert_fails(env.send(&[ix], &[&creator]), "BadLeg");
}

#[test]
fn manual_pool_resolver_rules() {
    let mut env = Env::new();
    env.create_pool(env.manual_args());
    let resolver = env.resolver.insecure_clone();
    let stranger = env.payer.insecure_clone();
    let (lock, end) = (T0 + 600, T0 + 7_200);

    assert_fails(env.open_round_as(0, lock, end, &stranger), "Unauthorized");
    assert_ok(env.open_round_as(0, lock, end, &resolver));

    let (u, t) = env.user();
    let (w, wt) = env.user();
    assert_ok(env.enter(0, &u, t, 0b10101, Pubkey::default()));
    assert_ok(env.enter(0, &w, wt, 0b00001, Pubkey::default()));

    env.set_time(end - 1);
    assert_fails(env.resolve(0, 0b10101, &resolver), "RoundNotEnded");
    env.set_time(end);
    assert_fails(env.resolve(0, 0b10101, &stranger), "Unauthorized");
    assert_fails(env.settle(0), "NoResult");
    assert_ok(env.resolve(0, 0b10101, &resolver));
    assert_fails(env.resolve(0, 0b10101, &resolver), "ResultAlreadySet");
    // A resolved round cannot be voided.
    assert_fails(env.void_round(0, &resolver), "CannotVoidYet");
    assert_ok(env.settle(0));
    assert_ok(env.claim(0, &u.pubkey(), t, 0b10101, None));
    assert_eq!(env.balance(&t), 105 * USDC);
}

#[test]
fn manual_round_voids_after_grace() {
    let mut env = Env::new();
    env.create_pool(env.manual_args());
    let resolver = env.resolver.insecure_clone();
    let stranger = env.payer.insecure_clone();
    let (lock, end) = (T0 + 600, T0 + 7_200);
    assert_ok(env.open_round_as(0, lock, end, &resolver));
    let (u, t) = env.user();
    assert_ok(env.enter(0, &u, t, 1, Pubkey::default()));
    env.set_time(end + MANUAL_GRACE_SECS);
    assert_fails(env.void_round(0, &stranger), "CannotVoidYet");
    env.set_time(end + MANUAL_GRACE_SECS + 1);
    assert_ok(env.void_round(0, &stranger));
    assert_ok(env.claim(0, &u.pubkey(), t, 1, None));
    assert_eq!(env.balance(&t), 100 * USDC);
}
