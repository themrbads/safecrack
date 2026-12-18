//! Random sequences of program calls on LiteSVM, with the money rules checked after every step.
//!
//! A seeded generator (no extra crates, so Cargo.lock stays as it is; a failing seed prints and
//! replays exactly) plays a pool through several rounds: tickets and tails, a sponsor, price
//! updates, settle, void, claims, duels. Between the honest calls it throws in an attacker who
//! tries to take what is not theirs. After each step `World::check` asserts:
//!   1. the vault holds exactly the carry, plus the stakes of open rounds, plus what winners and
//!      refunds are still owed (no token appears or vanishes);
//!   2. every token account together holds the same total as at the start (nothing is minted);
//!   3. winners times share never exceeds the pot, and `winners` is the real number of matching
//!      tickets;
//!   4. a settled or voided round never changes state again, and `last_closed` and `next_round`
//!      only move forward;
//!   5. a claimed ticket is gone and cannot be claimed again;
//!   6. the attacker's token account only ever changes by what the attacker legitimately put in.
//! Prove-it table: docs/security/program-audit.md.

mod common;

use {
    anchor_lang::prelude::Pubkey,
    common::*,
    safecrack::{math, merkle, state::*},
    solana_keypair::Keypair,
    solana_signer::Signer,
    std::collections::{HashMap, HashSet},
};

const SEEDS: u64 = 12;
const ROUNDS: u64 = 5;

/// xorshift64*: small, fast, good enough to spread inputs. Not for anything secret.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn chance(&mut self, percent: u64) -> bool {
        self.below(100) < percent
    }
}

struct Player {
    key: Keypair,
    token: Pubkey,
}

struct TicketRec {
    round: u64,
    owner: usize,
    picks: u8,
    poster: Option<usize>,
    claimed: bool,
}

struct DuelRec {
    keys: DuelKeys,
    challenger: usize,
    opponent: usize,
    stake: u64,
    round: u64,
    accepted: bool,
    done: bool,
}

struct World {
    env: Env,
    rng: Rng,
    seed: u64,
    players: Vec<Player>,
    attacker: Player,
    tickets: Vec<TicketRec>,
    duels: Vec<DuelRec>,
    opened: Vec<u64>,
    seen_state: HashMap<u64, u8>,
    last_closed: Option<u64>,
    next_round: u64,
    total: u64,
    steps: u64,
}

fn payer_of(env: &Env) -> Keypair {
    env.payer.insecure_clone()
}

impl World {
    fn new(seed: u64) -> Self {
        let mut env = Env::new();
        let valve = [0u8, 2, 8][(seed % 3) as usize];
        env.create_pool(env.oracle_args(valve));
        let mut players = Vec::new();
        for _ in 0..5 {
            // Plenty of play-USDC: this test is about the program, not about running out.
            let (key, token) = env.user_with(1_000 * USDC);
            players.push(Player { key, token });
        }
        let (key, token) = env.user_with(100 * USDC);
        let attacker = Player { key, token };
        let mut w = World {
            env,
            rng: Rng::new(seed),
            seed,
            players,
            attacker,
            tickets: Vec::new(),
            duels: Vec::new(),
            opened: Vec::new(),
            seen_state: HashMap::new(),
            last_closed: None,
            next_round: 0,
            total: 0,
            steps: 0,
        };
        w.total = w.tokens();
        w
    }

    /// Every token this test knows about: players, attacker, the pool vault, open duel escrows.
    fn tokens(&self) -> u64 {
        let mut sum = self.env.balance(&self.env.vault) + self.env.balance(&self.attacker.token);
        for p in &self.players {
            sum += self.env.balance(&p.token);
        }
        for d in &self.duels {
            let escrow = escrow_pda(&d.keys.duel);
            if self.env.exists(&escrow) {
                sum += self.env.balance(&escrow);
            }
        }
        sum
    }

    fn pub_of(&self, i: usize) -> Pubkey {
        self.players[i].key.pubkey()
    }

    fn is_payout(&self, t: &TicketRec) -> bool {
        let r = self.env.round_state(t.round);
        match r.state {
            ROUND_VOID => true,
            ROUND_SETTLED => r.winners > 0 && math::score(t.picks, r.result_mask) == r.paid_score,
            _ => false,
        }
    }

    /// The rules that must hold between any two steps.
    fn check(&mut self, what: &str) {
        self.steps += 1;
        let ctx = format!("seed {} step {} after {}", self.seed, self.steps, what);
        let pool = self.env.pool_state();
        assert!(pool.carry <= MAX_CARRY, "{ctx}: carry above the cap");
        assert_eq!(
            self.tokens(),
            self.total,
            "{ctx}: tokens appeared or vanished"
        );

        let mut expected = pool.carry as u128;
        for &id in &self.opened {
            let r = self.env.round_state(id);
            if let Some(&before) = self.seen_state.get(&id) {
                if before != ROUND_OPEN {
                    assert_eq!(before, r.state, "{ctx}: round {id} changed after closing");
                }
            }
            self.seen_state.insert(id, r.state);
            let owed: Vec<&TicketRec> = self
                .tickets
                .iter()
                .filter(|t| t.round == id && !t.claimed)
                .collect();
            match r.state {
                ROUND_OPEN => expected += r.stakes as u128,
                ROUND_VOID => expected += pool.stake as u128 * owed.len() as u128,
                ROUND_SETTLED => {
                    assert!(
                        r.share as u128 * r.winners as u128 <= r.pot as u128,
                        "{ctx}: round {id} pays more than its pot"
                    );
                    if r.winners > 0 {
                        let matching: u32 = (0u8..32)
                            .filter(|p| math::score(*p, r.result_mask) == r.paid_score)
                            .map(|p| r.pick_counts[p as usize])
                            .sum();
                        assert_eq!(matching, r.winners, "{ctx}: round {id} winner count");
                    }
                    let unpaid = owed.iter().filter(|t| self.is_payout(t)).count();
                    expected += r.share as u128 * unpaid as u128;
                }
                other => panic!("{ctx}: round {id} in unknown state {other}"),
            }
        }
        assert_eq!(
            self.env.balance(&self.env.vault) as u128,
            expected,
            "{ctx}: vault does not match carry + open stakes + what is owed"
        );

        if let Some(prev) = self.last_closed {
            assert!(
                pool.last_closed != NONE && pool.last_closed >= prev,
                "{ctx}: last_closed went back"
            );
        }
        if pool.last_closed != NONE {
            self.last_closed = Some(pool.last_closed);
        }
        assert!(
            pool.next_round >= self.next_round,
            "{ctx}: next_round went back"
        );
        self.next_round = pool.next_round;
    }

    fn open(&mut self, id: u64) {
        assert_ok(self.env.open_round(id));
        self.opened.push(id);
        self.check("open_round");
    }

    fn enter(&mut self, round: u64, owner: usize, picks: u8, poster: Option<usize>) {
        if self
            .tickets
            .iter()
            .any(|t| t.round == round && t.owner == owner && t.picks == picks)
        {
            return;
        }
        let poster_key = poster.map(|i| self.pub_of(i)).unwrap_or_default();
        let key = self.players[owner].key.insecure_clone();
        let token = self.players[owner].token;
        assert_ok(self.env.enter(round, &key, token, picks, poster_key));
        self.tickets.push(TicketRec {
            round,
            owner,
            picks,
            poster,
            claimed: false,
        });
        self.check("enter");
    }

    fn random_entries(&mut self, round: u64) {
        let n = 3 + self.rng.below(8);
        for _ in 0..n {
            let owner = self.rng.below(5) as usize;
            let picks = self.rng.below(32) as u8;
            let poster = if self.rng.chance(30) {
                let p = self.rng.below(5) as usize;
                (p != owner).then_some(p)
            } else {
                None
            };
            self.enter(round, owner, picks, poster);
        }
    }

    fn fund(&mut self) {
        let from = self.rng.below(5) as usize;
        let amount = 1 + self.rng.below(3 * USDC);
        let key = self.players[from].key.insecure_clone();
        let token = self.players[from].token;
        assert_ok(self.env.fund_pot(&key, token, amount));
        self.check("fund_pot");
    }

    fn prices(&mut self) -> (f64, f64) {
        let sol = 100.0 + (self.rng.below(400) as f64 - 200.0) / 50.0;
        let btc = 50_000.0 + (self.rng.below(2_000) as f64 - 1_000.0);
        (sol, btc)
    }

    /// Claim every unclaimed ticket of a closed round that the dice pick, as the honest crank.
    fn claim_some(&mut self, percent: u64) {
        for i in 0..self.tickets.len() {
            let (round, owner, picks, poster, claimed) = {
                let t = &self.tickets[i];
                (t.round, t.owner, t.picks, t.poster, t.claimed)
            };
            if claimed
                || self.env.round_state(round).state == ROUND_OPEN
                || !self.rng.chance(percent)
            {
                continue;
            }
            let owner_key = self.pub_of(owner);
            let owner_token = self.players[owner].token;
            let poster_token = poster.map(|p| self.players[p].token);
            let ticket = ticket_pda(&round_pda(&self.env.pool, round), &owner_key, picks);
            assert_ok(
                self.env
                    .claim(round, &owner_key, owner_token, picks, poster_token),
            );
            assert!(
                !self.env.exists(&ticket),
                "seed {}: a claimed ticket must be closed",
                self.seed
            );
            self.tickets[i].claimed = true;
            self.check("claim");
            // Claiming twice never pays twice.
            assert!(
                self.env
                    .claim(round, &owner_key, owner_token, picks, poster_token)
                    .is_err(),
                "seed {}: second claim went through",
                self.seed
            );
            self.check("second claim");
        }
    }

    // ----- attacker moves: every one must fail and leave the books as they were -----

    fn attack_claims(&mut self) {
        let a_token = self.attacker.token;
        let before = self.env.balance(&a_token);
        for i in 0..self.tickets.len() {
            let (round, picks, owner_idx, claimed) = {
                let t = &self.tickets[i];
                (t.round, t.picks, t.owner, t.claimed)
            };
            // A sample of the tickets keeps the run short; every seed samples different ones.
            if claimed || !self.rng.chance(25) {
                continue;
            }
            let owner = self.pub_of(owner_idx);
            let owner_token = self.players[owner_idx].token;
            let state = self.env.round_state(round).state;
            if state == ROUND_OPEN {
                // A ticket of a round that has not finished pays nothing yet.
                assert_fails(
                    self.env.claim(round, &owner, owner_token, picks, None),
                    "RoundNotFinished",
                );
            } else if self.is_payout(&self.tickets[i]) {
                // Someone else's winnings into the attacker's own account.
                assert!(
                    self.env.claim(round, &owner, a_token, picks, None).is_err(),
                    "seed {}: a payout went to a stranger's token account",
                    self.seed
                );
            }
        }
        assert_eq!(
            self.env.balance(&a_token),
            before,
            "seed {}: attacker gained",
            self.seed
        );
        self.check("attacker claims");
    }

    fn attack_enter(&mut self, round: u64) {
        // The attacker signs, the victim's token account pays.
        let victim = self.rng.below(5) as usize;
        let key = self.attacker.key.insecure_clone();
        let victim_token = self.players[victim].token;
        let picks = self.rng.below(32) as u8;
        assert!(
            self.env
                .enter(round, &key, victim_token, picks, Pubkey::default())
                .is_err(),
            "seed {}: spent someone else's play-USDC",
            self.seed
        );
        assert_fails(
            self.env.fund_pot(&key, victim_token, USDC),
            "WrongTokenOwner",
        );
        assert_fails(
            self.env.fund_pot(&key, self.attacker.token, 0),
            "ZeroAmount",
        );
        self.check("attacker enter");
    }

    fn attack_round_control(&mut self, round: u64) {
        let key = self.attacker.key.insecure_clone();
        // Void and re-open a healthy or closed round.
        assert!(
            self.env.void_round(round, &key).is_err(),
            "seed {}: voided a healthy round",
            self.seed
        );
        if let Some(&old) = self.opened.first() {
            assert!(
                self.env.open_round(old).is_err(),
                "seed {}: re-opened round {old}",
                self.seed
            );
        }
        // Manual resolution on an oracle pool.
        assert!(
            self.env.resolve(round, 0b11111, &key).is_err(),
            "seed {}: an outsider resolved an oracle round",
            self.seed
        );
        self.check("attacker round control");
    }

    // ----- duels -----

    fn random_duel(&mut self, round: u64) {
        let c = self.rng.below(5) as usize;
        let o = (c + 1 + self.rng.below(4) as usize) % 5;
        let stake = (1 + self.rng.below(3)) * USDC;
        let invited = self.rng.chance(50);
        let duel_id = self.duels.len() as u64 + 1;
        let c_key = self.players[c].key.insecure_clone();
        let c_token = self.players[c].token;
        let opp = if invited {
            self.pub_of(o)
        } else {
            Pubkey::default()
        };
        let (keys, res) = self
            .env
            .create_duel(round, &c_key, c_token, duel_id, stake, opp);
        assert_ok(res);
        self.duels.push(DuelRec {
            keys: keys.clone(),
            challenger: c,
            opponent: o,
            stake,
            round,
            accepted: false,
            done: false,
        });
        self.check("create_duel");

        // A stranger cannot take an invitation meant for someone else, or cancel early.
        let a_key = self.attacker.key.insecure_clone();
        let a_token = self.attacker.token;
        if invited {
            assert_fails(self.env.accept_duel(&keys, &a_key, a_token), "NotInvited");
        }
        assert_fails(self.env.cancel_duel(&keys, &a_key), "CannotCancelYet");
        self.check("attacker duel");

        let idx = self.duels.len() - 1;
        if self.rng.chance(75) {
            let o_key = self.players[o].key.insecure_clone();
            let o_token = self.players[o].token;
            assert_ok(self.env.accept_duel(&keys, &o_key, o_token));
            self.duels[idx].accepted = true;
            assert_eq!(
                self.env.balance(&escrow_pda(&keys.duel)),
                2 * stake,
                "seed {}: escrow after accept",
                self.seed
            );
            self.check("accept_duel");
        }
        // Each side may link one of its own tickets for this round.
        for (side, player) in [(0, c), (1, o)] {
            if side == 1 && !self.duels[idx].accepted {
                continue;
            }
            let own = self
                .tickets
                .iter()
                .find(|t| t.round == round && t.owner == player)
                .map(|t| t.picks);
            if let (Some(picks), true) = (own, self.rng.chance(70)) {
                let key = self.players[player].key.insecure_clone();
                let owner = self.pub_of(player);
                assert_ok(self.env.link_ticket(&keys, &key, &owner, picks));
                // Linking twice is refused.
                assert!(self.env.link_ticket(&keys, &key, &owner, picks).is_err());
                self.check("link_duel_ticket");
            }
        }
    }

    /// Pay out every duel on a round that has finished.
    fn finish_duels(&mut self, round: u64) {
        if self.env.round_state(round).state == ROUND_OPEN {
            return;
        }
        let payer = payer_of(&self.env);
        for i in 0..self.duels.len() {
            if self.duels[i].done || self.duels[i].round != round {
                continue;
            }
            let (keys, stake, accepted, c, o) = {
                let d = &self.duels[i];
                (
                    d.keys.clone(),
                    d.stake,
                    d.accepted,
                    d.challenger,
                    d.opponent,
                )
            };
            let escrow = escrow_pda(&keys.duel);
            let pair_before =
                self.env.balance(&self.players[c].token) + self.env.balance(&self.players[o].token);
            if accepted {
                // Pointing the payout at the attacker's account is refused; the escrow stays put.
                let a_token = self.attacker.token;
                assert!(
                    self.env.settle_duel(&keys, a_token).is_err(),
                    "seed {}: duel paid a stranger",
                    self.seed
                );
                assert_eq!(self.env.balance(&escrow), 2 * stake);
                let o_token = self.players[o].token;
                assert_ok(self.env.settle_duel(&keys, o_token));
                let pair_after = self.env.balance(&self.players[c].token)
                    + self.env.balance(&self.players[o].token);
                assert_eq!(
                    pair_after,
                    pair_before + 2 * stake,
                    "seed {}: duel did not pay out the escrow",
                    self.seed
                );
            } else {
                assert_ok(self.env.cancel_duel(&keys, &payer));
                let pair_after = self.env.balance(&self.players[c].token)
                    + self.env.balance(&self.players[o].token);
                assert_eq!(
                    pair_after,
                    pair_before + stake,
                    "seed {}: unaccepted duel refund",
                    self.seed
                );
            }
            assert!(
                !self.env.exists(&escrow),
                "seed {}: duel escrow left open",
                self.seed
            );
            assert!(
                !self.env.exists(&keys.duel),
                "seed {}: duel left open",
                self.seed
            );
            self.duels[i].done = true;
            self.check("close duel");
        }
    }
}

/// One full run: `ROUNDS` rounds, two always open, random honest and hostile calls in between.
fn play(seed: u64) {
    let mut w = World::new(seed);
    w.open(0);
    for r in 0..ROUNDS {
        let lock = Env::lock_of(r);
        let early = (lock - 300).max(w.env.now());
        w.env.set_time(early);
        w.open(r + 1);
        w.random_entries(r);
        w.random_entries(r + 1);
        if w.rng.chance(40) {
            w.fund();
        }
        if w.rng.chance(60) {
            w.random_duel(r);
        }
        if w.rng.chance(30) {
            w.random_duel(r + 1);
        }
        w.attack_enter(r);
        w.attack_round_control(r);
        w.attack_claims();

        // Prices at the lock: the end of round r - 1 and the start of round r, unless this round
        // is one whose prices never arrive (it will be voided).
        let (sol, btc) = w.prices();
        let skip = w.rng.chance(15);
        w.env.set_time(lock + 5);
        if r > 0 && w.env.round_state(r - 1).state == ROUND_OPEN {
            w.env.price_at(r - 1, 1, lock + 5, sol, btc);
            w.check("record end price");
            assert!(
                w.env.settle(r).is_err(),
                "seed {seed}: settled out of order"
            );
            assert_ok(w.env.settle(r - 1));
            w.check("settle");
            w.finish_duels(r - 1);
        }
        if skip {
            // The feed is silent through the window; anyone can void the round afterwards.
            w.env.set_time(lock + WINDOW as i64 + 1);
            let payer = payer_of(&w.env);
            assert_ok(w.env.void_round(r, &payer));
            w.check("void_round");
            w.finish_duels(r);
        } else {
            w.env.price_at(r, 0, lock + 5, sol, btc);
            w.check("record start price");
            // The round has not ended: settle must refuse.
            assert!(
                w.env.settle(r).is_err(),
                "seed {seed}: settled a running round"
            );
        }
        w.claim_some(50);
    }
    // Wind down: everything that can close, closes; every owed ticket is paid exactly once.
    let last = ROUNDS;
    w.env.set_time(Env::lock_of(last) + 5);
    let (sol, btc) = w.prices();
    if w.env.round_state(last - 1).state == ROUND_OPEN {
        w.env
            .price_at(last - 1, 1, Env::lock_of(last) + 5, sol, btc);
        assert_ok(w.env.settle(last - 1));
        w.check("final settle");
    }
    for r in 0..ROUNDS {
        w.finish_duels(r);
    }
    w.claim_some(100);
    w.attack_claims();
    // Whatever is left in the vault is the carry plus the stakes of the still-open last round.
    let pool = w.env.pool_state();
    let open_stakes = w.env.round_state(last).stakes;
    assert_eq!(
        w.env.balance(&w.env.vault),
        pool.carry + open_stakes,
        "seed {seed}: vault at the end"
    );
    assert!(w
        .tickets
        .iter()
        .filter(|t| t.round < last)
        .all(|t| t.claimed));
}

#[test]
fn money_rules_hold_over_random_play() {
    for seed in 0..SEEDS {
        play(seed);
    }
}

/// Tournament escrow: prizes are claimed once each, never beyond the posted total, never to the
/// wrong wallet, and the organizer gets back exactly what is left.
#[test]
fn tournament_escrow_never_overpays() {
    const START: i64 = T0;
    const END: i64 = T0 + 3_600;
    const DEADLINE: i64 = END + 2 * 3_600;
    for seed in 0..SEEDS {
        let mut rng = Rng::new(900 + seed);
        let mut env = Env::new();
        let organizer = env.funded_signer();
        let organizer_t = env.token_for(&organizer.pubkey(), 500 * USDC);
        assert_ok(env.create_tournament(&organizer, 1, START, END, DEADLINE));
        let t = tournament_pda(&organizer.pubkey(), 1);
        let vault = tournament_vault_pda(&t);

        let funded = (50 + rng.below(100)) * USDC;
        assert_ok(env.fund_tournament(t, &organizer, organizer_t, funded));
        assert_fails(
            env.fund_tournament(t, &organizer, organizer_t, 0),
            "ZeroAmount",
        );
        let before_total = env.balance(&organizer_t) + env.balance(&vault);

        // Winners; their amounts may add up to more than the posted total (a dishonest organizer).
        let n = 2 + rng.below(6) as usize;
        let winners: Vec<(Keypair, Pubkey, u64)> = (0..n)
            .map(|_| {
                let (k, token) = env.user_with(0);
                (k, token, (1 + rng.below(40)) * USDC)
            })
            .collect();
        let leaves: Vec<[u8; 32]> = winners
            .iter()
            .map(|(k, _, a)| merkle::leaf(&t, &k.pubkey(), *a))
            .collect();
        let (root, proofs) = merkle::build(&leaves);
        let prize_total = (1 + rng.below(funded / USDC)) * USDC;

        env.set_time(END);
        // Only the organizer can post; never more than the vault holds.
        let stranger = env.funded_signer();
        assert_fails(
            env.post_root(t, &stranger, root, prize_total),
            "Unauthorized",
        );
        assert_fails(
            env.post_root(t, &organizer, root, funded + 1),
            "PrizeTooLarge",
        );
        assert_ok(env.post_root(t, &organizer, root, prize_total));
        assert_fails(
            env.post_root(t, &organizer, root, prize_total),
            "RootAlreadyPosted",
        );
        // The pool is fixed once prizes are posted.
        assert_fails(
            env.fund_tournament(t, &organizer, organizer_t, USDC),
            "RootAlreadyPosted",
        );

        let mut paid: HashSet<usize> = HashSet::new();
        let mut order: Vec<usize> = (0..n).collect();
        for i in (1..order.len()).rev() {
            order.swap(i, rng.below(i as u64 + 1) as usize);
        }
        for &i in &order {
            let (k, token, amount) = &winners[i];
            let wallet = k.pubkey();
            // Wrong amount, wrong proof, and someone else's token account: never paid.
            assert!(env
                .claim_prize(t, &wallet, *token, amount + 1, proofs[i].clone())
                .is_err());
            let other = (i + 1) % n;
            assert!(env
                .claim_prize(t, &wallet, *token, *amount, proofs[other].clone())
                .is_err());
            assert!(env
                .claim_prize(t, &wallet, winners[other].1, *amount, proofs[i].clone())
                .is_err());
            let res = env.claim_prize(t, &wallet, *token, *amount, proofs[i].clone());
            let state = env.tournament_state(&t);
            match res {
                Ok(_) => {
                    paid.insert(i);
                    assert_eq!(env.balance(token), *amount, "seed {seed}: prize amount");
                }
                Err(_) => assert!(
                    state.claimed + amount > prize_total,
                    "seed {seed}: a valid prize was refused below the total"
                ),
            }
            // Paying twice is never possible.
            assert!(env
                .claim_prize(t, &wallet, *token, *amount, proofs[i].clone())
                .is_err());

            let state = env.tournament_state(&t);
            assert!(
                state.claimed <= state.prize_total,
                "seed {seed}: claimed above total"
            );
            assert!(
                state.prize_total <= funded,
                "seed {seed}: total above funding"
            );
            assert_eq!(
                env.balance(&vault),
                funded - state.claimed,
                "seed {seed}: vault balance"
            );
            assert_eq!(state.claims as usize, paid.len());
        }

        // After the deadline the organizer takes back exactly what is left; nothing else moves.
        env.set_time(DEADLINE + 1);
        let stranger_t = env.token_for(&stranger.pubkey(), 0);
        assert_fails(env.reclaim(t, &stranger, stranger_t), "Unauthorized");
        let claimed = env.tournament_state(&t).claimed;
        assert_ok(env.reclaim(t, &organizer, organizer_t));
        assert!(!env.exists(&vault), "seed {seed}: vault left open");
        let winners_total: u64 = winners.iter().map(|(_, tok, _)| env.balance(tok)).sum();
        assert_eq!(winners_total, claimed, "seed {seed}");
        assert_eq!(
            env.balance(&organizer_t) + winners_total,
            before_total,
            "seed {seed}: tokens conserved"
        );
        assert!(env.reclaim(t, &organizer, organizer_t).is_err());
    }
}
