use anchor_lang::prelude::*;

use crate::error::SafecrackError;

pub const POOL_SEED: &[u8] = b"pool";
pub const VAULT_SEED: &[u8] = b"vault";
pub const ROUND_SEED: &[u8] = b"round";
pub const TICKET_SEED: &[u8] = b"ticket";
pub const DUEL_SEED: &[u8] = b"duel";
pub const DUEL_ESCROW_SEED: &[u8] = b"duel_escrow";
pub const TOURNAMENT_SEED: &[u8] = b"tournament";
pub const TOURNAMENT_VAULT_SEED: &[u8] = b"tournament_vault";
pub const PRIZE_RECEIPT_SEED: &[u8] = b"prize";

pub const LEGS: usize = 5;
pub const MAX_FEEDS: usize = 2;
pub const LABEL_LEN: usize = 48;
pub const ALL_LEGS_MASK: u8 = 0b1_1111;

/// Marks "no round" in `Pool::last_opened` / `Pool::last_closed`.
pub const NONE: u64 = u64::MAX;
/// Marks "nobody is paid" in `Round::paid_score`.
pub const NO_SCORE: u8 = u8::MAX;

pub const POOL_ORACLE: u8 = 0;
pub const POOL_MANUAL: u8 = 1;

pub const ROUND_OPEN: u8 = 0;
pub const ROUND_SETTLED: u8 = 1;
pub const ROUND_VOID: u8 = 2;

pub const LEG_UP: u8 = 0;
pub const LEG_BEATS: u8 = 1;
pub const LEG_MOVES: u8 = 2;
pub const LEG_MANUAL: u8 = 3;
/// Beginner vaults: a switched-off leg. Its result is always "no" and a
/// ticket's pick for it must be "no", so it never changes who wins.
pub const LEG_OFF: u8 = 4;

pub const DUEL_OPEN: u8 = 0;
pub const DUEL_ACCEPTED: u8 = 1;
/// `Duel::*_picks` before that side links a ticket.
pub const NOT_LINKED: u8 = u8::MAX;

/// Claims stay open at least this long after a tournament's window ends,
/// and after its prizes are posted.
pub const MIN_CLAIM_WINDOW_SECS: i64 = 60 * 60;
/// Time the organizer has to post prizes after a tournament's window ends.
/// The deadline is at least this plus `MIN_CLAIM_WINDOW_SECS` after the end,
/// so a root posted inside the grace always leaves the full claim window.
pub const POST_GRACE_SECS: i64 = 60 * 60;
pub const MAX_PROOF_LEN: usize = 32;
/// `fund_pot` keeps the carry under this, so pot, share and stake sums can
/// never get near u64 overflow however much is sponsored.
pub const MAX_CARRY: u64 = u64::MAX / 4;

/// A manual round nobody resolved can be voided by anyone after this long.
pub const MANUAL_GRACE_SECS: i64 = 3 * 24 * 60 * 60;

/// One yes/no question. `a`/`b` index into the pool's feeds.
/// Up: end(a) > start(a). Beats: %change(a) > %change(b).
/// Moves: |%change(a)| > bps / 10_000. Manual: answered by the resolver.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct Leg {
    pub kind: u8,
    pub a: u8,
    pub b: u8,
    pub bps: u16,
    pub label: [u8; LABEL_LEN],
}

#[derive(
    AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug, Default,
)]
pub struct PricePoint {
    pub price: i64,
    pub expo: i32,
    /// 0 means not recorded yet.
    pub publish_ts: i64,
}

/// Bits of the legs that are switched off (`LEG_OFF`).
pub fn off_mask(legs: &[Leg; LEGS]) -> u8 {
    legs.iter()
        .enumerate()
        .filter(|(_, l)| l.kind == LEG_OFF)
        .fold(0, |m, (i, _)| m | (1 << i))
}

// Pool, Round and Ticket are live on devnet: never change their fields or
// order. tests/compat.rs re-serializes accounts taken from devnet to prove it.
#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub creator: Pubkey,
    pub pool_id: u16,
    pub kind: u8,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub stake: u64,
    pub poster_cut_bps: u16,
    pub round_secs: u32,
    pub price_window_secs: u32,
    pub max_conf_bps: u16,
    pub valve_rounds: u8,
    pub n_feeds: u8,
    pub feed_ids: [[u8; 32]; MAX_FEEDS],
    pub feed_accounts: [Pubkey; MAX_FEEDS],
    pub legs: [Leg; LEGS],
    pub resolver: Pubkey,
    pub first_lock_ts: i64,
    /// Money no round has won yet; joins the next settled round's pot.
    pub carry: u64,
    pub next_round: u64,
    pub last_opened: u64,
    pub last_closed: u64,
    pub rounds_without_win: u8,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Round {
    pub pool: Pubkey,
    pub id: u64,
    /// Id of the round opened before this one (NONE for the first).
    /// Rounds settle in this order so the carry moves forward exactly once.
    pub prev: u64,
    pub lock_ts: i64,
    pub end_ts: i64,
    pub state: u8,
    pub start: [PricePoint; MAX_FEEDS],
    pub end: [PricePoint; MAX_FEEDS],
    pub has_result: bool,
    pub result_mask: u8,
    /// Tickets per pick combination, so settling never loops over tickets.
    pub pick_counts: [u32; 32],
    pub tickets: u32,
    pub stakes: u64,
    pub pot: u64,
    pub paid_score: u8,
    pub winners: u32,
    pub share: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Ticket {
    pub round: Pubkey,
    pub owner: Pubkey,
    /// Bit i set = "yes" on leg i.
    pub picks: u8,
    pub has_poster: bool,
    /// Owner of the ticket this one tailed; gets `poster_cut_bps` of a win.
    pub poster: Pubkey,
    pub rent_payer: Pubkey,
    pub bump: u8,
}

/// Head-to-head escrow: two players stake the same amount on one round and
/// whoever's linked ticket gets more calls right takes both stakes.
#[account]
#[derive(InitSpace)]
pub struct Duel {
    pub pool: Pubkey,
    pub round: Pubkey,
    pub duel_id: u64,
    pub mint: Pubkey,
    pub challenger: Pubkey,
    /// Invited opponent, or default (anyone may accept) until accepted.
    pub opponent: Pubkey,
    pub stake: u64,
    pub state: u8,
    /// Copied from the round; accepting and linking stop here.
    pub lock_ts: i64,
    /// Picks copied from each side's ticket at link time, because the
    /// crank closes tickets after paying them. `NOT_LINKED` until then.
    pub challenger_picks: u8,
    pub opponent_picks: u8,
    pub rent_payer: Pubkey,
    pub bump: u8,
    pub escrow_bump: u8,
}

/// Prize escrow for a tournament scored off-chain. After the window the
/// organizer posts a merkle root of (wallet, amount); winners claim with a proof.
#[account]
#[derive(InitSpace)]
pub struct Tournament {
    pub organizer: Pubkey,
    pub tournament_id: u64,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub start_ts: i64,
    pub end_ts: i64,
    /// After this, claims stop and the organizer can take back the rest.
    pub claim_deadline: i64,
    /// Hash of the published scoring rules, so anyone can recompute the root.
    pub rules_hash: [u8; 32],
    pub funded: u64,
    pub has_root: bool,
    pub merkle_root: [u8; 32],
    /// Sum of every amount in the tree.
    pub prize_total: u64,
    pub claimed: u64,
    pub claims: u32,
    pub reclaimed: bool,
    pub bump: u8,
    pub vault_bump: u8,
}

/// Exists once a wallet has claimed its prize, so a second claim fails.
#[account]
#[derive(InitSpace)]
pub struct PrizeReceipt {
    pub tournament: Pubkey,
    pub wallet: Pubkey,
    pub amount: u64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreatePoolArgs {
    pub pool_id: u16,
    pub kind: u8,
    pub stake: u64,
    pub poster_cut_bps: u16,
    pub round_secs: u32,
    pub price_window_secs: u32,
    pub max_conf_bps: u16,
    pub valve_rounds: u8,
    pub n_feeds: u8,
    pub feed_ids: [[u8; 32]; MAX_FEEDS],
    pub feed_accounts: [Pubkey; MAX_FEEDS],
    pub legs: [Leg; LEGS],
    pub resolver: Pubkey,
    pub first_lock_ts: i64,
}

impl CreatePoolArgs {
    pub fn validate(&self) -> Result<()> {
        require!(self.stake > 0, SafecrackError::BadPoolConfig);
        require!(self.poster_cut_bps <= 2_000, SafecrackError::BadPoolConfig);
        require!(
            self.valve_rounds == 0 || self.valve_rounds >= 2,
            SafecrackError::BadPoolConfig
        );
        match self.kind {
            POOL_ORACLE => {
                require!(self.round_secs >= 60, SafecrackError::BadPoolConfig);
                require!(
                    (10..=600).contains(&self.price_window_secs),
                    SafecrackError::BadPoolConfig
                );
                require!(
                    (1..=1_000).contains(&self.max_conf_bps),
                    SafecrackError::BadPoolConfig
                );
                require!(
                    (1..=MAX_FEEDS as u8).contains(&self.n_feeds),
                    SafecrackError::BadPoolConfig
                );
                for leg in self.legs.iter() {
                    let n = self.n_feeds;
                    let ok = match leg.kind {
                        LEG_UP => leg.a < n,
                        LEG_BEATS => leg.a < n && leg.b < n && leg.a != leg.b,
                        LEG_MOVES => leg.a < n && leg.bps > 0,
                        LEG_OFF => true,
                        _ => false,
                    };
                    require!(ok, SafecrackError::BadLeg);
                }
            }
            POOL_MANUAL => {
                require!(self.n_feeds == 0, SafecrackError::BadPoolConfig);
                require!(
                    self.resolver != Pubkey::default(),
                    SafecrackError::BadPoolConfig
                );
                for leg in self.legs.iter() {
                    require!(
                        leg.kind == LEG_MANUAL || leg.kind == LEG_OFF,
                        SafecrackError::BadLeg
                    );
                }
            }
            _ => return err!(SafecrackError::BadPoolConfig),
        }
        require!(
            off_mask(&self.legs) != ALL_LEGS_MASK,
            SafecrackError::BadLeg
        );
        Ok(())
    }
}
