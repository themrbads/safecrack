use anchor_lang::prelude::*;

#[error_code]
pub enum SafecrackError {
    #[msg("Pool settings are out of range")]
    BadPoolConfig,
    #[msg("A leg is not valid for this pool")]
    BadLeg,
    #[msg("Round id is below the pool's next round")]
    RoundIdTooLow,
    #[msg("Round can only be opened shortly before it locks")]
    RoundTooFarAhead,
    #[msg("Round lock time has already passed")]
    RoundAlreadyLocked,
    #[msg("Lock and end times are not valid")]
    BadTimes,
    #[msg("Only the pool's resolver can do this")]
    Unauthorized,
    #[msg("Round is not open")]
    RoundNotOpen,
    #[msg("Round is locked; no more tickets")]
    RoundLocked,
    #[msg("Picks must be a 5-bit value")]
    BadPicks,
    #[msg("Token account has the wrong mint")]
    WrongMint,
    #[msg("Token account belongs to someone else")]
    WrongTokenOwner,
    #[msg("This pool is not settled by prices")]
    NotOraclePool,
    #[msg("This pool is not resolved by hand")]
    NotManualPool,
    #[msg("Phase must be 0 (start) or 1 (end)")]
    BadPhase,
    #[msg("Price account does not match the pool")]
    WrongFeedAccount,
    #[msg("Second price account is missing")]
    MissingFeed,
    #[msg("Price account is not owned by the Pyth receiver")]
    BadOracleOwner,
    #[msg("Price account data is not a PriceUpdateV2")]
    BadOracleData,
    #[msg("Price update is only partially verified")]
    OracleNotFullyVerified,
    #[msg("Price account is for a different feed")]
    WrongFeedId,
    #[msg("Price must be positive")]
    BadPrice,
    #[msg("Price confidence interval is too wide")]
    ConfidenceTooWide,
    #[msg("Exponent is outside the supported range")]
    BadExponent,
    #[msg("No price was published inside the round's window yet")]
    NoValidPrice,
    #[msg("Round has not ended yet")]
    RoundNotEnded,
    #[msg("Prices for this round are not all recorded")]
    PricesMissing,
    #[msg("The round has no result yet")]
    NoResult,
    #[msg("Result is already set")]
    ResultAlreadySet,
    #[msg("The round before this one must be settled or voided first")]
    PreviousRoundOpen,
    #[msg("Round cannot be voided yet")]
    CannotVoidYet,
    #[msg("Round is not finished")]
    RoundNotFinished,
    #[msg("Poster token account is required for a tail's win")]
    PosterAccountMissing,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    // New variants go below this line only: codes are positional (6000 + index).
    #[msg("Amount must be above zero")]
    ZeroAmount,
    #[msg("Duel is not waiting for an opponent")]
    DuelNotOpen,
    #[msg("Duel has not been accepted")]
    DuelNotAccepted,
    #[msg("This duel was offered to someone else")]
    NotInvited,
    #[msg("You cannot duel yourself")]
    SelfDuel,
    #[msg("Only the two players can do this")]
    NotDuelPlayer,
    #[msg("Ticket is for another round or owner")]
    WrongTicket,
    #[msg("Only the challenger can cancel before the round locks")]
    CannotCancelYet,
    #[msg("Tournament times are not valid")]
    BadTournamentTimes,
    #[msg("The tournament window has not ended")]
    TournamentNotEnded,
    #[msg("Prizes are already posted")]
    RootAlreadyPosted,
    #[msg("Prizes are not posted yet")]
    NoRoot,
    #[msg("Prize total is more than the vault holds")]
    PrizeTooLarge,
    #[msg("Merkle proof does not match")]
    BadProof,
    #[msg("The claim period is over")]
    ClaimsClosed,
    #[msg("The claim period is still running")]
    ClaimsStillOpen,
    #[msg("Prizes were already taken back")]
    AlreadyReclaimed,
    #[msg("Less than the minimum claim window is left before the deadline")]
    ClaimWindowTooShort,
    #[msg("This side of the duel has already linked a ticket")]
    AlreadyLinked,
    #[msg("Payouts go only to the owner's associated token account")]
    NotAssociatedTokenAccount,
    #[msg("The pot would grow past its cap")]
    PotTooLarge,
    #[msg("Duel stake is below the minimum of one whole token")]
    StakeTooSmall,
}
