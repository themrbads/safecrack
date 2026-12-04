mod common;

use {
    anchor_lang::prelude::Pubkey,
    common::*,
    safecrack::{merkle, state::*},
    solana_keypair::Keypair,
    solana_signer::Signer,
};

const START: i64 = T0;
const END: i64 = T0 + 3_600;
const DEADLINE: i64 = END + 2 * 3_600;

struct Setup {
    env: Env,
    organizer: Keypair,
    organizer_t: Pubkey,
    t: Pubkey,
    winners: Vec<(Keypair, Pubkey, u64)>,
    root: [u8; 32],
    proofs: Vec<Vec<[u8; 32]>>,
}

/// A 100 USDC tournament (60 from the organizer, 40 from a sponsor) with
/// three winners sharing 90; prizes are not posted yet.
fn funded() -> Setup {
    let mut env = Env::new();
    let organizer = env.funded_signer();
    let organizer_t = env.token_for(&organizer.pubkey(), 100 * USDC);
    assert_ok(env.create_tournament(&organizer, 1, START, END, DEADLINE));
    let t = tournament_pda(&organizer.pubkey(), 1);
    let (sponsor, sponsor_t) = env.user();
    assert_ok(env.fund_tournament(t, &organizer, organizer_t, 60 * USDC));
    assert_ok(env.fund_tournament(t, &sponsor, sponsor_t, 40 * USDC));
    assert_eq!(env.tournament_state(&t).funded, 100 * USDC);
    assert_eq!(env.balance(&tournament_vault_pda(&t)), 100 * USDC);

    let mut winners = Vec::new();
    for amount in [50 * USDC, 30 * USDC, 10 * USDC] {
        let (k, token) = env.user_with(0);
        winners.push((k, token, amount));
    }
    let leaves: Vec<[u8; 32]> = winners
        .iter()
        .map(|(k, _, a)| merkle::leaf(&t, &k.pubkey(), *a))
        .collect();
    let (root, proofs) = merkle::build(&leaves);
    Setup {
        env,
        organizer,
        organizer_t,
        t,
        winners,
        root,
        proofs,
    }
}

fn posted() -> Setup {
    let mut s = funded();
    s.env.set_time(END);
    let organizer = s.organizer.insecure_clone();
    assert_ok(s.env.post_root(s.t, &organizer, s.root, 90 * USDC));
    s
}

#[test]
fn create_rejects_bad_times() {
    let mut env = Env::new();
    let organizer = env.funded_signer();
    assert_fails(
        env.create_tournament(&organizer, 1, END, START, DEADLINE),
        "BadTournamentTimes",
    );
    // An hour to post prizes, then an hour to claim them.
    assert_fails(
        env.create_tournament(&organizer, 1, START, END, END + 7_199),
        "BadTournamentTimes",
    );
    assert_ok(env.create_tournament(&organizer, 1, START, END, END + 7_200));
}

#[test]
fn root_rules() {
    let mut s = funded();
    let organizer = s.organizer.insecure_clone();
    let stranger = s.env.funded_signer();
    assert_fails(
        s.env.post_root(s.t, &organizer, s.root, 90 * USDC),
        "TournamentNotEnded",
    );
    s.env.set_time(END);
    assert_fails(
        s.env.post_root(s.t, &stranger, s.root, 90 * USDC),
        "Unauthorized",
    );
    assert_fails(
        s.env.post_root(s.t, &organizer, s.root, 100 * USDC + 1),
        "PrizeTooLarge",
    );
    assert_ok(s.env.post_root(s.t, &organizer, s.root, 90 * USDC));
    assert_fails(
        s.env.post_root(s.t, &organizer, [0; 32], 1),
        "RootAlreadyPosted",
    );
    // The prize pool is fixed once prizes are posted.
    let (sponsor, sponsor_t) = s.env.user();
    assert_fails(
        s.env.fund_tournament(s.t, &sponsor, sponsor_t, USDC),
        "RootAlreadyPosted",
    );
    let state = s.env.tournament_state(&s.t);
    assert!(state.has_root);
    assert_eq!(state.merkle_root, s.root);
    assert_eq!(state.rules_hash, [9; 32]);
}

#[test]
fn winners_claim_once_with_a_proof() {
    let mut s = posted();
    for (i, (k, token, amount)) in s.winners.iter().enumerate() {
        let res = s
            .env
            .claim_prize(s.t, &k.pubkey(), *token, *amount, s.proofs[i].clone());
        assert_ok(res);
        assert_eq!(s.env.balance(token), *amount);
    }
    let state = s.env.tournament_state(&s.t);
    assert_eq!(state.claimed, 90 * USDC);
    assert_eq!(state.claims, 3);
    assert_eq!(s.env.balance(&tournament_vault_pda(&s.t)), 10 * USDC);

    // A second claim fails: the receipt already exists.
    let (k, token, amount) = &s.winners[0];
    let res = s
        .env
        .claim_prize(s.t, &k.pubkey(), *token, *amount, s.proofs[0].clone());
    assert_fails(res, "already in use");
}

#[test]
fn bad_claims_fail() {
    let mut s = posted();
    let (k, token, amount) = &s.winners[0];
    let wallet = k.pubkey();
    // Wrong amount, wrong proof, someone else's proof, no proof.
    assert_fails(
        s.env
            .claim_prize(s.t, &wallet, *token, amount + 1, s.proofs[0].clone()),
        "BadProof",
    );
    assert_fails(
        s.env
            .claim_prize(s.t, &wallet, *token, *amount, s.proofs[1].clone()),
        "BadProof",
    );
    assert_fails(
        s.env.claim_prize(s.t, &wallet, *token, *amount, vec![]),
        "BadProof",
    );
    // A stranger cannot use a winner's proof to pay themselves.
    let (stranger, stranger_t) = s.env.user_with(0);
    assert_fails(
        s.env.claim_prize(
            s.t,
            &stranger.pubkey(),
            stranger_t,
            *amount,
            s.proofs[0].clone(),
        ),
        "BadProof",
    );
}

#[test]
fn claims_need_a_root() {
    let mut s = funded();
    s.env.set_time(END);
    let (k, token, amount) = &s.winners[0];
    let res = s
        .env
        .claim_prize(s.t, &k.pubkey(), *token, *amount, s.proofs[0].clone());
    assert_fails(res, "NoRoot");
}

/// A root whose amounts add up to more than `prize_total` cannot drain the vault.
#[test]
fn claims_never_pass_the_posted_total() {
    let mut s = funded();
    s.env.set_time(END);
    let organizer = s.organizer.insecure_clone();
    assert_ok(s.env.post_root(s.t, &organizer, s.root, 60 * USDC));
    let w = &s.winners;
    assert_ok(
        s.env
            .claim_prize(s.t, &w[0].0.pubkey(), w[0].1, w[0].2, s.proofs[0].clone()),
    );
    assert_fails(
        s.env
            .claim_prize(s.t, &w[1].0.pubkey(), w[1].1, w[1].2, s.proofs[1].clone()),
        "PrizeTooLarge",
    );
    assert_ok(
        s.env
            .claim_prize(s.t, &w[2].0.pubkey(), w[2].1, w[2].2, s.proofs[2].clone()),
    );
}

#[test]
fn organizer_reclaims_after_the_deadline() {
    let mut s = posted();
    let (k, token, amount) = &s.winners[0];
    assert_ok(
        s.env
            .claim_prize(s.t, &k.pubkey(), *token, *amount, s.proofs[0].clone()),
    );
    let organizer = s.organizer.insecure_clone();
    let stranger = s.env.funded_signer();
    let (_, stranger_t) = s.env.user();
    assert_fails(
        s.env.reclaim(s.t, &organizer, s.organizer_t),
        "ClaimsStillOpen",
    );
    s.env.set_time(DEADLINE + 1);
    let (k1, token1, amount1) = &s.winners[1];
    assert_fails(
        s.env
            .claim_prize(s.t, &k1.pubkey(), *token1, *amount1, s.proofs[1].clone()),
        "ClaimsClosed",
    );
    assert_fails(s.env.reclaim(s.t, &stranger, stranger_t), "Unauthorized");
    // 100 - 60 funded, + 50 left over (100 - 50 claimed)
    assert_ok(s.env.reclaim(s.t, &organizer, s.organizer_t));
    assert_eq!(s.env.balance(&s.organizer_t), 90 * USDC);
    assert!(s.env.tournament_state(&s.t).reclaimed);
    assert!(!s.env.exists(&tournament_vault_pda(&s.t)));
    assert!(s.env.reclaim(s.t, &organizer, s.organizer_t).is_err());
}

/// Prizes never posted: everything goes back to the organizer.
#[test]
fn reclaim_without_a_root() {
    let mut s = funded();
    let organizer = s.organizer.insecure_clone();
    s.env.set_time(DEADLINE + 1);
    assert_fails(
        s.env.post_root(s.t, &organizer, s.root, 90 * USDC),
        "ClaimsClosed",
    );
    assert_ok(s.env.reclaim(s.t, &organizer, s.organizer_t));
    assert_eq!(s.env.balance(&s.organizer_t), 140 * USDC);
}

/// A bigger tree: 37 winners, every proof works once.
#[test]
fn many_winners() {
    let mut env = Env::new();
    let organizer = env.funded_signer();
    let token = env.token_for(&organizer.pubkey(), 1_000 * USDC);
    assert_ok(env.create_tournament(&organizer, 9, START, END, DEADLINE));
    let t = tournament_pda(&organizer.pubkey(), 9);
    assert_ok(env.fund_tournament(t, &organizer, token, 1_000 * USDC));
    let winners: Vec<(Keypair, Pubkey, u64)> = (0..37u64)
        .map(|i| {
            let (k, tok) = env.user_with(0);
            (k, tok, (i + 1) * USDC)
        })
        .collect();
    let leaves: Vec<[u8; 32]> = winners
        .iter()
        .map(|(k, _, a)| merkle::leaf(&t, &k.pubkey(), *a))
        .collect();
    let (root, proofs) = merkle::build(&leaves);
    let total: u64 = winners.iter().map(|w| w.2).sum();
    env.set_time(END);
    assert_ok(env.post_root(t, &organizer, root, total));
    for (i, (k, tok, a)) in winners.iter().enumerate() {
        assert_ok(env.claim_prize(t, &k.pubkey(), *tok, *a, proofs[i].clone()));
        assert_eq!(env.balance(tok), *a);
    }
    assert_eq!(env.tournament_state(&t).claimed, total);
    assert_eq!(env.balance(&tournament_vault_pda(&t)), 1_000 * USDC - total);
}

#[test]
fn receipt_records_the_claim() {
    let mut s = posted();
    let (k, token, amount) = &s.winners[2];
    assert_ok(
        s.env
            .claim_prize(s.t, &k.pubkey(), *token, *amount, s.proofs[2].clone()),
    );
    let acc = s
        .env
        .svm
        .get_account(&receipt_pda(&s.t, &k.pubkey()))
        .unwrap();
    use anchor_lang::AccountDeserialize;
    let r = PrizeReceipt::try_deserialize(&mut acc.data.as_slice()).unwrap();
    assert_eq!(
        (r.tournament, r.wallet, r.amount),
        (s.t, k.pubkey(), *amount)
    );
}

/// Winners always get the full claim window after the root is posted.
#[test]
fn root_leaves_the_full_claim_window() {
    let mut s = funded();
    let organizer = s.organizer.insecure_clone();
    s.env
        .set_time(DEADLINE - safecrack::state::MIN_CLAIM_WINDOW_SECS + 1);
    assert_fails(
        s.env.post_root(s.t, &organizer, s.root, 90 * USDC),
        "ClaimWindowTooShort",
    );
    s.env.set_time(DEADLINE + 1);
    assert_fails(
        s.env.post_root(s.t, &organizer, s.root, 90 * USDC),
        "ClaimsClosed",
    );

    let mut s = funded();
    let organizer = s.organizer.insecure_clone();
    s.env
        .set_time(DEADLINE - safecrack::state::MIN_CLAIM_WINDOW_SECS);
    assert_ok(s.env.post_root(s.t, &organizer, s.root, 90 * USDC));
}

/// A tournament with the shortest deadline create allows can still be posted
/// at any time in the grace after its end, and winners keep the full window.
#[test]
fn shortest_deadline_can_be_posted_through_the_grace() {
    use safecrack::state::{MIN_CLAIM_WINDOW_SECS, POST_GRACE_SECS};
    assert_eq!(DEADLINE, END + POST_GRACE_SECS + MIN_CLAIM_WINDOW_SECS);
    for (post_at, ok) in [
        (END, true),
        (END + POST_GRACE_SECS / 2, true),
        (END + POST_GRACE_SECS, true),
        (END + POST_GRACE_SECS + 1, false),
    ] {
        let mut s = funded();
        let organizer = s.organizer.insecure_clone();
        s.env.set_time(post_at);
        let res = s.env.post_root(s.t, &organizer, s.root, 90 * USDC);
        if !ok {
            assert_fails(res, "ClaimWindowTooShort");
            continue;
        }
        assert_ok(res);
        // The last winner can still claim a second before the deadline.
        s.env.set_time(DEADLINE - 1);
        let (wallet, token, amount) = (s.winners[2].0.pubkey(), s.winners[2].1, s.winners[2].2);
        let proof = s.proofs[2].clone();
        assert_ok(s.env.claim_prize(s.t, &wallet, token, amount, proof));
    }
}

/// Funders can't add money that could only ever go back to the organizer.
#[test]
fn funding_stops_at_the_deadline() {
    let mut s = funded();
    let (sponsor, sponsor_t) = s.env.user();
    s.env.set_time(DEADLINE);
    assert_ok(s.env.fund_tournament(s.t, &sponsor, sponsor_t, USDC));
    s.env.set_time(DEADLINE + 1);
    assert_fails(
        s.env.fund_tournament(s.t, &sponsor, sponsor_t, USDC),
        "ClaimsClosed",
    );
    let organizer = s.organizer.insecure_clone();
    assert_ok(s.env.reclaim(s.t, &organizer, s.organizer_t));
    assert!(s
        .env
        .fund_tournament(s.t, &sponsor, sponsor_t, USDC)
        .is_err());
}

/// A prize goes only to the winner's associated token account.
#[test]
fn prizes_go_only_to_associated_token_accounts() {
    let mut s = posted();
    let (k, _, amount) = &s.winners[0];
    let wallet = k.pubkey();
    let stray = s.env.stray_token_for(&wallet, 0);
    assert_fails(
        s.env
            .claim_prize(s.t, &wallet, stray, *amount, s.proofs[0].clone()),
        "NotAssociatedTokenAccount",
    );
}
