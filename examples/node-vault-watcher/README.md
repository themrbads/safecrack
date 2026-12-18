# Vault watcher

Prints the pot and countdown of the open Safecrack vault every 10 seconds.

```
SAFECRACK_URL=https://your-safecrack-site SAFECRACK_KEY=sk_test_... node watch.mjs
```

Needs Node 20 or newer and nothing else. `SAFECRACK_URL` is the address of the Safecrack site you use (a local
dev Worker works too). The key is optional: the vault data it prints is the same public data the
embeddable widget shows. Keep real keys on a server, never in a web page.
