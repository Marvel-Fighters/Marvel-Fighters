# Security Specification — Marvel Fighters (Serverless Firebase Accounts & Admin)

## 1. Data Invariants
1. **Unique Fighter Names**: Every `/player_accounts/{nameKey}` document ID equals its normalized lowercase `nameKey` (`^[a-z0-9_\-]{2,24}$`). Firestore `create` rules reject collisions atomically.
2. **Zero PII in Public Account Docs**: `player_accounts` holds only nickname, normalized key, coin grant state, and server timestamps—never emails, phone numbers, addresses, or passwords.
3. **Strict Admin Gate**: Only a Firebase-authenticated Google user with `email_verified == true` and either the bootstrapped owner email (`thiagonil577@gmail.com`) or an existing `/admins/{uid}` document can list all accounts, update coin grants, or delete accounts.
4. **No Self-Coin Minting**: Non-admin account creation caps `coins <= 5000`, `grantSeq == 0`, `lastGrantAmount == 0`, and `lastGrantMode == 'none'`. Non-admins cannot update any document in `player_accounts`.
5. **Strict Schema & Timestamps**: All writes pass `isValidPlayerAccount(incoming())` enforcing `hasAll`/`hasOnly` keys, exact types, bounded sizes, and `request.time` server timestamps. `nameKey` and `createdAt` are immutable after creation.

## 2. Dirty Dozen Payloads (Must Return `PERMISSION_DENIED`)
1. **Duplicate Name Hijack**: Non-admin calls `create` on `/player_accounts/admin` when it already exists.
2. **Self-Coin Inflation on Create**: Non-admin creates `/player_accounts/cheater` with `coins: 9999999`.
3. **Fake Initial Grant**: Non-admin creates `/player_accounts/cheater2` with `grantSeq: 5, lastGrantMode: 'add', lastGrantAmount: 50000`.
4. **Shadow Field Injection**: Non-admin creates `/player_accounts/ghost` with extra field `isAdmin: true`.
5. **Non-Admin Coin Update**: Non-admin calls `update` on `/player_accounts/hero` changing `coins` and `grantSeq`.
6. **Non-Admin Account Scraping**: Non-admin calls `list` on `/player_accounts`.
7. **Non-Admin Account Deletion**: Non-admin calls `delete` on `/player_accounts/hero`.
8. **Admin Email Spoof (Unverified)**: Caller with `email: 'thiagonil577@gmail.com'` and `email_verified: false` calls `list` on `/player_accounts`.
9. **Self-Assigned Admin Record**: Attacker calls `create` on `/admins/{attackerUid}`.
10. **ID Poisoning**: Caller creates `/player_accounts/` + `"a".repeat(200)` or ID with special characters.
11. **Value Poisoning on Update**: Even an admin calls `update` on `/player_accounts/hero` with `coins: "infinite"` or negative `coins: -5`.
12. **Client Timestamp Tampering / Immutable Field Drift**: Create with past `createdAt` timestamp, or update changing `nameKey` or skipping `grantSeq` increment.

## 3. Global PvP Matchmaking Queue (`/matchmaking_queue/{ticketId}`)
- Stores transient pairing tickets (`ticketId`, `mode`, `status`, `roomCode`, `stage`, `hostName`, `hostChars`, `guestName`, `guestChars`, `p1Relay`, `p2Relay`, `createdAt`, `updatedAt`). No PII/emails.
- `list` is restricted to `status == 'waiting' && mode in ['1v1', '2v2']`.
- `create` forces `status == 'waiting'`, empty `guestName`/`guestChars`, `p1Relay == 0`, `p2Relay == 0`, and `request.time` timestamps.
- `update` allows only: (a) admin, (b) atomic pairing `waiting -> matched` preserving host fields, (c) relay swap `matched -> matched` modifying only `p1Relay`/`p2Relay`/`updatedAt`, or (d) terminal `closed` transition.
- `delete` is admin-only.

