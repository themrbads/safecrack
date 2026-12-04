//! Safecrack: a carryover combo pot. Every round asks five yes/no questions;
//! tickets that get all five right split the pot, and when nobody does the
//! whole pot rolls into the next round.

pub mod error;
pub mod math;
pub mod merkle;
pub mod oracle;
pub mod state;

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, TransferChecked};

use error::SafecrackError;
use state::*;

declare_id!("67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n");

#[program]
pub mod safecrack {
    use super::*;

    pub fn create_pool(ctx: Context<CreatePool>, args: CreatePoolArgs) -> Result<()> {
        args.validate()?;
        let pool = &mut ctx.accounts.pool;
        pool.creator = ctx.accounts.creator.key();
        pool.pool_id = args.pool_id;
        pool.kind = args.kind;
        pool.mint = ctx.accounts.mint.key();
        pool.vault = ctx.accounts.vault.key();
        pool.stake = args.stake;
        pool.poster_cut_bps = args.poster_cut_bps;
        pool.round_secs = args.round_secs;
        pool.price_window_secs = args.price_window_secs;
        pool.max_conf_bps = args.max_conf_bps;
        pool.valve_rounds = args.valve_rounds;
        pool.n_feeds = args.n_feeds;
        pool.feed_ids = args.feed_ids;
        pool.feed_accounts = args.feed_accounts;
        pool.legs = args.legs;
        pool.resolver = args.resolver;
        pool.first_lock_ts = args.first_lock_ts;
        pool.carry = 0;
        pool.next_round = 0;
        pool.last_opened = NONE;
        pool.last_closed = NONE;
        pool.rounds_without_win = 0;
        pool.bump = ctx.bumps.pool;

        emit!(PoolCreated {
            pool: pool.key(),
            creator: pool.creator,
            kind: pool.kind,
            mint: pool.mint,
            stake: pool.stake,
        });
        Ok(())
    }

    /// Oracle pools: anyone may open a round on the fixed schedule, at most
    /// two rounds ahead. Manual pools: only the resolver, with its own times.
    pub fn open_round(
        ctx: Context<OpenRound>,
        round_id: u64,
        lock_ts: i64,
        end_ts: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.pool;
        let (lock_ts, end_ts) = if pool.kind == POOL_ORACLE {
            require!(round_id >= pool.next_round, SafecrackError::RoundIdTooLow);
            let secs = pool.round_secs as i64;
            let offset = i64::try_from(round_id)
                .ok()
                .and_then(|id| id.checked_mul(secs))
                .ok_or(SafecrackError::MathOverflow)?;
            let lock = pool
                .first_lock_ts
                .checked_add(offset)
                .ok_or(SafecrackError::MathOverflow)?;
            require!(lock > now, SafecrackError::RoundAlreadyLocked);
            require!(lock - now <= 2 * secs, SafecrackError::RoundTooFarAhead);
            (lock, lock + secs)
        } else {
            require_keys_eq!(
                ctx.accounts.authority.key(),
                pool.resolver,
                SafecrackError::Unauthorized
            );
            require!(round_id == pool.next_round, SafecrackError::RoundIdTooLow);
            require!(lock_ts > now && end_ts > lock_ts, SafecrackError::BadTimes);
            (lock_ts, end_ts)
        };

        let round = &mut ctx.accounts.round;
        round.pool = pool.key();
        round.id = round_id;
        round.prev = pool.last_opened;
        round.lock_ts = lock_ts;
        round.end_ts = end_ts;
        round.state = ROUND_OPEN;
        round.paid_score = NO_SCORE;
        round.bump = ctx.bumps.round;

        pool.last_opened = round_id;
        pool.next_round = round_id
            .checked_add(1)
            .ok_or(SafecrackError::MathOverflow)?;
        emit!(RoundOpened {
            pool: pool.key(),
            round: round.key(),
            round_id,
            prev: round.prev,
            lock_ts,
            end_ts,
        });
        Ok(())
    }

    /// Buy a ticket. `poster` is the wallet whose ticket this one tails
    /// (default pubkey for an original pick); it earns a cut if this wins.
    pub fn enter(ctx: Context<Enter>, picks: u8, poster: Pubkey) -> Result<()> {
        require!(picks <= ALL_LEGS_MASK, SafecrackError::BadPicks);
        let now = Clock::get()?.unix_timestamp;
        let pool = &ctx.accounts.pool;
        require!(picks & off_mask(&pool.legs) == 0, SafecrackError::BadPicks);
        let round = &mut ctx.accounts.round;
        require!(round.state == ROUND_OPEN, SafecrackError::RoundNotOpen);
        require!(now < round.lock_ts, SafecrackError::RoundLocked);

        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.owner_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            pool.stake,
            ctx.accounts.mint.decimals,
        )?;

        let slot = &mut round.pick_counts[picks as usize];
        *slot = slot.checked_add(1).ok_or(SafecrackError::MathOverflow)?;
        round.tickets = round
            .tickets
            .checked_add(1)
            .ok_or(SafecrackError::MathOverflow)?;
        round.stakes = round
            .stakes
            .checked_add(pool.stake)
            .ok_or(SafecrackError::MathOverflow)?;

        let owner = ctx.accounts.owner.key();
        let has_poster = poster != Pubkey::default() && poster != owner;
        let ticket = &mut ctx.accounts.ticket;
        ticket.round = round.key();
        ticket.owner = owner;
        ticket.picks = picks;
        ticket.has_poster = has_poster;
        ticket.poster = if has_poster {
            poster
        } else {
            Pubkey::default()
        };
        ticket.rent_payer = ctx.accounts.payer.key();
        ticket.bump = ctx.bumps.ticket;

        emit!(TicketEntered {
            pool: pool.key(),
            round: round.key(),
            round_id: round.id,
            owner,
            picks,
            poster: ticket.poster,
        });
        Ok(())
    }

    /// Store the first valid Pyth price published inside the window after
    /// the round's lock (phase 0) or end (phase 1). Anyone can call it.
    pub fn record_price(ctx: Context<RecordPrice>, phase: u8) -> Result<()> {
        let pool = &ctx.accounts.pool;
        require!(pool.kind == POOL_ORACLE, SafecrackError::NotOraclePool);
        let round = &mut ctx.accounts.round;
        require!(round.state == ROUND_OPEN, SafecrackError::RoundNotOpen);
        let boundary = match phase {
            0 => round.lock_ts,
            1 => round.end_ts,
            _ => return err!(SafecrackError::BadPhase),
        };
        let window_end = boundary + pool.price_window_secs as i64;
        let round_key = round.key();

        let feeds: [Option<&AccountInfo>; MAX_FEEDS] = [
            Some(ctx.accounts.feed0.as_ref()),
            ctx.accounts.feed1.as_ref().map(|f| f.as_ref()),
        ];
        let mut stored = false;
        for i in 0..pool.n_feeds as usize {
            let points = if phase == 0 {
                &mut round.start
            } else {
                &mut round.end
            };
            if points[i].publish_ts != 0 {
                continue;
            }
            let info = feeds[i].ok_or(SafecrackError::MissingFeed)?;
            require_keys_eq!(
                info.key(),
                pool.feed_accounts[i],
                SafecrackError::WrongFeedAccount
            );
            let point = oracle::read(info, &pool.feed_ids[i], pool.max_conf_bps)?;
            if point.publish_ts < boundary || point.publish_ts > window_end {
                continue;
            }
            points[i] = point;
            stored = true;
            emit!(PriceRecorded {
                round: round_key,
                phase,
                feed: i as u8,
                price: point.price,
                expo: point.expo,
                publish_ts: point.publish_ts,
            });
        }

        let points = if phase == 0 { &round.start } else { &round.end };
        let all_set = points[..pool.n_feeds as usize]
            .iter()
            .all(|p| p.publish_ts != 0);
        require!(stored || all_set, SafecrackError::NoValidPrice);
        Ok(())
    }

    /// Manual pools only: the resolver posts the answers once the round ends.
    /// `source_hash` commits to the published source (e.g. a hash of the
    /// final score page) so anyone can check it later.
    pub fn resolve_manual(
        ctx: Context<ResolveManual>,
        mask: u8,
        source_hash: [u8; 32],
    ) -> Result<()> {
        let pool = &ctx.accounts.pool;
        require!(pool.kind == POOL_MANUAL, SafecrackError::NotManualPool);
        require!(mask <= ALL_LEGS_MASK, SafecrackError::BadPicks);
        require!(mask & off_mask(&pool.legs) == 0, SafecrackError::BadPicks);
        let round = &mut ctx.accounts.round;
        require!(round.state == ROUND_OPEN, SafecrackError::RoundNotOpen);
        require!(!round.has_result, SafecrackError::ResultAlreadySet);
        require!(
            Clock::get()?.unix_timestamp >= round.end_ts,
            SafecrackError::RoundNotEnded
        );
        round.result_mask = mask;
        round.has_result = true;
        emit!(ManualResolved {
            round: round.key(),
            mask,
            source_hash,
        });
        Ok(())
    }

    /// Close the books on a round, in order. Anyone can call it.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let pool = &mut ctx.accounts.pool;
        let round = &mut ctx.accounts.round;
        require!(round.state == ROUND_OPEN, SafecrackError::RoundNotOpen);
        require!(
            Clock::get()?.unix_timestamp >= round.end_ts,
            SafecrackError::RoundNotEnded
        );
        require!(
            round.prev == pool.last_closed,
            SafecrackError::PreviousRoundOpen
        );

        if pool.kind == POOL_ORACLE {
            let n = pool.n_feeds as usize;
            let ready = round.start[..n].iter().all(|p| p.publish_ts != 0)
                && round.end[..n].iter().all(|p| p.publish_ts != 0);
            require!(ready, SafecrackError::PricesMissing);
            round.result_mask = math::result_mask(&pool.legs, &round.start, &round.end)?;
            round.has_result = true;
        } else {
            require!(round.has_result, SafecrackError::NoResult);
        }

        let mask = round.result_mask;
        let pot = round
            .stakes
            .checked_add(pool.carry)
            .ok_or(SafecrackError::MathOverflow)?;
        round.pot = pot;

        let mut paid_score = NO_SCORE;
        let mut winners = round.pick_counts[mask as usize];
        if winners > 0 {
            paid_score = LEGS as u8;
        } else if round.tickets > 0
            && pool.valve_rounds > 0
            && pool.rounds_without_win as u16 + 1 >= pool.valve_rounds as u16
        {
            let (best, count) = math::best_score(&round.pick_counts, mask);
            paid_score = best;
            winners = count;
        }

        let (share, dust) = math::split(pot, winners);
        round.paid_score = paid_score;
        round.winners = winners;
        round.share = share;
        pool.carry = dust;
        if winners > 0 {
            pool.rounds_without_win = 0;
        } else if round.tickets > 0 {
            pool.rounds_without_win = pool.rounds_without_win.saturating_add(1);
        }
        round.state = ROUND_SETTLED;
        pool.last_closed = round.id;

        emit!(RoundSettled {
            pool: pool.key(),
            round: round.key(),
            round_id: round.id,
            result_mask: mask,
            pot,
            paid_score,
            winners,
            share,
            carry: pool.carry,
        });
        Ok(())
    }

    /// Cancel a round whose prices never came (or a manual round nobody
    /// resolved). Every ticket gets its stake back; the carry is untouched.
    pub fn void_round(ctx: Context<VoidRound>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.pool;
        let round = &mut ctx.accounts.round;
        require!(round.state == ROUND_OPEN, SafecrackError::RoundNotOpen);
        require!(
            round.prev == pool.last_closed,
            SafecrackError::PreviousRoundOpen
        );

        let allowed = if pool.kind == POOL_ORACLE {
            let n = pool.n_feeds as usize;
            let window = pool.price_window_secs as i64;
            let start_missing = round.start[..n].iter().any(|p| p.publish_ts == 0);
            let end_missing = round.end[..n].iter().any(|p| p.publish_ts == 0);
            (start_missing && now > round.lock_ts + window)
                || (end_missing && now > round.end_ts + window)
        } else {
            !round.has_result
                && (ctx.accounts.authority.key() == pool.resolver
                    || now > round.end_ts + MANUAL_GRACE_SECS)
        };
        require!(allowed, SafecrackError::CannotVoidYet);

        round.state = ROUND_VOID;
        pool.last_closed = round.id;
        emit!(RoundVoided {
            pool: pool.key(),
            round: round.key(),
            round_id: round.id,
        });
        Ok(())
    }

    /// Pay out (or refund) a ticket and close it. Anyone can call it, so a
    /// crank can pay winners without them coming back.
    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        let pool = &ctx.accounts.pool;
        let round = &ctx.accounts.round;
        let ticket = &ctx.accounts.ticket;

        let (to_owner, to_poster) = match round.state {
            ROUND_VOID => (pool.stake, 0),
            ROUND_SETTLED => {
                if round.winners > 0
                    && math::score(ticket.picks, round.result_mask) == round.paid_score
                {
                    let cut = if ticket.has_poster {
                        math::poster_cut(round.share, pool.poster_cut_bps)
                    } else {
                        0
                    };
                    (round.share - cut, cut)
                } else {
                    (0, 0)
                }
            }
            _ => return err!(SafecrackError::RoundNotFinished),
        };

        let creator = pool.creator;
        let pool_id = pool.pool_id.to_le_bytes();
        let seeds: &[&[u8]] = &[POOL_SEED, creator.as_ref(), &pool_id, &[pool.bump]];
        let signer = &[seeds];
        let decimals = ctx.accounts.mint.decimals;

        if to_owner > 0 {
            token::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        from: ctx.accounts.vault.to_account_info(),
                        mint: ctx.accounts.mint.to_account_info(),
                        to: ctx.accounts.owner_token.to_account_info(),
                        authority: ctx.accounts.pool.to_account_info(),
                    },
                    signer,
                ),
                to_owner,
                decimals,
            )?;
        }
        if to_poster > 0 {
            let poster_token = ctx
                .accounts
                .poster_token
                .as_ref()
                .ok_or(SafecrackError::PosterAccountMissing)?;
            require_keys_eq!(
                poster_token.owner,
                ticket.poster,
                SafecrackError::WrongTokenOwner
            );
            require_keys_eq!(poster_token.mint, pool.mint, SafecrackError::WrongMint);
            token::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        from: ctx.accounts.vault.to_account_info(),
                        mint: ctx.accounts.mint.to_account_info(),
                        to: poster_token.to_account_info(),
                        authority: ctx.accounts.pool.to_account_info(),
                    },
                    signer,
                ),
                to_poster,
                decimals,
            )?;
        }

        emit!(Claimed {
            round: round.key(),
            ticket: ticket.key(),
            owner: ticket.owner,
            to_owner,
            poster: ticket.poster,
            to_poster,
        });
        Ok(())
    }

    /// A sponsor adds play-USDC to a pool's pot. It joins the carry, so the
    /// next round to settle pays it out (or rolls it on). Anyone can call it.
    pub fn fund_pot(ctx: Context<FundPot>, amount: u64) -> Result<()> {
        require!(amount > 0, SafecrackError::ZeroAmount);
        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.funder_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;
        let pool = &mut ctx.accounts.pool;
        pool.carry = pool
            .carry
            .checked_add(amount)
            .filter(|carry| *carry <= MAX_CARRY)
            .ok_or(SafecrackError::PotTooLarge)?;
        emit!(PotFunded {
            pool: pool.key(),
            funder: ctx.accounts.funder.key(),
            amount,
            carry: pool.carry,
        });
        Ok(())
    }

    /// Challenge someone (or anyone, with the default pubkey) to a duel on a
    /// round that has not locked yet. The stake moves into the duel's escrow.
    pub fn create_duel(
        ctx: Context<CreateDuel>,
        duel_id: u64,
        stake: u64,
        opponent: Pubkey,
    ) -> Result<()> {
        require!(stake > 0, SafecrackError::ZeroAmount);
        let one_token = 10u64
            .checked_pow(ctx.accounts.mint.decimals as u32)
            .ok_or(SafecrackError::MathOverflow)?;
        require!(stake >= one_token, SafecrackError::StakeTooSmall);
        let round = &ctx.accounts.round;
        require!(round.state == ROUND_OPEN, SafecrackError::RoundNotOpen);
        require!(
            Clock::get()?.unix_timestamp < round.lock_ts,
            SafecrackError::RoundLocked
        );
        let challenger = ctx.accounts.challenger.key();
        require_keys_neq!(opponent, challenger, SafecrackError::SelfDuel);

        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.challenger_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.escrow.to_account_info(),
                    authority: ctx.accounts.challenger.to_account_info(),
                },
            ),
            stake,
            ctx.accounts.mint.decimals,
        )?;

        let duel = &mut ctx.accounts.duel;
        duel.pool = ctx.accounts.pool.key();
        duel.round = round.key();
        duel.duel_id = duel_id;
        duel.mint = ctx.accounts.mint.key();
        duel.challenger = challenger;
        duel.opponent = opponent;
        duel.stake = stake;
        duel.state = DUEL_OPEN;
        duel.lock_ts = round.lock_ts;
        duel.challenger_picks = NOT_LINKED;
        duel.opponent_picks = NOT_LINKED;
        duel.rent_payer = ctx.accounts.payer.key();
        duel.bump = ctx.bumps.duel;
        duel.escrow_bump = ctx.bumps.escrow;

        emit!(DuelCreated {
            duel: duel.key(),
            pool: duel.pool,
            round: duel.round,
            round_id: round.id,
            challenger,
            opponent,
            stake,
        });
        Ok(())
    }

    /// Match the stake before the round locks.
    pub fn accept_duel(ctx: Context<AcceptDuel>) -> Result<()> {
        let opponent = ctx.accounts.opponent.key();
        let duel = &ctx.accounts.duel;
        require!(duel.state == DUEL_OPEN, SafecrackError::DuelNotOpen);
        require!(
            Clock::get()?.unix_timestamp < duel.lock_ts,
            SafecrackError::RoundLocked
        );
        require_keys_neq!(opponent, duel.challenger, SafecrackError::SelfDuel);
        require!(
            duel.opponent == Pubkey::default() || duel.opponent == opponent,
            SafecrackError::NotInvited
        );

        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.opponent_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.escrow.to_account_info(),
                    authority: ctx.accounts.opponent.to_account_info(),
                },
            ),
            duel.stake,
            ctx.accounts.mint.decimals,
        )?;

        let duel = &mut ctx.accounts.duel;
        duel.opponent = opponent;
        duel.state = DUEL_ACCEPTED;
        emit!(DuelAccepted {
            duel: duel.key(),
            opponent,
        });
        Ok(())
    }

    /// Each player points the duel at one of their own tickets for the round,
    /// before it locks. The picks are copied, so closing the ticket later
    /// does not matter. Each side links once; the second linker can see the
    /// first side's picks (ADR 0004 B).
    pub fn link_duel_ticket(ctx: Context<LinkDuelTicket>) -> Result<()> {
        let player = ctx.accounts.player.key();
        let picks = ctx.accounts.ticket.picks;
        let duel = &mut ctx.accounts.duel;
        require!(
            Clock::get()?.unix_timestamp < duel.lock_ts,
            SafecrackError::RoundLocked
        );
        if player == duel.challenger {
            require!(
                duel.challenger_picks == NOT_LINKED,
                SafecrackError::AlreadyLinked
            );
            duel.challenger_picks = picks;
        } else if duel.state == DUEL_ACCEPTED && player == duel.opponent {
            require!(
                duel.opponent_picks == NOT_LINKED,
                SafecrackError::AlreadyLinked
            );
            duel.opponent_picks = picks;
        } else {
            return err!(SafecrackError::NotDuelPlayer);
        }
        emit!(DuelTicketLinked {
            duel: duel.key(),
            player,
            ticket: ctx.accounts.ticket.key(),
            picks,
        });
        Ok(())
    }

    /// After the round settles, more calls right takes the whole escrow. A tie,
    /// a voided round, or a side that never linked a ticket gives both stakes
    /// back. Anyone can call it. Closes the duel.
    pub fn settle_duel(ctx: Context<SettleDuel>) -> Result<()> {
        let duel = &ctx.accounts.duel;
        let round = &ctx.accounts.round;
        require!(duel.state == DUEL_ACCEPTED, SafecrackError::DuelNotAccepted);
        let (challenger_score, opponent_score) = match round.state {
            ROUND_SETTLED => (
                math::duel_score(duel.challenger_picks, round.result_mask),
                math::duel_score(duel.opponent_picks, round.result_mask),
            ),
            ROUND_VOID => (0, 0),
            _ => return err!(SafecrackError::RoundNotFinished),
        };
        let refund = round.state == ROUND_VOID
            || duel.challenger_picks == NOT_LINKED
            || duel.opponent_picks == NOT_LINKED;
        let (paid_challenger, paid_opponent) = if refund {
            (0, 0)
        } else {
            (challenger_score, opponent_score)
        };
        let held = ctx.accounts.escrow.amount;
        let (to_challenger, to_opponent) =
            math::duel_payout(paid_challenger, paid_opponent, duel.stake, held);

        let id = duel.duel_id.to_le_bytes();
        let seeds: &[&[u8]] = &[
            DUEL_SEED,
            duel.round.as_ref(),
            duel.challenger.as_ref(),
            &id,
            &[duel.bump],
        ];
        let a = &ctx.accounts;
        let authority = duel.to_account_info();
        send_tokens(
            &a.token_program,
            &a.escrow,
            &a.mint,
            &a.challenger_token,
            &authority,
            &[seeds],
            to_challenger,
        )?;
        send_tokens(
            &a.token_program,
            &a.escrow,
            &a.mint,
            &a.opponent_token,
            &authority,
            &[seeds],
            to_opponent,
        )?;
        close_escrow(
            &a.token_program,
            &a.escrow,
            &a.rent_payer,
            &authority,
            &[seeds],
        )?;

        let winner = match paid_challenger.cmp(&paid_opponent) {
            std::cmp::Ordering::Greater => duel.challenger,
            std::cmp::Ordering::Less => duel.opponent,
            std::cmp::Ordering::Equal => Pubkey::default(),
        };
        emit!(DuelSettled {
            duel: duel.key(),
            round: round.key(),
            voided: round.state == ROUND_VOID,
            challenger_score,
            opponent_score,
            winner,
            to_challenger,
            to_opponent,
        });
        Ok(())
    }

    /// Take back an unaccepted duel: the challenger any time, anyone once
    /// the round has locked. Closes the duel.
    pub fn cancel_duel(ctx: Context<CancelDuel>) -> Result<()> {
        let duel = &ctx.accounts.duel;
        require!(duel.state == DUEL_OPEN, SafecrackError::DuelNotOpen);
        require!(
            ctx.accounts.authority.key() == duel.challenger
                || Clock::get()?.unix_timestamp >= duel.lock_ts,
            SafecrackError::CannotCancelYet
        );
        let held = ctx.accounts.escrow.amount;
        let id = duel.duel_id.to_le_bytes();
        let seeds: &[&[u8]] = &[
            DUEL_SEED,
            duel.round.as_ref(),
            duel.challenger.as_ref(),
            &id,
            &[duel.bump],
        ];
        let a = &ctx.accounts;
        let authority = duel.to_account_info();
        send_tokens(
            &a.token_program,
            &a.escrow,
            &a.mint,
            &a.challenger_token,
            &authority,
            &[seeds],
            held,
        )?;
        close_escrow(
            &a.token_program,
            &a.escrow,
            &a.rent_payer,
            &authority,
            &[seeds],
        )?;
        emit!(DuelCancelled {
            duel: duel.key(),
            refunded: held,
        });
        Ok(())
    }

    /// Open a prize escrow for a tournament scored off-chain from on-chain
    /// tickets. `rules_hash` commits to the published scoring script. The
    /// deadline leaves `POST_GRACE_SECS` to post prizes after the end, then
    /// `MIN_CLAIM_WINDOW_SECS` to claim them. `start_ts` is informational:
    /// the scorer uses it to pick rounds, the program only checks the order.
    pub fn create_tournament(
        ctx: Context<CreateTournament>,
        tournament_id: u64,
        start_ts: i64,
        end_ts: i64,
        claim_deadline: i64,
        rules_hash: [u8; 32],
    ) -> Result<()> {
        let earliest_deadline = end_ts
            .checked_add(POST_GRACE_SECS + MIN_CLAIM_WINDOW_SECS)
            .ok_or(SafecrackError::MathOverflow)?;
        require!(
            start_ts < end_ts && claim_deadline >= earliest_deadline,
            SafecrackError::BadTournamentTimes
        );
        let t = &mut ctx.accounts.tournament;
        t.organizer = ctx.accounts.organizer.key();
        t.tournament_id = tournament_id;
        t.mint = ctx.accounts.mint.key();
        t.vault = ctx.accounts.vault.key();
        t.start_ts = start_ts;
        t.end_ts = end_ts;
        t.claim_deadline = claim_deadline;
        t.rules_hash = rules_hash;
        t.bump = ctx.bumps.tournament;
        t.vault_bump = ctx.bumps.vault;
        emit!(TournamentCreated {
            tournament: t.key(),
            organizer: t.organizer,
            tournament_id,
            mint: t.mint,
            start_ts,
            end_ts,
            claim_deadline,
            rules_hash,
        });
        Ok(())
    }

    /// Add to the prize pool. Anyone can, until the prizes are posted or the
    /// claim deadline passes.
    pub fn fund_tournament(ctx: Context<FundTournament>, amount: u64) -> Result<()> {
        require!(amount > 0, SafecrackError::ZeroAmount);
        let t = &ctx.accounts.tournament;
        require!(!t.has_root, SafecrackError::RootAlreadyPosted);
        require!(!t.reclaimed, SafecrackError::AlreadyReclaimed);
        require!(
            Clock::get()?.unix_timestamp <= t.claim_deadline,
            SafecrackError::ClaimsClosed
        );
        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.funder_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;
        let t = &mut ctx.accounts.tournament;
        t.funded = t
            .funded
            .checked_add(amount)
            .ok_or(SafecrackError::MathOverflow)?;
        emit!(TournamentFunded {
            tournament: t.key(),
            funder: ctx.accounts.funder.key(),
            amount,
            funded: t.funded,
        });
        Ok(())
    }

    /// Organizer posts the merkle root of (wallet, amount) once the window
    /// has ended. Only once, never for more than the vault holds, and only
    /// while winners still get the full claim window before the deadline.
    /// The program can't check that the leaves add up to `prize_total`; the
    /// organizer is trusted for that (ADR 0004 C).
    pub fn post_tournament_root(
        ctx: Context<PostTournamentRoot>,
        merkle_root: [u8; 32],
        prize_total: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let t = &mut ctx.accounts.tournament;
        require!(now >= t.end_ts, SafecrackError::TournamentNotEnded);
        require!(now <= t.claim_deadline, SafecrackError::ClaimsClosed);
        require!(
            t.claim_deadline.saturating_sub(now) >= MIN_CLAIM_WINDOW_SECS,
            SafecrackError::ClaimWindowTooShort
        );
        require!(!t.has_root, SafecrackError::RootAlreadyPosted);
        require!(!t.reclaimed, SafecrackError::AlreadyReclaimed);
        require!(
            prize_total <= ctx.accounts.vault.amount,
            SafecrackError::PrizeTooLarge
        );
        t.merkle_root = merkle_root;
        t.prize_total = prize_total;
        t.has_root = true;
        emit!(TournamentRootPosted {
            tournament: t.key(),
            merkle_root,
            prize_total,
        });
        Ok(())
    }

    /// Pay a winner with a proof of (wallet, amount). Anyone can submit it,
    /// the money only goes to a token account the wallet owns. The receipt
    /// account makes a second claim fail.
    pub fn claim_prize(ctx: Context<ClaimPrize>, amount: u64, proof: Vec<[u8; 32]>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let t = &ctx.accounts.tournament;
        let wallet = ctx.accounts.wallet_token.owner;
        require!(t.has_root, SafecrackError::NoRoot);
        require!(!t.reclaimed, SafecrackError::AlreadyReclaimed);
        require!(now <= t.claim_deadline, SafecrackError::ClaimsClosed);
        require!(amount > 0, SafecrackError::ZeroAmount);
        require!(proof.len() <= MAX_PROOF_LEN, SafecrackError::BadProof);
        let leaf = merkle::leaf(&t.key(), &wallet, amount);
        require!(
            merkle::verify(&proof, &t.merkle_root, leaf),
            SafecrackError::BadProof
        );
        let claimed = t
            .claimed
            .checked_add(amount)
            .ok_or(SafecrackError::MathOverflow)?;
        require!(claimed <= t.prize_total, SafecrackError::PrizeTooLarge);

        let id = t.tournament_id.to_le_bytes();
        let seeds: &[&[u8]] = &[TOURNAMENT_SEED, t.organizer.as_ref(), &id, &[t.bump]];
        let a = &ctx.accounts;
        send_tokens(
            &a.token_program,
            &a.vault,
            &a.mint,
            &a.wallet_token,
            &t.to_account_info(),
            &[seeds],
            amount,
        )?;

        let receipt = &mut ctx.accounts.receipt;
        receipt.tournament = ctx.accounts.tournament.key();
        receipt.wallet = wallet;
        receipt.amount = amount;
        receipt.bump = ctx.bumps.receipt;
        let t = &mut ctx.accounts.tournament;
        t.claimed = claimed;
        t.claims = t
            .claims
            .checked_add(1)
            .ok_or(SafecrackError::MathOverflow)?;
        emit!(TournamentPrizeClaimed {
            tournament: t.key(),
            wallet,
            amount,
        });
        Ok(())
    }

    /// After the claim deadline the organizer takes back whatever is left
    /// (everything, if prizes were never posted) and the vault closes.
    pub fn reclaim_tournament(ctx: Context<ReclaimTournament>) -> Result<()> {
        let t = &ctx.accounts.tournament;
        require!(
            Clock::get()?.unix_timestamp > t.claim_deadline,
            SafecrackError::ClaimsStillOpen
        );
        require!(!t.reclaimed, SafecrackError::AlreadyReclaimed);
        let amount = ctx.accounts.vault.amount;
        let id = t.tournament_id.to_le_bytes();
        let seeds: &[&[u8]] = &[TOURNAMENT_SEED, t.organizer.as_ref(), &id, &[t.bump]];
        let a = &ctx.accounts;
        let authority = t.to_account_info();
        send_tokens(
            &a.token_program,
            &a.vault,
            &a.mint,
            &a.organizer_token,
            &authority,
            &[seeds],
            amount,
        )?;
        close_escrow(
            &a.token_program,
            &a.vault,
            &a.organizer.to_account_info(),
            &authority,
            &[seeds],
        )?;
        let t = &mut ctx.accounts.tournament;
        t.reclaimed = true;
        emit!(TournamentReclaimed {
            tournament: t.key(),
            amount,
        });
        Ok(())
    }
}

/// A wallet's associated token account for `mint` under the classic Token
/// program. Payouts only go there, so a caller can't pick some other account
/// the wallet owns (one with a delegate or a close authority, say).
fn ata(wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[wallet.as_ref(), token::ID.as_ref(), mint.as_ref()],
        &AssociatedToken::id(),
    )
    .0
}

/// Pay `amount` out of a PDA-owned token account (no-op for zero).
fn send_tokens<'info>(
    token_program: &Program<'info, Token>,
    from: &Account<'info, TokenAccount>,
    mint: &Account<'info, Mint>,
    to: &Account<'info, TokenAccount>,
    authority: &AccountInfo<'info>,
    signer: &[&[&[u8]]],
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::transfer_checked(
        CpiContext::new_with_signer(
            token_program.key(),
            TransferChecked {
                from: from.to_account_info(),
                mint: mint.to_account_info(),
                to: to.to_account_info(),
                authority: authority.clone(),
            },
            signer,
        ),
        amount,
        mint.decimals,
    )
}

/// Close an emptied PDA-owned token account and send its rent to `destination`.
fn close_escrow<'info>(
    token_program: &Program<'info, Token>,
    account: &Account<'info, TokenAccount>,
    destination: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    signer: &[&[&[u8]]],
) -> Result<()> {
    token::close_account(CpiContext::new_with_signer(
        token_program.key(),
        CloseAccount {
            account: account.to_account_info(),
            destination: destination.clone(),
            authority: authority.clone(),
        },
        signer,
    ))
}

#[derive(Accounts)]
#[instruction(args: CreatePoolArgs)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        init,
        payer = creator,
        space = 8 + Pool::INIT_SPACE,
        seeds = [POOL_SEED, creator.key().as_ref(), &args.pool_id.to_le_bytes()],
        bump,
    )]
    pub pool: Account<'info, Pool>,
    /// Classic SPL Token mints only; the owner check rejects Token-2022.
    pub mint: Account<'info, Mint>,
    #[account(
        init,
        payer = creator,
        seeds = [VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = pool,
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct OpenRound<'info> {
    #[account(mut)]
    pub pool: Account<'info, Pool>,
    #[account(
        init,
        payer = payer,
        space = 8 + Round::INIT_SPACE,
        seeds = [ROUND_SEED, pool.key().as_ref(), &round_id.to_le_bytes()],
        bump,
    )]
    pub round: Account<'info, Round>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// Must be the resolver for manual pools; anyone for oracle pools.
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(picks: u8)]
pub struct Enter<'info> {
    pub pool: Account<'info, Pool>,
    #[account(mut, has_one = pool)]
    pub round: Account<'info, Round>,
    #[account(
        init,
        payer = payer,
        space = 8 + Ticket::INIT_SPACE,
        seeds = [TICKET_SEED, round.key().as_ref(), owner.key().as_ref(), &[picks]],
        bump,
    )]
    pub ticket: Account<'info, Ticket>,
    pub owner: Signer<'info>,
    /// Pays rent and fees; the relayer in the app, or the owner themselves.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        constraint = owner_token.mint == pool.mint @ SafecrackError::WrongMint,
        constraint = owner_token.owner == owner.key() @ SafecrackError::WrongTokenOwner,
    )]
    pub owner_token: Account<'info, TokenAccount>,
    #[account(mut, address = pool.vault)]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = pool.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordPrice<'info> {
    pub pool: Account<'info, Pool>,
    #[account(mut, has_one = pool)]
    pub round: Account<'info, Round>,
    /// CHECK: address matched against `pool.feed_accounts[0]`, owner and
    /// layout checked in `oracle::read`.
    pub feed0: UncheckedAccount<'info>,
    /// CHECK: same checks as `feed0`, against `pool.feed_accounts[1]`.
    pub feed1: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct ResolveManual<'info> {
    #[account(has_one = resolver @ SafecrackError::Unauthorized)]
    pub pool: Account<'info, Pool>,
    #[account(mut, has_one = pool)]
    pub round: Account<'info, Round>,
    pub resolver: Signer<'info>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut)]
    pub pool: Account<'info, Pool>,
    #[account(mut, has_one = pool)]
    pub round: Account<'info, Round>,
}

#[derive(Accounts)]
pub struct VoidRound<'info> {
    #[account(mut)]
    pub pool: Account<'info, Pool>,
    #[account(mut, has_one = pool)]
    pub round: Account<'info, Round>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    pub pool: Account<'info, Pool>,
    #[account(has_one = pool)]
    pub round: Account<'info, Round>,
    #[account(
        mut,
        has_one = round,
        close = rent_payer,
    )]
    pub ticket: Account<'info, Ticket>,
    /// CHECK: receives the ticket's rent; must be whoever paid it.
    #[account(mut, address = ticket.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(mut, address = pool.vault)]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = pool.mint)]
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        constraint = owner_token.mint == pool.mint @ SafecrackError::WrongMint,
        constraint = owner_token.owner == ticket.owner @ SafecrackError::WrongTokenOwner,
    )]
    pub owner_token: Account<'info, TokenAccount>,
    /// Required only when a tailed ticket wins.
    #[account(mut)]
    pub poster_token: Option<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct FundPot<'info> {
    #[account(mut)]
    pub pool: Box<Account<'info, Pool>>,
    pub funder: Signer<'info>,
    #[account(
        mut,
        constraint = funder_token.mint == pool.mint @ SafecrackError::WrongMint,
        constraint = funder_token.owner == funder.key() @ SafecrackError::WrongTokenOwner,
    )]
    pub funder_token: Account<'info, TokenAccount>,
    #[account(mut, address = pool.vault)]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = pool.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(duel_id: u64)]
pub struct CreateDuel<'info> {
    pub pool: Box<Account<'info, Pool>>,
    #[account(has_one = pool)]
    pub round: Box<Account<'info, Round>>,
    #[account(
        init,
        payer = payer,
        space = 8 + Duel::INIT_SPACE,
        seeds = [
            DUEL_SEED,
            round.key().as_ref(),
            challenger.key().as_ref(),
            &duel_id.to_le_bytes(),
        ],
        bump,
    )]
    pub duel: Account<'info, Duel>,
    #[account(
        init,
        payer = payer,
        seeds = [DUEL_ESCROW_SEED, duel.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = duel,
    )]
    pub escrow: Account<'info, TokenAccount>,
    pub challenger: Signer<'info>,
    /// Pays rent and fees and gets the rent back when the duel closes.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        constraint = challenger_token.mint == pool.mint @ SafecrackError::WrongMint,
        constraint = challenger_token.owner == challenger.key() @ SafecrackError::WrongTokenOwner,
    )]
    pub challenger_token: Account<'info, TokenAccount>,
    #[account(address = pool.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AcceptDuel<'info> {
    #[account(mut)]
    pub duel: Account<'info, Duel>,
    #[account(mut, seeds = [DUEL_ESCROW_SEED, duel.key().as_ref()], bump = duel.escrow_bump)]
    pub escrow: Account<'info, TokenAccount>,
    pub opponent: Signer<'info>,
    #[account(
        mut,
        constraint = opponent_token.mint == duel.mint @ SafecrackError::WrongMint,
        constraint = opponent_token.owner == opponent.key() @ SafecrackError::WrongTokenOwner,
    )]
    pub opponent_token: Account<'info, TokenAccount>,
    #[account(address = duel.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct LinkDuelTicket<'info> {
    #[account(mut, has_one = round)]
    pub duel: Account<'info, Duel>,
    pub round: Box<Account<'info, Round>>,
    #[account(
        has_one = round @ SafecrackError::WrongTicket,
        constraint = ticket.owner == player.key() @ SafecrackError::WrongTicket,
    )]
    pub ticket: Account<'info, Ticket>,
    pub player: Signer<'info>,
}

#[derive(Accounts)]
pub struct SettleDuel<'info> {
    #[account(mut, has_one = round, close = rent_payer)]
    pub duel: Account<'info, Duel>,
    pub round: Box<Account<'info, Round>>,
    #[account(mut, seeds = [DUEL_ESCROW_SEED, duel.key().as_ref()], bump = duel.escrow_bump)]
    pub escrow: Account<'info, TokenAccount>,
    /// CHECK: gets the duel's and escrow's rent; must be whoever paid it.
    #[account(mut, address = duel.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = challenger_token.mint == duel.mint @ SafecrackError::WrongMint,
        constraint = challenger_token.owner == duel.challenger @ SafecrackError::WrongTokenOwner,
        constraint = challenger_token.key() == ata(&duel.challenger, &duel.mint) @ SafecrackError::NotAssociatedTokenAccount,
    )]
    pub challenger_token: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = opponent_token.mint == duel.mint @ SafecrackError::WrongMint,
        constraint = opponent_token.owner == duel.opponent @ SafecrackError::WrongTokenOwner,
        constraint = opponent_token.key() == ata(&duel.opponent, &duel.mint) @ SafecrackError::NotAssociatedTokenAccount,
    )]
    pub opponent_token: Account<'info, TokenAccount>,
    #[account(address = duel.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CancelDuel<'info> {
    #[account(mut, close = rent_payer)]
    pub duel: Account<'info, Duel>,
    #[account(mut, seeds = [DUEL_ESCROW_SEED, duel.key().as_ref()], bump = duel.escrow_bump)]
    pub escrow: Account<'info, TokenAccount>,
    /// CHECK: gets the duel's and escrow's rent; must be whoever paid it.
    #[account(mut, address = duel.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = challenger_token.mint == duel.mint @ SafecrackError::WrongMint,
        constraint = challenger_token.owner == duel.challenger @ SafecrackError::WrongTokenOwner,
        constraint = challenger_token.key() == ata(&duel.challenger, &duel.mint) @ SafecrackError::NotAssociatedTokenAccount,
    )]
    pub challenger_token: Account<'info, TokenAccount>,
    #[account(address = duel.mint)]
    pub mint: Account<'info, Mint>,
    /// The challenger, or anyone once the round has locked.
    pub authority: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(tournament_id: u64)]
pub struct CreateTournament<'info> {
    #[account(mut)]
    pub organizer: Signer<'info>,
    #[account(
        init,
        payer = organizer,
        space = 8 + Tournament::INIT_SPACE,
        seeds = [TOURNAMENT_SEED, organizer.key().as_ref(), &tournament_id.to_le_bytes()],
        bump,
    )]
    pub tournament: Account<'info, Tournament>,
    #[account(
        init,
        payer = organizer,
        seeds = [TOURNAMENT_VAULT_SEED, tournament.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = tournament,
    )]
    pub vault: Account<'info, TokenAccount>,
    /// Classic SPL Token mints only, like pools.
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundTournament<'info> {
    #[account(mut)]
    pub tournament: Account<'info, Tournament>,
    #[account(mut, address = tournament.vault)]
    pub vault: Account<'info, TokenAccount>,
    pub funder: Signer<'info>,
    #[account(
        mut,
        constraint = funder_token.mint == tournament.mint @ SafecrackError::WrongMint,
        constraint = funder_token.owner == funder.key() @ SafecrackError::WrongTokenOwner,
    )]
    pub funder_token: Account<'info, TokenAccount>,
    #[account(address = tournament.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct PostTournamentRoot<'info> {
    #[account(mut, has_one = organizer @ SafecrackError::Unauthorized)]
    pub tournament: Account<'info, Tournament>,
    #[account(address = tournament.vault)]
    pub vault: Account<'info, TokenAccount>,
    pub organizer: Signer<'info>,
}

#[derive(Accounts)]
pub struct ClaimPrize<'info> {
    #[account(mut)]
    pub tournament: Account<'info, Tournament>,
    #[account(mut, address = tournament.vault)]
    pub vault: Account<'info, TokenAccount>,
    /// The winner's associated token account; its owner is the wallet in the
    /// merkle leaf.
    #[account(
        mut,
        constraint = wallet_token.mint == tournament.mint @ SafecrackError::WrongMint,
        constraint = wallet_token.key() == ata(&wallet_token.owner, &tournament.mint) @ SafecrackError::NotAssociatedTokenAccount,
    )]
    pub wallet_token: Account<'info, TokenAccount>,
    #[account(
        init,
        payer = payer,
        space = 8 + PrizeReceipt::INIT_SPACE,
        seeds = [PRIZE_RECEIPT_SEED, tournament.key().as_ref(), wallet_token.owner.as_ref()],
        bump,
    )]
    pub receipt: Account<'info, PrizeReceipt>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(address = tournament.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReclaimTournament<'info> {
    #[account(mut, has_one = organizer @ SafecrackError::Unauthorized)]
    pub tournament: Account<'info, Tournament>,
    #[account(mut, address = tournament.vault)]
    pub vault: Account<'info, TokenAccount>,
    /// Gets the leftover prizes and the vault's rent.
    #[account(mut)]
    pub organizer: Signer<'info>,
    #[account(
        mut,
        constraint = organizer_token.mint == tournament.mint @ SafecrackError::WrongMint,
        constraint = organizer_token.owner == organizer.key() @ SafecrackError::WrongTokenOwner,
    )]
    pub organizer_token: Account<'info, TokenAccount>,
    #[account(address = tournament.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub creator: Pubkey,
    pub kind: u8,
    pub mint: Pubkey,
    pub stake: u64,
}

#[event]
pub struct TicketEntered {
    pub pool: Pubkey,
    pub round: Pubkey,
    pub round_id: u64,
    pub owner: Pubkey,
    pub picks: u8,
    pub poster: Pubkey,
}

#[event]
pub struct PriceRecorded {
    pub round: Pubkey,
    pub phase: u8,
    pub feed: u8,
    pub price: i64,
    pub expo: i32,
    pub publish_ts: i64,
}

#[event]
pub struct ManualResolved {
    pub round: Pubkey,
    pub mask: u8,
    pub source_hash: [u8; 32],
}

#[event]
pub struct RoundSettled {
    pub pool: Pubkey,
    pub round: Pubkey,
    pub round_id: u64,
    pub result_mask: u8,
    pub pot: u64,
    pub paid_score: u8,
    pub winners: u32,
    pub share: u64,
    pub carry: u64,
}

#[event]
pub struct RoundVoided {
    pub pool: Pubkey,
    pub round: Pubkey,
    pub round_id: u64,
}

#[event]
pub struct Claimed {
    pub round: Pubkey,
    pub ticket: Pubkey,
    pub owner: Pubkey,
    pub to_owner: u64,
    pub poster: Pubkey,
    pub to_poster: u64,
}

#[event]
pub struct RoundOpened {
    pub pool: Pubkey,
    pub round: Pubkey,
    pub round_id: u64,
    pub prev: u64,
    pub lock_ts: i64,
    pub end_ts: i64,
}

#[event]
pub struct PotFunded {
    pub pool: Pubkey,
    pub funder: Pubkey,
    pub amount: u64,
    /// Pool carry after this funding.
    pub carry: u64,
}

#[event]
pub struct DuelCreated {
    pub duel: Pubkey,
    pub pool: Pubkey,
    pub round: Pubkey,
    pub round_id: u64,
    pub challenger: Pubkey,
    pub opponent: Pubkey,
    pub stake: u64,
}

#[event]
pub struct DuelAccepted {
    pub duel: Pubkey,
    pub opponent: Pubkey,
}

#[event]
pub struct DuelTicketLinked {
    pub duel: Pubkey,
    pub player: Pubkey,
    pub ticket: Pubkey,
    pub picks: u8,
}

#[event]
pub struct DuelSettled {
    pub duel: Pubkey,
    pub round: Pubkey,
    pub voided: bool,
    pub challenger_score: i16,
    pub opponent_score: i16,
    /// Default pubkey on a tie or a voided round.
    pub winner: Pubkey,
    pub to_challenger: u64,
    pub to_opponent: u64,
}

#[event]
pub struct DuelCancelled {
    pub duel: Pubkey,
    pub refunded: u64,
}

#[event]
pub struct TournamentCreated {
    pub tournament: Pubkey,
    pub organizer: Pubkey,
    pub tournament_id: u64,
    pub mint: Pubkey,
    pub start_ts: i64,
    pub end_ts: i64,
    pub claim_deadline: i64,
    pub rules_hash: [u8; 32],
}

#[event]
pub struct TournamentFunded {
    pub tournament: Pubkey,
    pub funder: Pubkey,
    pub amount: u64,
    pub funded: u64,
}

#[event]
pub struct TournamentRootPosted {
    pub tournament: Pubkey,
    pub merkle_root: [u8; 32],
    pub prize_total: u64,
}

#[event]
pub struct TournamentPrizeClaimed {
    pub tournament: Pubkey,
    pub wallet: Pubkey,
    pub amount: u64,
}

#[event]
pub struct TournamentReclaimed {
    pub tournament: Pubkey,
    pub amount: u64,
}
