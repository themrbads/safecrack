mod common;

use {
    anchor_lang::prelude::Pubkey, common::*, safecrack::state::*, solana_keypair::Keypair,
    solana_signer::Signer, std::collections::BTreeMap,
};

#[test]
fn fund_pot_joins_the_next_settled_round() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    assert_ok(env.open_round(0));
    let (sponsor, sponsor_t) = env.user();
    let (alice, alice_t) = env.user();

    assert_fails(env.fund_pot(&sponsor, sponsor_t, 0), "ZeroAmount");
    assert_fails(env.fund_pot(&sponsor, alice_t, USDC), "WrongTokenOwner");
    let res = env.fund_pot(&sponsor, sponsor_t, 20 * USDC);
    let funded: safecrack::PotFunded = event(&res).expect("PotFunded event");
    assert_ok(res);
    assert_eq!(
        (funded.funder, funded.amount, funded.carry),
        (sponsor.pubkey(), 20 * USDC, 20 * USDC)
    );
    assert_eq!(env.pool_state().carry, 20 * USDC);
    assert_eq!(env.balance(&env.vault), 20 * USDC);

    // Alice's perfect ticket takes stakes + sponsor money.
    assert_ok(env.enter(0, &alice, alice_t, 0b11101, Pubkey::default()));
    env.finish_round(0, 100.5, 49_900.0);
    let r = env.round_state(0);
    assert_eq!((r.pot, r.winners, r.share), (25 * USDC, 1, 25 * USDC));
    assert_ok(env.claim(0, &alice.pubkey(), alice_t, 0b11101, None));
    assert_eq!(env.balance(&alice_t), 120 * USDC);
    assert_eq!(env.balance(&env.vault), 0);
}

#[test]
fn every_instruction_emits_its_event() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    let res = env.open_round(0);
    let opened: safecrack::RoundOpened = event(&res).expect("RoundOpened");
    assert_ok(res);
    assert_eq!(
        (opened.round_id, opened.prev, opened.lock_ts),
        (0, u64::MAX, Env::lock_of(0))
    );

    let (alice, alice_t) = env.user();
    let res = env.enter(0, &alice, alice_t, 0b11101, Pubkey::default());
    assert!(event::<safecrack::TicketEntered>(&res).is_some());
    assert_ok(res);

    let lock = Env::lock_of(0);
    env.set_time(lock + 5);
    env.set_prices(
        PythUpdate::new(SOL_FEED_ID, usd(100.0), lock + 5),
        PythUpdate::new(BTC_FEED_ID, usd(50_000.0), lock + 5),
    );
    let res = env.record_price(0, 0);
    assert!(event::<safecrack::PriceRecorded>(&res).is_some());
    assert_ok(res);
    env.price_at(0, 1, lock + ROUND_SECS as i64 + 5, 100.5, 49_900.0);

    let res = env.settle(0);
    let settled: safecrack::RoundSettled = event(&res).expect("RoundSettled");
    assert_ok(res);
    assert_eq!((settled.result_mask, settled.winners), (0b11101, 1));

    let res = env.claim(0, &alice.pubkey(), alice_t, 0b11101, None);
    let claimed: safecrack::Claimed = event(&res).expect("Claimed");
    assert_ok(res);
    assert_eq!(claimed.to_owner, STAKE);
}

fn beginner_legs() -> [Leg; LEGS] {
    let mut legs = crypto_legs();
    legs[3] = leg(LEG_OFF, 0, 0, 0, "");
    legs[4] = leg(LEG_OFF, 0, 0, 0, "");
    legs
}

/// Three live calls: SOL up, BTC up, SOL beats BTC. The two switched-off
/// legs always resolve "no" and tickets must pick "no" on them.
#[test]
fn beginner_vault_with_three_calls() {
    let mut env = Env::new();
    let mut args = env.oracle_args(0);
    args.legs = beginner_legs();
    env.create_pool(args);
    assert_ok(env.open_round(0));
    let (alice, alice_t) = env.user();
    let (bob, bob_t) = env.user();
    assert_fails(
        env.enter(0, &alice, alice_t, 0b01101, Pubkey::default()),
        "BadPicks",
    );
    assert_fails(
        env.enter(0, &alice, alice_t, 0b10000, Pubkey::default()),
        "BadPicks",
    );
    assert_ok(env.enter(0, &alice, alice_t, 0b00101, Pubkey::default()));
    assert_ok(env.enter(0, &bob, bob_t, 0b00001, Pubkey::default()));

    // SOL +0.5%, BTC -0.2%: SOL up yes, BTC up no, SOL beats yes. The
    // full pool would also say both "moves" legs are yes; here they are off.
    env.finish_round(0, 100.5, 49_900.0);
    let r = env.round_state(0);
    assert_eq!(r.result_mask, 0b00101);
    assert_eq!((r.winners, r.share), (1, 10 * USDC));
    assert_ok(env.claim(0, &alice.pubkey(), alice_t, 0b00101, None));
    assert_eq!(env.balance(&alice_t), 105 * USDC);
}

#[test]
fn beginner_legs_are_checked_at_create_and_resolve() {
    let mut env = Env::new();
    let creator = env.creator.insecure_clone();

    let mut all_off = env.oracle_args(0);
    all_off.legs = [leg(LEG_OFF, 0, 0, 0, ""); LEGS];
    let ix = env.create_pool_ix(all_off, env.mint);
    assert_fails(env.send(&[ix], &[&creator]), "BadLeg");

    // Manual pools can switch legs off too; the resolver cannot say "yes" to one.
    let mut manual = env.manual_args();
    manual.legs[4] = leg(LEG_OFF, 0, 0, 0, "");
    env.create_pool(manual);
    let resolver = env.resolver.insecure_clone();
    assert_ok(env.open_round_as(0, T0 + 100, T0 + 200, &resolver));
    let (alice, alice_t) = env.user();
    assert_fails(
        env.enter(0, &alice, alice_t, 0b10000, Pubkey::default()),
        "BadPicks",
    );
    assert_ok(env.enter(0, &alice, alice_t, 0b00011, Pubkey::default()));
    env.set_time(T0 + 200);
    assert_fails(env.resolve(0, 0b10011, &resolver), "BadPicks");
    assert_ok(env.resolve(0, 0b00011, &resolver));
    assert_ok(env.settle(0));
    assert_eq!(env.round_state(0).winners, 1);
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

/// Many random rounds with tails, a valve, sponsor money and duels. After
/// every round is settled and every ticket paid, the vault holds exactly the
/// carry, and no play-USDC was created or lost.
#[test]
fn money_is_conserved_over_random_rounds() {
    let mut rng = Rng(0x5afe_cafe_1234);
    let mut env = Env::new();
    env.create_pool(env.oracle_args(3));
    let users: Vec<(Keypair, Pubkey)> = (0..7).map(|_| env.user_with(1_000 * USDC)).collect();
    let (sponsor, sponsor_t) = env.user_with(1_000 * USDC);
    let total = |env: &Env| -> u64 {
        users.iter().map(|(_, t)| env.balance(t)).sum::<u64>()
            + env.balance(&sponsor_t)
            + env.balance(&env.vault)
    };
    let start_total = total(&env);
    let mut paid_rounds = 0;

    // Even ids only, so each round finishes before the next one opens.
    for k in 0..12u64 {
        let id = 2 * k;
        let lock = Env::lock_of(id);
        env.set_time(lock - 50);
        assert_ok(env.open_round(id));

        // (owner index, picks) -> poster index
        let mut tickets: BTreeMap<(usize, u8), Option<usize>> = BTreeMap::new();
        for _ in 0..rng.below(12) {
            let u = rng.below(users.len() as u64) as usize;
            let picks = rng.below(32) as u8;
            if tickets.contains_key(&(u, picks)) {
                continue;
            }
            let poster = if rng.below(3) == 0 {
                Some(rng.below(users.len() as u64) as usize).filter(|p| *p != u)
            } else {
                None
            };
            let poster_key = poster.map_or(Pubkey::default(), |p| users[p].0.pubkey());
            assert_ok(env.enter(id, &users[u].0, users[u].1, picks, poster_key));
            tickets.insert((u, picks), poster);
        }
        if rng.below(4) == 0 {
            assert_ok(env.fund_pot(&sponsor, sponsor_t, rng.below(50 * USDC) + 1));
        }
        // A duel between two random players, sometimes left unaccepted.
        let a = rng.below(users.len() as u64) as usize;
        let b = (a + 1 + rng.below(users.len() as u64 - 1) as usize) % users.len();
        let akp = users[a].0.insecure_clone();
        let bkp = users[b].0.insecure_clone();
        let (d, res) = env.create_duel(id, &akp, users[a].1, k, 3 * USDC, Pubkey::default());
        assert_ok(res);
        let accepted = rng.below(3) != 0;
        if accepted {
            assert_ok(env.accept_duel(&d, &bkp, users[b].1));
            for (who, kp) in [(a, &akp), (b, &bkp)] {
                let mine: Vec<u8> = tickets
                    .keys()
                    .filter(|(u, _)| *u == who)
                    .map(|(_, p)| *p)
                    .collect();
                if let Some(p) = mine.first() {
                    assert_ok(env.link_ticket(&d, kp, &kp.pubkey(), *p));
                }
            }
        }

        // One round in six never gets its start price and is voided.
        let void = rng.below(6) == 0;
        if void {
            env.set_time(lock + WINDOW as i64 + 1);
            let payer = env.payer.insecure_clone();
            assert_ok(env.void_round(id, &payer));
        } else {
            let sol = 100.0 * (1.0 + (rng.below(101) as f64 - 50.0) / 10_000.0);
            let btc = 50_000.0 * (1.0 + (rng.below(101) as f64 - 50.0) / 10_000.0);
            env.price_at(id, 0, lock + 5, 100.0, 50_000.0);
            env.price_at(id, 1, lock + ROUND_SECS as i64 + 5, sol, btc);
            assert_ok(env.settle(id));
        }

        let round = env.round_state(id);
        for ((u, picks), poster) in tickets.iter() {
            let owner = users[*u].0.pubkey();
            let poster_t = poster.map(|p| users[p].1);
            assert_ok(env.claim(id, &owner, users[*u].1, *picks, poster_t));
        }
        if accepted {
            assert_ok(env.settle_duel(&d, users[b].1));
        } else {
            let payer = env.payer.insecure_clone();
            assert_ok(env.cancel_duel(&d, &payer));
        }
        if round.winners > 0 {
            paid_rounds += 1;
        }

        assert_eq!(
            env.balance(&env.vault),
            env.pool_state().carry,
            "vault != carry after round {id}"
        );
        assert_eq!(total(&env), start_total, "money moved out of thin air");
    }
    assert!(paid_rounds > 0, "the valve should have paid some round");
}

/// Sponsors can't push the carry near u64 overflow.
#[test]
fn fund_pot_is_capped() {
    let mut env = Env::new();
    env.create_pool(env.oracle_args(0));
    let (sponsor, sponsor_t) = env.user_with(MAX_CARRY);
    assert_ok(env.fund_pot(&sponsor, sponsor_t, MAX_CARRY - 1));
    let (other, other_t) = env.user_with(10);
    assert_fails(env.fund_pot(&other, other_t, 2), "PotTooLarge");
    assert_ok(env.fund_pot(&sponsor, sponsor_t, 1));
    assert_eq!(env.pool_state().carry, MAX_CARRY);
    assert_fails(env.fund_pot(&other, other_t, 1), "PotTooLarge");
}
