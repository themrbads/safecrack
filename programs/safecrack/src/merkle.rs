//! Merkle proofs for tournament prizes. Leaves and inner nodes carry different
//! prefixes so a node can never pass as a leaf, and each pair is hashed in
//! sorted order so a proof is just the list of sibling hashes.
//! ops/merkle.mjs builds the same tree off-chain.

use anchor_lang::prelude::Pubkey;
use solana_sha256_hasher::hashv;

const LEAF: &[u8] = &[0];
const NODE: &[u8] = &[1];

/// sha256(0x00 || tournament || wallet || amount as u64 little-endian)
pub fn leaf(tournament: &Pubkey, wallet: &Pubkey, amount: u64) -> [u8; 32] {
    hashv(&[
        LEAF,
        tournament.as_ref(),
        wallet.as_ref(),
        &amount.to_le_bytes(),
    ])
    .to_bytes()
}

/// sha256(0x01 || smaller || larger)
pub fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    hashv(&[NODE, lo, hi]).to_bytes()
}

pub fn verify(proof: &[[u8; 32]], root: &[u8; 32], leaf: [u8; 32]) -> bool {
    proof.iter().fold(leaf, |acc, sibling| node(&acc, sibling)) == *root
}

/// Root and per-leaf proofs, for tests. An odd node is carried up unchanged.
pub fn build(leaves: &[[u8; 32]]) -> ([u8; 32], Vec<Vec<[u8; 32]>>) {
    assert!(!leaves.is_empty());
    let mut proofs = vec![Vec::new(); leaves.len()];
    // Which leaves sit under each node of the current level.
    let mut level: Vec<([u8; 32], Vec<usize>)> = leaves
        .iter()
        .enumerate()
        .map(|(i, l)| (*l, vec![i]))
        .collect();
    while level.len() > 1 {
        let mut next = Vec::with_capacity(level.len().div_ceil(2));
        for pair in level.chunks(2) {
            if let [(a, under_a), (b, under_b)] = pair {
                for i in under_a {
                    proofs[*i].push(*b);
                }
                for i in under_b {
                    proofs[*i].push(*a);
                }
                let under = under_a.iter().chain(under_b).copied().collect();
                next.push((node(a, b), under));
            } else {
                next.push(pair[0].clone());
            }
        }
        level = next;
    }
    (level[0].0, proofs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_proof_verifies_and_tampering_fails() {
        let t = Pubkey::new_unique();
        for n in 1..=9usize {
            let wallets: Vec<Pubkey> = (0..n).map(|_| Pubkey::new_unique()).collect();
            let leaves: Vec<[u8; 32]> = wallets
                .iter()
                .enumerate()
                .map(|(i, w)| leaf(&t, w, 1_000 + i as u64))
                .collect();
            let (root, proofs) = build(&leaves);
            for (i, w) in wallets.iter().enumerate() {
                assert!(verify(&proofs[i], &root, leaves[i]));
                assert!(!verify(&proofs[i], &root, leaf(&t, w, 1_001 + i as u64)));
                assert!(!verify(
                    &proofs[i],
                    &root,
                    leaf(&Pubkey::new_unique(), w, 1_000 + i as u64)
                ));
            }
        }
    }

    #[test]
    fn a_node_is_not_a_leaf() {
        let t = Pubkey::new_unique();
        let leaves: Vec<[u8; 32]> = (0..4).map(|i| leaf(&t, &Pubkey::new_unique(), i)).collect();
        let (root, _) = build(&leaves);
        let inner = node(&leaves[0], &leaves[1]);
        let sibling = node(&leaves[2], &leaves[3]);
        // The inner node verifies as a node, but no leaf hash can equal it
        // because leaves are hashed with a different prefix.
        assert!(verify(&[sibling], &root, inner));
        assert_ne!(inner, leaves[0]);
    }

    /// Same inputs as ops/merkle.mjs gives, so the off-chain builder and
    /// the program agree byte for byte.
    #[test]
    fn matches_the_javascript_builder() {
        let t = Pubkey::new_from_array([1; 32]);
        let leaves: Vec<[u8; 32]> = [2u8, 3, 4]
            .iter()
            .enumerate()
            .map(|(i, b)| leaf(&t, &Pubkey::new_from_array([*b; 32]), 5 + i as u64))
            .collect();
        let hex = |h: &[u8; 32]| h.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(
            hex(&leaves[0]),
            "3a4448ca4db88a01917052854ea85379628e4f85daa429ea5e4ec6e9092dc9cf"
        );
        assert_eq!(
            hex(&build(&leaves).0),
            "7fbf763c934f9fbdb1cbae0a7997c9dc7690d76394f452b39dedf6dc726cb419"
        );
    }
}
