# Devnet account fixtures

Raw account data copied from devnet on 2026-12-04 with the program at
`67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n` (the build before chain-v2).
`tests/compat.rs` reads them with the new program to prove the layouts did not move.

| File | Account | Address |
|---|---|---|
| `pool.bin` | crypto pool 2 (Pool) | `4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns` |
| `vault.bin` | its token vault | `2SopYTn3qTv6ErLozifjGWdKVBaDYFEPiqSFaCMtMWh1` |
| `mint.bin` | play-USDC mint | `4m6RasYPotduEiQqBZAgcrVuSNtCFmPCXfkHSXZv2grg` |
| `round_settled.bin` | round 64 of pool 2 (Round, settled) | `DkhQvBEokEFrwDaMXf3cUjegincbP36Dnmioe7Wn2BFx` |
| `round_open.bin` | round 67 of pool 2 (Round, open) | `3RzpTXkrEkXSdKGvjWxNcxE6wuyoiVDk9x5qXtntNZXw` |
| `ticket.bin` | an unpaid Ticket | `5cCM44SYYBry5dNkaRERkY1D7xACH7u6oeAYR91mkBoo` |
