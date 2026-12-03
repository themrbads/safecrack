//! Pure round math, kept free of accounts so it can be unit tested on the host.

use anchor_lang::prelude::*;

use crate::error::SafecrackError;
use crate::state::*;

/// Price in units of 1e-12, so feeds with different exponents compare exactly.
pub fn scaled(p: &PricePoint) -> Result<i128> {
    let shift = p.expo.checked_add(12).ok_or(SafecrackError::BadExponent)?;
    require!((0..=24).contains(&shift), SafecrackError::BadExponent);
    (p.price as i128)
        .checked_mul(10i128.pow(shift as u32))
        .ok_or_else(|| error!(SafecrackError::MathOverflow))
}

pub fn leg_result(
    leg: &Leg,
    start: &[PricePoint; MAX_FEEDS],
    end: &[PricePoint; MAX_FEEDS],
) -> Result<bool> {
    let a = leg.a as usize;
    let (sa, ea) = (scaled(&start[a])?, scaled(&end[a])?);
    match leg.kind {
        LEG_UP => Ok(ea > sa),
        LEG_BEATS => {
            let b = leg.b as usize;
            let (sb, eb) = (scaled(&start[b])?, scaled(&end[b])?);
            // (ea - sa) / sa > (eb - sb) / sb, cross-multiplied (sa, sb > 0)
            let left = (ea - sa)
                .checked_mul(sb)
                .ok_or(SafecrackError::MathOverflow)?;
            let right = (eb - sb)
                .checked_mul(sa)
                .ok_or(SafecrackError::MathOverflow)?;
            Ok(left > right)
        }
        LEG_MOVES => {
            let moved = (ea - sa)
                .abs()
                .checked_mul(10_000)
                .ok_or(SafecrackError::MathOverflow)?;
            let limit = (leg.bps as i128)
                .checked_mul(sa)
                .ok_or(SafecrackError::MathOverflow)?;
            Ok(moved > limit)
        }
        _ => err!(SafecrackError::BadLeg),
    }
}

pub fn result_mask(
    legs: &[Leg; LEGS],
    start: &[PricePoint; MAX_FEEDS],
    end: &[PricePoint; MAX_FEEDS],
) -> Result<u8> {
    let mut mask = 0u8;
    for (i, leg) in legs.iter().enumerate() {
        if leg_result(leg, start, end)? {
            mask |= 1 << i;
        }
    }
    Ok(mask)
}

/// Number of legs a ticket got right.
pub fn score(picks: u8, mask: u8) -> u8 {
    LEGS as u8 - ((picks ^ mask) & ALL_LEGS_MASK).count_ones() as u8
}

/// Best score below a full house, and how many tickets reached it.
pub fn best_score(pick_counts: &[u32; 32], mask: u8) -> (u8, u32) {
    for s in (0..LEGS as u8).rev() {
        let count: u32 = (0u8..32)
            .filter(|p| score(*p, mask) == s)
            .map(|p| pick_counts[p as usize])
            .sum();
        if count > 0 {
            return (s, count);
        }
    }
    (NO_SCORE, 0)
}

/// Equal share per winning ticket; the rounding dust stays in the pool.
pub fn split(pot: u64, winners: u32) -> (u64, u64) {
    if winners == 0 {
        return (0, pot);
    }
    let share = pot / winners as u64;
    (share, pot - share * winners as u64)
}

pub fn poster_cut(share: u64, cut_bps: u16) -> u64 {
    ((share as u128 * cut_bps as u128) / 10_000) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pp(price: i64) -> PricePoint {
        PricePoint {
            price,
            expo: -8,
            publish_ts: 1,
        }
    }

    fn leg(kind: u8, a: u8, b: u8, bps: u16) -> Leg {
        Leg {
            kind,
            a,
            b,
            bps,
            label: [0; LABEL_LEN],
        }
    }

    #[test]
    fn up_is_strict() {
        let s = [pp(100), pp(100)];
        assert!(!leg_result(&leg(LEG_UP, 0, 0, 0), &s, &[pp(100), pp(100)]).unwrap());
        assert!(leg_result(&leg(LEG_UP, 0, 0, 0), &s, &[pp(101), pp(100)]).unwrap());
    }

    #[test]
    fn beats_compares_percent_change() {
        // SOL 100 -> 101 (+1%), BTC 50_000 -> 50_400 (+0.8%)
        let s = [pp(100_0000_0000), pp(50_000_0000_0000)];
        let e = [pp(101_0000_0000), pp(50_400_0000_0000)];
        assert!(leg_result(&leg(LEG_BEATS, 0, 1, 0), &s, &e).unwrap());
        assert!(!leg_result(&leg(LEG_BEATS, 1, 0, 0), &s, &e).unwrap());
    }

    #[test]
    fn moves_uses_absolute_change() {
        let s = [pp(100_000), pp(1)];
        // 17 bps threshold: a 0.18% drop counts, a 0.17% move does not
        assert!(leg_result(&leg(LEG_MOVES, 0, 0, 17), &s, &[pp(99_820), pp(1)]).unwrap());
        assert!(!leg_result(&leg(LEG_MOVES, 0, 0, 17), &s, &[pp(100_170), pp(1)]).unwrap());
    }

    #[test]
    fn different_exponents_compare_exactly() {
        let a = PricePoint {
            price: 15,
            expo: -1,
            publish_ts: 1,
        };
        let b = PricePoint {
            price: 150,
            expo: -2,
            publish_ts: 1,
        };
        assert_eq!(scaled(&a).unwrap(), scaled(&b).unwrap());
    }

    #[test]
    fn scores_and_valve() {
        assert_eq!(score(0b10110, 0b10110), 5);
        assert_eq!(score(0b10111, 0b10110), 4);
        let mut counts = [0u32; 32];
        counts[0b00110] = 2; // 4 right vs mask 0b10110
        counts[0b01001] = 3; // 0 right
        assert_eq!(best_score(&counts, 0b10110), (4, 2));
    }

    #[test]
    fn split_keeps_dust() {
        assert_eq!(split(100, 3), (33, 1));
        assert_eq!(split(100, 0), (0, 100));
        assert_eq!(poster_cut(15_000_000, 500), 750_000);
    }
}
