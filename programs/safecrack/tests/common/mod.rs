#![allow(dead_code)]

use {
    anchor_lang::{
        prelude::{Clock, Pubkey},
        solana_program::{instruction::Instruction, system_program},
        AccountDeserialize, Id, InstructionData, ToAccountMetas,
    },
    litesvm::{types::TransactionResult, LiteSVM},
    safecrack::state::*,
    solana_account::Account,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

pub const USDC: u64 = 1_000_000;
pub const STAKE: u64 = 5 * USDC;
pub const T0: i64 = 1_800_000_000;
pub const FIRST_LOCK: i64 = T0 + 100;
pub const ROUND_SECS: u32 = 900;
pub const WINDOW: u32 = 60;
pub const SOL_FEED_ID: [u8; 32] = [0xef; 32];
pub const BTC_FEED_ID: [u8; 32] = [0xe6; 32];

pub fn token_program() -> Pubkey {
    anchor_spl::token::ID
}

pub fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[owner.as_ref(), token_program().as_ref(), mint.as_ref()],
        &anchor_spl::associated_token::AssociatedToken::id(),
    )
    .0
}

pub fn label(s: &str) -> [u8; LABEL_LEN] {
    let mut out = [0u8; LABEL_LEN];
    out[..s.len()].copy_from_slice(s.as_bytes());
    out
}

pub fn leg(kind: u8, a: u8, b: u8, bps: u16, text: &str) -> Leg {
    Leg {
        kind,
        a,
        b,
        bps,
        label: label(text),
    }
}

/// The SOL/BTC slate from the design: SOL up, BTC up, SOL beats BTC,
/// SOL moves > 0.17%, BTC moves > 0.13%.
pub fn crypto_legs() -> [Leg; LEGS] {
    [
        leg(LEG_UP, 0, 0, 0, "SOL up"),
        leg(LEG_UP, 1, 0, 0, "BTC up"),
        leg(LEG_BEATS, 0, 1, 0, "SOL beats BTC"),
        leg(LEG_MOVES, 0, 0, 17, "SOL moves > 0.17%"),
        leg(LEG_MOVES, 1, 0, 13, "BTC moves > 0.13%"),
    ]
}

pub fn pack_mint(decimals: u8) -> Vec<u8> {
    let mut d = vec![0u8; 82];
    d[44] = decimals;
    d[45] = 1; // is_initialized
    d
}

pub fn pack_token_account(mint: &Pubkey, owner: &Pubkey, amount: u64) -> Vec<u8> {
    let mut d = vec![0u8; 165];
    d[..32].copy_from_slice(mint.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1; // AccountState::Initialized
    d
}

pub struct PythUpdate {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_ts: i64,
    pub level: u8,
}

impl PythUpdate {
    pub fn new(feed_id: [u8; 32], price: i64, publish_ts: i64) -> Self {
        Self {
            feed_id,
            price,
            conf: (price / 10_000) as u64,
            expo: -8,
            publish_ts,
            level: 1,
        }
    }

    pub fn pack(&self) -> Vec<u8> {
        let mut d = vec![0u8; 134];
        d[..8].copy_from_slice(&safecrack::oracle::PRICE_UPDATE_V2_DISCRIMINATOR);
        d[40] = self.level;
        d[41..73].copy_from_slice(&self.feed_id);
        d[73..81].copy_from_slice(&self.price.to_le_bytes());
        d[81..89].copy_from_slice(&self.conf.to_le_bytes());
        d[89..93].copy_from_slice(&self.expo.to_le_bytes());
        d[93..101].copy_from_slice(&self.publish_ts.to_le_bytes());
        d
    }
}

/// Price with 8 decimals, e.g. usd(100.5) = 10_050_000_000.
pub fn usd(v: f64) -> i64 {
    (v * 1e8).round() as i64
}

pub struct Env {
    pub svm: LiteSVM,
    pub payer: Keypair,
    pub creator: Keypair,
    pub resolver: Keypair,
    pub mint: Pubkey,
    pub pool: Pubkey,
    pub vault: Pubkey,
    pub feeds: [Pubkey; 2],
    pub pool_id: u16,
}

pub fn pool_pda(creator: &Pubkey, pool_id: u16) -> Pubkey {
    Pubkey::find_program_address(
        &[POOL_SEED, creator.as_ref(), &pool_id.to_le_bytes()],
        &safecrack::id(),
    )
    .0
}

pub fn vault_pda(pool: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[VAULT_SEED, pool.as_ref()], &safecrack::id()).0
}

pub fn round_pda(pool: &Pubkey, id: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[ROUND_SEED, pool.as_ref(), &id.to_le_bytes()],
        &safecrack::id(),
    )
    .0
}

pub fn ticket_pda(round: &Pubkey, owner: &Pubkey, picks: u8) -> Pubkey {
    Pubkey::find_program_address(
        &[TICKET_SEED, round.as_ref(), owner.as_ref(), &[picks]],
        &safecrack::id(),
    )
    .0
}

pub fn fail_log(res: &TransactionResult) -> String {
    match res {
        Ok(_) => String::new(),
        Err(e) => e.meta.logs.join("\n"),
    }
}

/// Assert the transaction failed and its logs mention `needle`
/// (an Anchor error name like "RoundLocked").
pub fn assert_fails(res: TransactionResult, needle: &str) {
    assert!(
        res.is_err(),
        "expected failure with {needle}, but it succeeded"
    );
    let logs = fail_log(&res);
    assert!(logs.contains(needle), "expected {needle} in logs:\n{logs}");
}

pub fn assert_ok(res: TransactionResult) {
    if res.is_err() {
        panic!("transaction failed:\n{}", fail_log(&res));
    }
}

impl Env {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new().with_transaction_history(0);
        let bytes = include_bytes!(concat!(
            env!("CARGO_TARGET_TMPDIR"),
            "/../deploy/safecrack.so"
        ));
        svm.add_program(safecrack::id(), bytes).unwrap();

        let payer = Keypair::new();
        let creator = Keypair::new();
        let resolver = Keypair::new();
        svm.airdrop(&payer.pubkey(), 100_000_000_000).unwrap();
        svm.airdrop(&creator.pubkey(), 10_000_000_000).unwrap();
        svm.airdrop(&resolver.pubkey(), 1_000_000_000).unwrap();

        let mint = Pubkey::new_unique();
        let feeds = [Pubkey::new_unique(), Pubkey::new_unique()];
        let mut env = Env {
            svm,
            payer,
            creator,
            resolver,
            mint,
            pool: Pubkey::default(),
            vault: Pubkey::default(),
            feeds,
            pool_id: 0,
        };
        env.put(mint, token_program(), pack_mint(6));
        env.set_time(T0);
        env
    }

    pub fn put(&mut self, address: Pubkey, owner: Pubkey, data: Vec<u8>) {
        self.svm
            .set_account(
                address,
                Account {
                    lamports: 1_000_000_000,
                    data,
                    owner,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
    }

    pub fn set_time(&mut self, ts: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp = ts;
        clock.slot += 1;
        self.svm.set_sysvar(&clock);
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    pub fn send(&mut self, ixs: &[Instruction], extra: &[&Keypair]) -> TransactionResult {
        let mut signers: Vec<&Keypair> = vec![&self.payer];
        for k in extra {
            if signers.iter().all(|s| s.pubkey() != k.pubkey()) {
                signers.push(k);
            }
        }
        let blockhash = self.svm.latest_blockhash();
        let msg = Message::new_with_blockhash(ixs, Some(&self.payer.pubkey()), &blockhash);
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &signers).unwrap();
        self.svm.send_transaction(tx)
    }

    pub fn oracle_args(&self, valve_rounds: u8) -> CreatePoolArgs {
        CreatePoolArgs {
            pool_id: self.pool_id,
            kind: POOL_ORACLE,
            stake: STAKE,
            poster_cut_bps: 500,
            round_secs: ROUND_SECS,
            price_window_secs: WINDOW,
            max_conf_bps: 50,
            valve_rounds,
            n_feeds: 2,
            feed_ids: [SOL_FEED_ID, BTC_FEED_ID],
            feed_accounts: self.feeds,
            legs: crypto_legs(),
            resolver: Pubkey::default(),
            first_lock_ts: FIRST_LOCK,
        }
    }

    pub fn manual_args(&self) -> CreatePoolArgs {
        let mut legs = [leg(LEG_MANUAL, 0, 0, 0, "Home team wins"); LEGS];
        for (i, l) in legs.iter_mut().enumerate() {
            l.label = label(&format!("Match {} home win", i + 1));
        }
        CreatePoolArgs {
            pool_id: self.pool_id,
            kind: POOL_MANUAL,
            stake: STAKE,
            poster_cut_bps: 500,
            round_secs: 0,
            price_window_secs: 0,
            max_conf_bps: 0,
            valve_rounds: 0,
            n_feeds: 0,
            feed_ids: [[0; 32]; 2],
            feed_accounts: [Pubkey::default(); 2],
            legs,
            resolver: self.resolver.pubkey(),
            first_lock_ts: 0,
        }
    }

    pub fn create_pool_ix(&self, args: CreatePoolArgs, mint: Pubkey) -> Instruction {
        let pool = pool_pda(&self.creator.pubkey(), args.pool_id);
        Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::CreatePool { args }.data(),
            safecrack::accounts::CreatePool {
                creator: self.creator.pubkey(),
                pool,
                mint,
                vault: vault_pda(&pool),
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    pub fn create_pool(&mut self, args: CreatePoolArgs) {
        let ix = self.create_pool_ix(args, self.mint);
        let creator = self.creator.insecure_clone();
        assert_ok(self.send(&[ix], &[&creator]));
        self.pool = pool_pda(&self.creator.pubkey(), self.pool_id);
        self.vault = vault_pda(&self.pool);
    }

    pub fn open_round_as(
        &mut self,
        id: u64,
        lock: i64,
        end: i64,
        authority: &Keypair,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::OpenRound {
                round_id: id,
                lock_ts: lock,
                end_ts: end,
            }
            .data(),
            safecrack::accounts::OpenRound {
                pool: self.pool,
                round: round_pda(&self.pool, id),
                payer: self.payer.pubkey(),
                authority: authority.pubkey(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[authority])
    }

    pub fn open_round(&mut self, id: u64) -> TransactionResult {
        let payer = self.payer.insecure_clone();
        self.open_round_as(id, 0, 0, &payer)
    }

    /// A funded wallet with 100 play-USDC in its associated token account.
    pub fn user(&mut self) -> (Keypair, Pubkey) {
        let user = Keypair::new();
        let token = self.token_for(&user.pubkey(), 100 * USDC);
        (user, token)
    }

    pub fn enter(
        &mut self,
        round_id: u64,
        user: &Keypair,
        token: Pubkey,
        picks: u8,
        poster: Pubkey,
    ) -> TransactionResult {
        let round = round_pda(&self.pool, round_id);
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::Enter { picks, poster }.data(),
            safecrack::accounts::Enter {
                pool: self.pool,
                round,
                ticket: ticket_pda(&round, &user.pubkey(), picks),
                owner: user.pubkey(),
                payer: self.payer.pubkey(),
                owner_token: token,
                vault: self.vault,
                mint: self.mint,
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[user])
    }

    pub fn set_prices(&mut self, sol: PythUpdate, btc: PythUpdate) {
        let receiver = safecrack::oracle::PYTH_RECEIVER;
        let feeds = self.feeds;
        self.put(feeds[0], receiver, sol.pack());
        self.put(feeds[1], receiver, btc.pack());
    }

    pub fn record_price_with(
        &mut self,
        round_id: u64,
        phase: u8,
        feed0: Pubkey,
        feed1: Option<Pubkey>,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::RecordPrice { phase }.data(),
            safecrack::accounts::RecordPrice {
                pool: self.pool,
                round: round_pda(&self.pool, round_id),
                feed0,
                feed1,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[])
    }

    pub fn record_price(&mut self, round_id: u64, phase: u8) -> TransactionResult {
        let feeds = self.feeds;
        self.record_price_with(round_id, phase, feeds[0], Some(feeds[1]))
    }

    /// Publish SOL/BTC at `ts` and record them as `phase` of `round_id`.
    pub fn price_at(&mut self, round_id: u64, phase: u8, ts: i64, sol: f64, btc: f64) {
        self.set_time(ts);
        self.set_prices(
            PythUpdate::new(SOL_FEED_ID, usd(sol), ts),
            PythUpdate::new(BTC_FEED_ID, usd(btc), ts),
        );
        assert_ok(self.record_price(round_id, phase));
    }

    pub fn settle(&mut self, round_id: u64) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::Settle {}.data(),
            safecrack::accounts::Settle {
                pool: self.pool,
                round: round_pda(&self.pool, round_id),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[])
    }

    pub fn void_round(&mut self, round_id: u64, authority: &Keypair) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::VoidRound {}.data(),
            safecrack::accounts::VoidRound {
                pool: self.pool,
                round: round_pda(&self.pool, round_id),
                authority: authority.pubkey(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[authority])
    }

    pub fn resolve(&mut self, round_id: u64, mask: u8, resolver: &Keypair) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::ResolveManual {
                mask,
                source_hash: [7; 32],
            }
            .data(),
            safecrack::accounts::ResolveManual {
                pool: self.pool,
                round: round_pda(&self.pool, round_id),
                resolver: resolver.pubkey(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[resolver])
    }

    pub fn claim(
        &mut self,
        round_id: u64,
        owner: &Pubkey,
        owner_token: Pubkey,
        picks: u8,
        poster_token: Option<Pubkey>,
    ) -> TransactionResult {
        let round = round_pda(&self.pool, round_id);
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::Claim {}.data(),
            safecrack::accounts::Claim {
                pool: self.pool,
                round,
                ticket: ticket_pda(&round, owner, picks),
                rent_payer: self.payer.pubkey(),
                vault: self.vault,
                mint: self.mint,
                owner_token,
                poster_token,
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[])
    }

    pub fn balance(&self, token: &Pubkey) -> u64 {
        let acc = self.svm.get_account(token).unwrap();
        u64::from_le_bytes(acc.data[64..72].try_into().unwrap())
    }

    pub fn pool_state(&self) -> Pool {
        let acc = self.svm.get_account(&self.pool).unwrap();
        Pool::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    pub fn round_state(&self, id: u64) -> Round {
        let acc = self.svm.get_account(&round_pda(&self.pool, id)).unwrap();
        Round::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    pub fn lock_of(id: u64) -> i64 {
        FIRST_LOCK + id as i64 * ROUND_SECS as i64
    }
}

pub fn duel_pda(round: &Pubkey, challenger: &Pubkey, id: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[
            DUEL_SEED,
            round.as_ref(),
            challenger.as_ref(),
            &id.to_le_bytes(),
        ],
        &safecrack::id(),
    )
    .0
}

pub fn escrow_pda(duel: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[DUEL_ESCROW_SEED, duel.as_ref()], &safecrack::id()).0
}

pub fn tournament_pda(organizer: &Pubkey, id: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[TOURNAMENT_SEED, organizer.as_ref(), &id.to_le_bytes()],
        &safecrack::id(),
    )
    .0
}

pub fn tournament_vault_pda(tournament: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[TOURNAMENT_VAULT_SEED, tournament.as_ref()],
        &safecrack::id(),
    )
    .0
}

pub fn receipt_pda(tournament: &Pubkey, wallet: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[PRIZE_RECEIPT_SEED, tournament.as_ref(), wallet.as_ref()],
        &safecrack::id(),
    )
    .0
}

/// A joined duel's accounts, for the duel helpers.
#[derive(Clone)]
pub struct DuelKeys {
    pub duel: Pubkey,
    pub round_id: u64,
    pub challenger: Pubkey,
    pub challenger_token: Pubkey,
}

impl Env {
    /// A wallet with SOL, for instructions where the signer also pays rent.
    pub fn funded_signer(&mut self) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap();
        k
    }

    pub fn user_with(&mut self, amount: u64) -> (Keypair, Pubkey) {
        let user = Keypair::new();
        let token = self.token_for(&user.pubkey(), amount);
        (user, token)
    }

    /// The owner's associated token account, holding `amount`.
    pub fn token_for(&mut self, owner: &Pubkey, amount: u64) -> Pubkey {
        let token = ata(owner, &self.mint);
        let data = pack_token_account(&self.mint, owner, amount);
        self.put(token, token_program(), data);
        token
    }

    /// A second token account the owner holds, not at the associated address.
    pub fn stray_token_for(&mut self, owner: &Pubkey, amount: u64) -> Pubkey {
        let token = Pubkey::new_unique();
        let data = pack_token_account(&self.mint, owner, amount);
        self.put(token, token_program(), data);
        token
    }

    pub fn exists(&self, key: &Pubkey) -> bool {
        self.svm
            .get_account(key)
            .is_some_and(|a| a.lamports > 0 && a.owner != system_program::ID)
    }

    pub fn lamports(&self, key: &Pubkey) -> u64 {
        self.svm.get_account(key).map_or(0, |a| a.lamports)
    }

    pub fn fund_pot(&mut self, funder: &Keypair, token: Pubkey, amount: u64) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::FundPot { amount }.data(),
            safecrack::accounts::FundPot {
                pool: self.pool,
                funder: funder.pubkey(),
                funder_token: token,
                vault: self.vault,
                mint: self.mint,
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[funder])
    }

    pub fn create_duel(
        &mut self,
        round_id: u64,
        challenger: &Keypair,
        token: Pubkey,
        duel_id: u64,
        stake: u64,
        opponent: Pubkey,
    ) -> (DuelKeys, TransactionResult) {
        let round = round_pda(&self.pool, round_id);
        let duel = duel_pda(&round, &challenger.pubkey(), duel_id);
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::CreateDuel {
                duel_id,
                stake,
                opponent,
            }
            .data(),
            safecrack::accounts::CreateDuel {
                pool: self.pool,
                round,
                duel,
                escrow: escrow_pda(&duel),
                challenger: challenger.pubkey(),
                payer: self.payer.pubkey(),
                challenger_token: token,
                mint: self.mint,
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        let res = self.send(&[ix], &[challenger]);
        let keys = DuelKeys {
            duel,
            round_id,
            challenger: challenger.pubkey(),
            challenger_token: token,
        };
        (keys, res)
    }

    pub fn accept_duel(
        &mut self,
        d: &DuelKeys,
        opponent: &Keypair,
        token: Pubkey,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::AcceptDuel {}.data(),
            safecrack::accounts::AcceptDuel {
                duel: d.duel,
                escrow: escrow_pda(&d.duel),
                opponent: opponent.pubkey(),
                opponent_token: token,
                mint: self.mint,
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[opponent])
    }

    pub fn link_ticket(
        &mut self,
        d: &DuelKeys,
        player: &Keypair,
        ticket_owner: &Pubkey,
        picks: u8,
    ) -> TransactionResult {
        let round = round_pda(&self.pool, d.round_id);
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::LinkDuelTicket {}.data(),
            safecrack::accounts::LinkDuelTicket {
                duel: d.duel,
                round,
                ticket: ticket_pda(&round, ticket_owner, picks),
                player: player.pubkey(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[player])
    }

    pub fn settle_duel(&mut self, d: &DuelKeys, opponent_token: Pubkey) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::SettleDuel {}.data(),
            safecrack::accounts::SettleDuel {
                duel: d.duel,
                round: round_pda(&self.pool, d.round_id),
                escrow: escrow_pda(&d.duel),
                rent_payer: self.payer.pubkey(),
                challenger_token: d.challenger_token,
                opponent_token,
                mint: self.mint,
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[])
    }

    pub fn cancel_duel(&mut self, d: &DuelKeys, authority: &Keypair) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::CancelDuel {}.data(),
            safecrack::accounts::CancelDuel {
                duel: d.duel,
                escrow: escrow_pda(&d.duel),
                rent_payer: self.payer.pubkey(),
                challenger_token: d.challenger_token,
                mint: self.mint,
                authority: authority.pubkey(),
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[authority])
    }

    pub fn duel_state(&self, duel: &Pubkey) -> Duel {
        let acc = self.svm.get_account(duel).unwrap();
        Duel::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    pub fn create_tournament(
        &mut self,
        organizer: &Keypair,
        id: u64,
        start_ts: i64,
        end_ts: i64,
        claim_deadline: i64,
    ) -> TransactionResult {
        let tournament = tournament_pda(&organizer.pubkey(), id);
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::CreateTournament {
                tournament_id: id,
                start_ts,
                end_ts,
                claim_deadline,
                rules_hash: [9; 32],
            }
            .data(),
            safecrack::accounts::CreateTournament {
                organizer: organizer.pubkey(),
                tournament,
                vault: tournament_vault_pda(&tournament),
                mint: self.mint,
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[organizer])
    }

    pub fn fund_tournament(
        &mut self,
        tournament: Pubkey,
        funder: &Keypair,
        token: Pubkey,
        amount: u64,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::FundTournament { amount }.data(),
            safecrack::accounts::FundTournament {
                tournament,
                vault: tournament_vault_pda(&tournament),
                funder: funder.pubkey(),
                funder_token: token,
                mint: self.mint,
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[funder])
    }

    pub fn post_root(
        &mut self,
        tournament: Pubkey,
        organizer: &Keypair,
        root: [u8; 32],
        total: u64,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::PostTournamentRoot {
                merkle_root: root,
                prize_total: total,
            }
            .data(),
            safecrack::accounts::PostTournamentRoot {
                tournament,
                vault: tournament_vault_pda(&tournament),
                organizer: organizer.pubkey(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[organizer])
    }

    pub fn claim_prize(
        &mut self,
        tournament: Pubkey,
        wallet: &Pubkey,
        wallet_token: Pubkey,
        amount: u64,
        proof: Vec<[u8; 32]>,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::ClaimPrize { amount, proof }.data(),
            safecrack::accounts::ClaimPrize {
                tournament,
                vault: tournament_vault_pda(&tournament),
                wallet_token,
                receipt: receipt_pda(&tournament, wallet),
                payer: self.payer.pubkey(),
                mint: self.mint,
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[])
    }

    pub fn reclaim(
        &mut self,
        tournament: Pubkey,
        organizer: &Keypair,
        token: Pubkey,
    ) -> TransactionResult {
        let ix = Instruction::new_with_bytes(
            safecrack::id(),
            &safecrack::instruction::ReclaimTournament {}.data(),
            safecrack::accounts::ReclaimTournament {
                tournament,
                vault: tournament_vault_pda(&tournament),
                organizer: organizer.pubkey(),
                organizer_token: token,
                mint: self.mint,
                token_program: token_program(),
            }
            .to_account_metas(None),
        );
        self.send(&[ix], &[organizer])
    }

    pub fn tournament_state(&self, key: &Pubkey) -> Tournament {
        let acc = self.svm.get_account(key).unwrap();
        Tournament::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    /// Record start and end prices for an oracle round and settle it.
    /// SOL/BTC start at 100 / 50_000 and end at the given prices.
    pub fn finish_round(&mut self, round_id: u64, sol_end: f64, btc_end: f64) {
        let lock = Env::lock_of(round_id);
        self.price_at(round_id, 0, lock + 5, 100.0, 50_000.0);
        self.price_at(round_id, 1, lock + ROUND_SECS as i64 + 5, sol_end, btc_end);
        assert_ok(self.settle(round_id));
    }
}

/// Standard base64, enough to read `Program data:` event logs.
pub fn base64_decode(s: &str) -> Vec<u8> {
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::new();
    let (mut buf, mut bits) = (0u32, 0);
    for c in s.bytes().filter(|c| *c != b'=') {
        let v = ABC.iter().position(|x| *x == c).expect("base64") as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    out
}

/// Anchor events in a transaction's logs, as (discriminator, data) pairs.
pub fn events(res: &TransactionResult) -> Vec<([u8; 8], Vec<u8>)> {
    let logs = match res {
        Ok(meta) => &meta.logs,
        Err(e) => &e.meta.logs,
    };
    logs.iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .map(base64_decode)
        .filter(|d| d.len() >= 8)
        .map(|d| (d[..8].try_into().unwrap(), d[8..].to_vec()))
        .collect()
}

/// Decode the first event of type `E` in a transaction's logs.
pub fn event<E: anchor_lang::Event + anchor_lang::AnchorDeserialize>(
    res: &TransactionResult,
) -> Option<E> {
    events(res)
        .into_iter()
        .find(|(disc, _)| disc[..] == *E::DISCRIMINATOR)
        .map(|(_, data)| E::deserialize(&mut data.as_slice()).unwrap())
}
