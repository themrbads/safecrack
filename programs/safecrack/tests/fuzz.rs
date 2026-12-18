//! Property tests for the pure math in `math.rs` and `merkle.rs`. No accounts and no built
//! program: a seeded generator (no extra crates, so Cargo.lock stays as it is) draws thousands
//! of inputs and checks the rules every payout depends on. A failing seed prints, so a failure
//! replays exactly. See docs/security/program-audit.md.

use {
    anchor_lang::prelude::Pubkey,
    safecrack::{math, merkle, state::*},
};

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
    fn key(&mut self) -> Pubkey {
        let mut b = [0u8; 32];
        for chunk in b.chunks_mut(8) {
            chunk.copy_from_slice(&self.next().to_le_bytes());
        }
        Pubkey::new_from_array(b)
    }
}

const SEEDS: u64 = 300;

#[test]
fn a_proof_only_validates_its_own_leaf() {
    for seed in 0..SEEDS {
        let mut rng = Rng::new(seed);
        let tournament = rng.key();
        let n = 1 + rng.below(40) as usize;
        let wallets: Vec<Pubkey> = (0..n).map(|_| rng.key()).collect();
        let amounts: Vec<u64> = (0..n).map(|_| 1 + rng.below(1_000_000_000)).collect();
        let leaves: Vec<[u8; 32]> = wallets
            .iter()
            .zip(&amounts)
            .map(|(w, a)| merkle::leaf(&tournament, w, *a))
            .collect();
        let (root, proofs) = merkle::build(&leaves);

        for i in 0..n {
            assert!(
                merkle::verify(&proofs[i], &root, leaves[i]),
                "seed {seed}: leaf {i} of {n} must verify"
            );
            // Same proof, any other leaf: never.
            for j in 0..n {
                if j != i {
                    assert!(
                        !merkle::verify(&proofs[i], &root, leaves[j]),
                        "seed {seed}: proof {i} validated leaf {j}"
                    );
                }
            }
            // Same wallet, a different amount, or another tournament: never.
            let more = merkle::leaf(&tournament, &wallets[i], amounts[i] + 1);
            assert!(
                !merkle::verify(&proofs[i], &root, more),
                "seed {seed}: amount"
            );
            let other = merkle::leaf(&rng.key(), &wallets[i], amounts[i]);
            assert!(
                !merkle::verify(&proofs[i], &root, other),
                "seed {seed}: tournament"
            );
            // A different wallet with the same amount: never.
            let thief = merkle::leaf(&tournament, &rng.key(), amounts[i]);
            assert!(
                !merkle::verify(&proofs[i], &root, thief),
                "seed {seed}: wallet"
            );

            // Damaged proofs: one flipped byte, a dropped step, an added step.
            for step in 0..proofs[i].len() {
                let mut bad = proofs[i].clone();
                bad[step][rng.below(32) as usize] ^= 1 << rng.below(8);
                assert!(
                    !merkle::verify(&bad, &root, leaves[i]),
                    "seed {seed}: flipped"
                );
            }
            if !proofs[i].is_empty() {
                let shorter = &proofs[i][..proofs[i].len() - 1];
                assert!(
                    !merkle::verify(shorter, &root, leaves[i]),
                    "seed {seed}: shorter"
                );
            }
            let mut longer = proofs[i].clone();
            longer.push([rng.next() as u8; 32]);
            assert!(
                !merkle::verify(&longer, &root, leaves[i]),
                "seed {seed}: longer"
            );
        }
    }
}

/// An inner node can be offered as if it were a leaf: it must never be accepted as the leaf of a
/// real (wallet, amount), and no leaf hash may equal a node hash (different prefixes).
#[test]
fn inner_nodes_and_leaves_never_collide() {
    for seed in 0..SEEDS {
        let mut rng = Rng::new(1_000 + seed);
        let tournament = rng.key();
        let leaves: Vec<[u8; 32]> = (0..2 + rng.below(8))
            .map(|_| merkle::leaf(&tournament, &rng.key(), 1 + rng.below(1_000)))
            .collect();
        for a in &leaves {
            for b in &leaves {
                let inner = merkle::node(a, b);
                assert!(!leaves.contains(&inner), "seed {seed}: node equals a leaf");
                assert_eq!(inner, merkle::node(b, a), "seed {seed}: pair order matters");
            }
        }
    }
}

#[test]
fn score_stays_in_range_and_is_symmetric() {
    for picks in 0..32u8 {
        for mask in 0..32u8 {
            let s = math::score(picks, mask);
            assert!(s <= LEGS as u8);
            assert_eq!(s, math::score(mask, picks));
            assert_eq!(s == LEGS as u8, picks == mask);
            assert_eq!(math::score(picks, !mask & ALL_LEGS_MASK) + s, LEGS as u8);
        }
    }
}

#[test]
fn split_never_pays_out_more_than_the_pot() {
    for seed in 0..SEEDS * 10 {
        let mut rng = Rng::new(2_000 + seed);
        let pot = match rng.below(4) {
            0 => rng.below(100),
            1 => rng.below(1_000_000_000),
            2 => MAX_CARRY - rng.below(1_000),
            _ => rng.next() >> 2,
        };
        let drawn = match rng.below(3) {
            0 => rng.below(5),
            1 => rng.below(10_000),
            _ => rng.below(u32::MAX as u64),
        };
        let winners = 1 + drawn as u32;
        let (share, dust) = math::split(pot, winners);
        assert_eq!(
            share as u128 * winners as u128 + dust as u128,
            pot as u128,
            "seed {seed}: pot {pot} over {winners}"
        );
        assert!(
            dust < winners as u64,
            "seed {seed}: dust {dust} >= {winners}"
        );
        // The poster cut never exceeds the share it comes out of.
        let bps = rng.below(10_001) as u16;
        let cut = math::poster_cut(share, bps);
        assert!(cut <= share, "seed {seed}: cut {cut} > share {share}");
    }
    assert_eq!(math::split(7, 0), (0, 7), "no winners: everything stays");
}

#[test]
fn a_duel_pays_out_exactly_what_the_escrow_holds() {
    for seed in 0..SEEDS * 10 {
        let mut rng = Rng::new(3_000 + seed);
        let stake = 1 + rng.below(1_000_000_000);
        let held = match rng.below(3) {
            0 => 2 * stake,
            1 => 2 * stake + rng.below(1_000_000),
            _ => rng.below(2 * stake),
        };
        let a = math::duel_score(rng.below(32) as u8, rng.below(32) as u8);
        let b = if rng.below(4) == 0 {
            -1
        } else {
            math::duel_score(rng.below(32) as u8, rng.below(32) as u8)
        };
        let (to_a, to_b) = math::duel_payout(a, b, stake, held);
        assert_eq!(to_a as u128 + to_b as u128, held as u128, "seed {seed}");
    }
    // A side that never linked a ticket scores -1, which is below every real score.
    assert_eq!(math::duel_score(NOT_LINKED, 0b10101), -1);
}

#[test]
fn best_score_finds_the_top_near_miss() {
    for seed in 0..SEEDS {
        let mut rng = Rng::new(4_000 + seed);
        let mut counts = [0u32; 32];
        for _ in 0..rng.below(12) {
            counts[rng.below(32) as usize] += 1 + rng.below(3) as u32;
        }
        let mask = rng.below(32) as u8;
        let (best, count) = math::best_score(&counts, mask);
        let paid = |s: u8| -> u32 {
            (0u8..32)
                .filter(|p| math::score(*p, mask) == s)
                .map(|p| counts[p as usize])
                .sum()
        };
        if best == NO_SCORE {
            assert_eq!(count, 0);
            assert!((0..LEGS as u8).all(|s| paid(s) == 0), "seed {seed}");
        } else {
            assert!(best < LEGS as u8, "a full house is not a near miss");
            assert_eq!(count, paid(best), "seed {seed}");
            assert!(count > 0);
            assert!(
                (best + 1..LEGS as u8).all(|s| paid(s) == 0),
                "seed {seed}: higher score"
            );
        }
    }
}

fn point(price: i64, expo: i32) -> PricePoint {
    PricePoint {
        price,
        expo,
        publish_ts: 1,
    }
}

/// Prices the oracle gate lets through (price > 0, any exponent) never panic the math, and "up"
/// means exactly "the scaled end price is higher". `oracle::parse` is what refuses price <= 0.
#[test]
fn leg_results_never_panic_on_extreme_prices() {
    let kinds = [LEG_UP, LEG_BEATS, LEG_MOVES, LEG_OFF, 9];
    let extremes = [
        1i64,
        2,
        i64::MAX,
        i64::MAX - 1,
        100_000_000,
        5_000_000_000_000,
    ];
    for seed in 0..SEEDS * 10 {
        let mut rng = Rng::new(5_000 + seed);
        let draw = |rng: &mut Rng| {
            let price = if rng.below(3) == 0 {
                extremes[rng.below(extremes.len() as u64) as usize]
            } else {
                1 + rng.below(1_000_000_000_000) as i64
            };
            let expo = (rng.below(40) as i32) - 20;
            point(price, expo)
        };
        let start = [draw(&mut rng), draw(&mut rng)];
        let end = [draw(&mut rng), draw(&mut rng)];
        let leg = Leg {
            kind: kinds[rng.below(kinds.len() as u64) as usize],
            a: rng.below(2) as u8,
            b: rng.below(2) as u8,
            bps: rng.below(10_001) as u16,
            label: [0; LABEL_LEN],
        };
        let res = math::leg_result(&leg, &start, &end);
        if leg.kind == LEG_UP {
            if let (Ok(up), Ok(s), Ok(e)) = (
                &res,
                math::scaled(&start[leg.a as usize]),
                math::scaled(&end[leg.a as usize]),
            ) {
                assert_eq!(*up, e > s, "seed {seed}");
            }
        }
        if leg.kind == LEG_OFF {
            assert!(!res.unwrap(), "an off leg is never true");
        } else if leg.kind == 9 {
            assert!(res.is_err(), "an unknown leg kind must be refused");
        }
    }
}

/// Random bytes in place of a Pyth account: the parser refuses them or returns a sane price.
#[test]
fn the_oracle_parser_survives_random_account_data() {
    let feed = [0xef; 32];
    for seed in 0..SEEDS * 20 {
        let mut rng = Rng::new(6_000 + seed);
        let len = rng.below(160) as usize;
        let mut data: Vec<u8> = (0..len).map(|_| rng.next() as u8).collect();
        // Half the time, start from a well-formed header so the later checks run too.
        if len >= 101 && rng.below(2) == 0 {
            data[..8].copy_from_slice(&safecrack::oracle::PRICE_UPDATE_V2_DISCRIMINATOR);
            data[40] = 1;
            data[41..73].copy_from_slice(&feed);
        }
        if let Ok(point) = safecrack::oracle::parse(&data, &feed, 50) {
            assert!(point.price > 0 && point.publish_ts > 0, "seed {seed}");
            let conf = u64::from_le_bytes(data[81..89].try_into().unwrap());
            assert!(
                conf as u128 * 10_000 <= 50 * point.price as u128,
                "seed {seed}"
            );
            assert_eq!(&data[41..73], &feed, "seed {seed}: wrong feed accepted");
        }
    }
}
