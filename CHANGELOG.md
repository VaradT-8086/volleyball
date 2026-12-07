# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/). Each version is one development phase from [docs/workflow.md](docs/workflow.md); earlier versions are tagged in Git (`v0.0-foundation` to `v0.9-rc`).

## [1.0.0] - 2026-12-07

P7: release for local and LAN play.

### Added
- README rewritten for first-time readers: screenshots, features, how to play, running locally and on two computers, project structure, architecture diagram, anti-cheat summary, tests and known limits.
- MIT `LICENSE`, this changelog, and cropped screenshots in `docs/screenshots/`.
- `LOG_LEVEL` and a local replica-set URI example in `.env.example`.

### Changed
- `package.json`: version 1.0.0, Node.js 26 or newer (`engines`), license and keywords.

### Deferred
- Online deployment. The checklist for later is in docs/workflow.md, section 7 (P7).

## [0.9.0] - 2026-12-07

P6: anti-cheat hardening and QA (tag `v0.9-rc`).

### Added
- Strict schemas for every client event. Unknown events, extra fields and extra arguments (ack callbacks included) are rejected with `invalid_message` and count as a strike; 10 strikes remove the socket.
- Per-socket rate limits (token buckets): 60 inputs and 10 other events per second. A sustained flood (`rate_limited`) removes the socket.
- Removal for breaking the rules is an immediate forfeit with reason `kicked`, and it is saved.
- `input.seq` must increase; replays are dropped. The count restarts on rejoin and on every new match.
- Origin check on the Socket.IO handshake, with `ALLOWED_ORIGINS` for LAN testing.
- Pause budget: at most 3 pauses and 60 s of pause per player per match. Both players away always pauses.
- Rally limits: at most 6 touches per side before the ball crosses the net, and at most 12 s on one side (faults `touches` and `held`).
- `test/cheating.test.js` and `npm run test:cheating`.

### Security
- Handler audit recorded: no handler reads a side, position, score, winner, time or stats from a client message.
- Known limit recorded: the per-username login lockout.

## [0.5.5] - 2026-12-07

P5.5: account recovery and cleanup.

### Added
- Change password (logs out every other session through a token version) and delete account (password required; a match in progress is forfeited first).
- `npm run reset-password <username>`: a temporary password that must be changed at the next login.
- `npm run cleanup-accounts`: removes inactive accounts with no matches (dry run by default).

### Changed
- Login tokens carry a version; tokens from before 0.5.5 are refused, so everyone logs in once.

## [0.5.0] - 2026-12-07

P5: stats and leaderboard.

### Added
- Every finished match (forfeits included) is saved once, and both players' stats are updated in a MongoDB transaction.
- Leaderboard ranked by wins, then win rate, with pagination and a 10-second cache. Profile and recent-match endpoints and pages, and "You are #N" in the menu.
- Anti-farming: only the first 5 matches per UTC day between the same two accounts count toward stats.

## [0.4.0] - 2026-12-07

P4: smooth play and reconnect.

### Added
- Compact state messages, client interpolation 100 ms behind the server, a ping display, and "Reconnecting..." when updates stop.
- Pause on disconnect with a 30-second rejoin window, resume after a countdown, and a forfeit when the window runs out. A deliberate leave forfeits at once.
- `SIM_LAG_MS` for lag testing.

## [0.3.0] - 2026-12-07

P3: online multiplayer.

### Added
- Socket gateway with presence (one live socket per account).
- Matchmaking queue, private rooms with 6-character codes (5 join attempts per minute), and random sides.
- Ready and countdown flow, result screen, Play again and Back to menu.
- Menu, searching, room and result screens.

## [0.2.0] - 2026-12-07

P2: accounts and login.

### Added
- Register, log in, log out and `/me`, with bcrypt password hashing and a 24-hour JWT in an `httpOnly`, `SameSite=Strict` cookie.
- Login and register rate limits; auth requests must be JSON.
- Sockets require a valid login.

## [0.1.0] - 2026-12-07

P1: game engine (offline).

### Added
- Pure physics (movement, jumping from the sand, ball, net, walls) and rules (11 points, win by 2, cap 15).
- Room phases and a drift-corrected 30 Hz loop. The client sends key states only.
- Canvas renderer and keyboard input.

## [0.0.0] - 2026-12-06

P0: foundation.

### Added
- Express server with Helmet, configuration loading with required-key checks, a MongoDB connection with retries, and `GET /health`.
- ESLint, the `node --test` runner with `mongodb-memory-server`, and `.env.example`.
