//! Reads Pyth `PriceUpdateV2` accounts by hand (layout checked against the
//! live devnet SOL/USD account on 2026-12-03), so the program does not depend
//! on the receiver crate's Anchor version.

use anchor_lang::prelude::*;

use crate::error::SafecrackError;
use crate::state::PricePoint;

/// Pyth Solana receiver program: rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ
pub const PYTH_RECEIVER: Pubkey = Pubkey::new_from_array([
    12, 183, 250, 187, 82, 247, 166, 72, 187, 91, 49, 125, 154, 1, 139, 144, 87, 203, 2, 71, 116,
    250, 254, 1, 230, 196, 223, 152, 204, 56, 88, 129,
]);

/// sha256("account:PriceUpdateV2")[..8]
pub const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];

/// `VerificationLevel::Full` is a one-byte variant at offset 40, so the
/// message fields that follow sit at fixed offsets.
const LEVEL_OFFSET: usize = 40;
const LEVEL_FULL: u8 = 1;
const FEED_ID: usize = 41;
const PRICE: usize = 73;
const CONF: usize = 81;
const EXPO: usize = 89;
const PUBLISH_TIME: usize = 93;
const MIN_LEN: usize = 101;

fn bytes8(data: &[u8], at: usize) -> [u8; 8] {
    let mut out = [0u8; 8];
    out.copy_from_slice(&data[at..at + 8]);
    out
}

pub fn read(account: &AccountInfo, feed_id: &[u8; 32], max_conf_bps: u16) -> Result<PricePoint> {
    require_keys_eq!(
        *account.owner,
        PYTH_RECEIVER,
        SafecrackError::BadOracleOwner
    );
    let data = account.try_borrow_data()?;
    parse(&data, feed_id, max_conf_bps)
}

pub fn parse(data: &[u8], feed_id: &[u8; 32], max_conf_bps: u16) -> Result<PricePoint> {
    require!(data.len() >= MIN_LEN, SafecrackError::BadOracleData);
    require!(
        data[..8] == PRICE_UPDATE_V2_DISCRIMINATOR,
        SafecrackError::BadOracleData
    );
    require!(
        data[LEVEL_OFFSET] == LEVEL_FULL,
        SafecrackError::OracleNotFullyVerified
    );
    require!(
        &data[FEED_ID..FEED_ID + 32] == feed_id,
        SafecrackError::WrongFeedId
    );

    let price = i64::from_le_bytes(bytes8(data, PRICE));
    let conf = u64::from_le_bytes(bytes8(data, CONF));
    let mut expo_bytes = [0u8; 4];
    expo_bytes.copy_from_slice(&data[EXPO..EXPO + 4]);
    let expo = i32::from_le_bytes(expo_bytes);
    let publish_ts = i64::from_le_bytes(bytes8(data, PUBLISH_TIME));

    require!(price > 0, SafecrackError::BadPrice);
    require!(publish_ts > 0, SafecrackError::BadOracleData);
    require!(
        (conf as u128) * 10_000 <= (max_conf_bps as u128) * (price as u128),
        SafecrackError::ConfidenceTooWide
    );
    Ok(PricePoint {
        price,
        expo,
        publish_ts,
    })
}
