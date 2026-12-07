# Volleyball Game: Modules, Phases and Workflow

Status: v1.0, 2026-12-07 (P7 done; local/LAN release, deployment deferred)
Spec: [Volleyball Game: Scope, Specification and Requirements](https://claude.ai/artifact/5Bx1kN9a8pv9nuzqUdELvg)

A real-time 2D beach volleyball game for two players in the browser. Players create an account, log in, wait in a matchmaking queue (or share a room code), and play live. The server runs the whole game and cannot be cheated from the client. Every finished match updates the players' stats, and a leaderboard ranks everyone.

**Stack:** Node.js, Express, Socket.IO, MongoDB (Mongoose), HTML5 Canvas, plain JavaScript, Git.

**Contents**

1. Project modules
2. Development phases
3. Runtime flows (how each feature works step by step)
4. Data model and APIs
5. Development process (setup, Git, testing, release)
6. Open questions

---

## 1. Project modules

The project is split into 10 modules. Each has one job, its own folder, and a clear interface to the others.

```mermaid
flowchart LR
    subgraph Client["Browser client"]
        UI[M9 Client UI and renderer]
    end
    subgraph Server["Node.js server"]
        CORE[M1 Core platform]
        AUTH[M2 Accounts and auth]
        GW[M3 Socket gateway and security]
        MM[M4 Matchmaking and rooms]
        GE[M5 Game engine]
        SYNC[M6 Sync and reconnect]
        STATS[M7 Match results and stats]
        LB[M8 Leaderboard API]
    end
    DB[(MongoDB)]
    UI -- REST: register, login --> AUTH
    UI -- REST: leaderboard --> LB
    UI -- Socket.IO --> GW
    GW --> MM
    GW --> GE
    MM --> GE
    GE --> SYNC
    GE -- match end --> STATS
    AUTH --> DB
    STATS --> DB
    LB --> DB
```

| # | Module | Folder | Depends on |
| --- | --- | --- | --- |
| M1 | Core platform | `server/core/` | none |
| M2 | Accounts and auth | `server/auth/` | M1 |
| M3 | Socket gateway and security | `server/gateway/` | M1, M2 |
| M4 | Matchmaking and rooms | `server/matchmaking/` | M3 |
| M5 | Game engine | `server/game/` | M1 |
| M6 | Sync and reconnect | `server/game/` + `public/js/net/` | M3, M5 |
| M7 | Match results and stats | `server/stats/` | M1, M5 |
| M8 | Leaderboard API | `server/leaderboard/` | M1, M7 |
| M9 | Client UI and renderer | `public/` | M2, M3, M8 (their APIs) |
| M10 | Testing, tooling and release | `test/`, root config | all |

### M1. Core platform

Purpose: start the server, load config, connect to MongoDB, and provide shared helpers.

Files:

- `server/index.js`: create the Express app and HTTP server, attach Socket.IO, start listening
- `server/core/config.js`: read `.env`, hold game constants (section 3.14), fail fast if a required key is missing
- `server/core/db.js`: connect Mongoose, retry on startup, close cleanly on shutdown
- `server/core/logger.js`: simple leveled logger (`debug` off in production)
- `server/core/errors.js`: `AppError` class and the Express error handler (JSON `{ error: code }`, no stack traces to clients)
- `server/core/security.js`: `helmet`, JSON body limit 10 KB, CORS off (same origin only)

Delivers: `GET /health` returns `{ ok: true, db: "up" }`.

### M2. Accounts and auth

Purpose: register, log in, log out, change or reset a password, delete an account, and identify the user on every request and socket.

Files:

- `server/auth/user.model.js`: Mongoose `User` schema (section 4.1)
- `server/auth/auth.routes.js`: `/api/auth/*` routes (section 4.3)
- `server/auth/auth.service.js`: register, verify password, issue token
- `server/auth/password.js`: bcrypt hash and compare (cost 12)
- `server/auth/token.js`: sign and verify JWT (HS256, `JWT_SECRET`, 24 h expiry)
- `server/auth/requireAuth.js`: Express middleware that reads the cookie and sets `req.user`
- `server/auth/validators.js`: username and password rules
- `server/auth/rateLimit.js`: small in-memory fixed-window limiter for the register and login limits (no extra dependency)
- `scripts/resetPassword.js`: `npm run reset-password <username>` admin script (P5.5)
- `scripts/cleanupAccounts.js`: `npm run cleanup-accounts` admin script (P5.5)

Rules:

- Username: 3 to 16 characters, letters, digits and `_`; unique, compared in lowercase.
- Password: 8 to 72 characters (72 is the bcrypt limit). Never logged, never returned.
- Token in an `httpOnly`, `SameSite=Strict` cookie named `token` (`Secure` in production). JavaScript in the page cannot read it.
- Login errors are always "Invalid username or password", so attackers cannot tell which part was wrong.
- Rate limits: register 5 per hour per IP; login 10 per 15 minutes per IP and 5 failed attempts per 15 minutes per username.
- Auth POSTs and DELETEs must be `Content-Type: application/json`; anything else gets `415 { error: "unsupported_media_type" }`.
- Sessions: the JWT carries the user's `tokenVersion` (`ver`). A token whose version differs from the user's is rejected (`401`, or `unauthorized` on a socket). Changing or resetting a password increments the version, so every other session ends.
- Change password: current + new password (the new one follows the rules and must differ), 5 attempts per 15 minutes per user. The session that changed it gets a fresh cookie; all of the user's sockets are closed, and a match in progress on another device is a forfeit, as with logout.
- Forced change: after an admin reset (`mustChangePassword`), the session can only call change-password, logout and `/me` (anything else that needs a login is `403 password_change_required`), and sockets are refused with `password_change_required`.
- Delete account: password required, 5 attempts per 15 minutes per user. Leaves the queue, forfeits a match in progress (saved before the user is deleted), closes the sockets, deletes the user and clears the cookie. Saved matches keep the username they stored; the username is free again.
- Admin scripts (`scripts/`): each exports a function that takes options (tested) and has a thin command-line wrapper. They never print password hashes.
- No security questions, no email.

### M3. Socket gateway and security

Purpose: the only door between clients and the game. Authenticates sockets, validates every message, applies rate limits, and routes events.

Files:

- `server/gateway/socket.js`: Socket.IO setup, `maxHttpBufferSize: 1024`, event routing
- `server/gateway/authMiddleware.js`: reads the `token` cookie from the handshake, verifies the JWT, loads the user
- `server/gateway/schemas.js`: exact shape for every client event (section 3.8)
- `server/gateway/rateLimiter.js`: token bucket per socket and per event type
- `server/gateway/strikes.js`: counts invalid messages; disconnects at 10
- `server/gateway/origin.js`: Origin check on the Socket.IO handshake (`allowRequest`, P6)
- `server/gateway/presence.js`: `userId -> socketId`; one live socket per user (a new connection closes the old one)

### M4. Matchmaking and rooms

Purpose: pair players through the queue or a private code, and own room lifetime.

Files:

- `server/matchmaking/queue.js`: FIFO queue, `join`, `leave`, `tryPair()`
- `server/matchmaking/roomCodes.js`: 6-character codes from a 31-character alphabet, validation
- `server/matchmaking/roomRegistry.js`: `roomCode -> Room`, `userId -> roomCode`, idle cleanup timers

### M5. Game engine

Purpose: the authoritative simulation. Pure physics and rules plus the room state machine and the tick loop.

Files:

- `server/game/physics.js`: pure `step(state, inputs) -> newState`; no timers, no sockets
- `server/game/rules.js`: scoring, serve side, win check (11, win by 2, cap 15)
- `server/game/Room.js`: phases (section 3.12), timers, input buffer, calls `step()` each tick
- `server/game/loop.js`: drift-corrected fixed-step timer at 30 ticks per second

### M6. Sync and reconnect

Purpose: get the state to clients efficiently, make it look smooth, and survive disconnects.

Server side (`server/game/`): compact state serialisation, broadcast each tick, pause on disconnect, 30-second rejoin window, forfeit.

Client side (`public/js/net/`):

- `socket.js`: connect (the cookie is sent automatically), reconnect handling
- `interpolation.js`: state buffer, render 100 ms behind, lerp
- `ping.js`: round-trip time display

### M7. Match results and stats

Purpose: when a match ends, save it once and update both players' stats atomically.

Files:

- `server/stats/match.model.js`: Mongoose `Match` schema (section 4.2)
- `server/stats/stats.service.js`: `recordMatch(room)`

Rules:

- Called only by the server when a room reaches `ended`. No client event or REST endpoint can trigger it.
- Runs in a MongoDB transaction: insert the match and `$inc` both users' stats. Either all writes happen or none.
- Idempotent: each match has a unique `matchId` made at room creation; a duplicate insert is ignored.
- A match counts only if at least one point was played. A forfeit counts as a loss for the player who left.

### M8. Leaderboard API

Purpose: read-only REST endpoints for rankings, profiles and recent matches (section 4.3).

Files:

- `server/leaderboard/leaderboard.routes.js`
- `server/leaderboard/leaderboard.service.js`: queries with pagination and a 10-second in-memory cache for the top list

Ranking: by `stats.wins` descending, then win rate, then fewer matches played. Players with 0 matches are not listed.

### M9. Client UI and renderer

Purpose: everything the player sees. Plain JavaScript, no framework, flat simple visuals.

Files:

- `public/index.html`, `public/style.css`
- `public/js/main.js`: screen router (login, register, menu, queue, room, game, result, leaderboard, profile)
- `public/js/api.js`: `fetch` wrappers for REST
- `public/js/screens/*.js`: one file per screen
- `public/js/game/render.js`: Canvas drawing (sky, sand, net, blobs, ball, score, ping)
- `public/js/game/input.js`: keyboard to key-state messages
- `public/js/shared/constants.js`: field size and other values the client needs

Look: flat colours, a plain light-blue sky, sand floor, white net and ball, two contrasting player colours, a clear sans-serif font, nothing flashing.

#### Controls

| Key | Action |
| --- | --- |
| A or ← | move left |
| D or → | move right |
| W, ↑ or Space | jump (only from the sand; holding it jumps again on landing) |
| S | unused for now |
| Enter | ready before the countdown |
| Esc | "Leave match?" confirm |

- Each player is on their own machine, so both use the same keys and always control their own blob.
- Keys only work on the game screen; `preventDefault` for arrows and Space; on window blur, send all keys released.
- The protocol is unchanged: `input.js` maps keys to the existing `input { seq, left, right, jump }` message.

### M10. Testing, tooling and release

Purpose: keep everything working and ship it.

Includes: ESLint, a test runner (`node --test` or Jest), Supertest, `mongodb-memory-server`, integration tests with a real Socket.IO client, cheating tests, README, deployment config.

---

## 2. Development phases

Eight phases. Each ends with something you can run and a Git tag. Later phases build on earlier ones, so do them in order.

```mermaid
flowchart LR
    P0[P0 Foundation] --> P1[P1 Game engine offline]
    P1 --> P2[P2 Accounts and login]
    P2 --> P3[P3 Online multiplayer]
    P3 --> P4[P4 Smooth play and reconnect]
    P4 --> P5[P5 Stats and leaderboard]
    P5 --> P6[P6 Anti-cheat hardening and QA]
    P6 --> P7[P7 Release]
```

| Phase | Modules | Requirements | Ends with | Tag |
| --- | --- | --- | --- | --- |
| P0 Foundation | M1, M10 | setup | Server starts, connects to MongoDB, `/health` works, lint and tests run | `v0.0-foundation` |
| P1 Game engine offline | M5, M9 (renderer, input) | F5, F6, F7 | Two tabs play a full match in one hard-coded room | `v0.1-engine` |
| P2 Accounts and login | M2, M9 (auth screens) | F1 | Register, log in, log out; the game needs a login | `v0.2-accounts` |
| P3 Online multiplayer | M3, M4, M9 (menu, queue, room screens) | F2, F3, F4, F12 | Two machines pair through the queue or a code and play | `v0.3-multiplayer` |
| P4 Smooth play and reconnect | M6 | F8, F9, F10, F13 | Smooth at 150 ms lag; reloading mid-match resumes | `v0.4-online` |
| P5 Stats and leaderboard | M7, M8, M9 (leaderboard, profile) | F11, F14, F15 | Results saved, stats update, leaderboard page works | `v0.5-leaderboard` |
| P6 Anti-cheat hardening and QA | M3, M10 | security | Every cheat test passes; full manual checklist passes | `v0.9-rc` |
| P7 Release | M10 | release | README, optional deploy, final checks | `v1.0` |

### P0. Foundation

Goal: an empty but solid project skeleton.

- [ ] Create the repo, `package.json`, `.gitignore` (include `.env` and `node_modules`)
- [ ] Install `express`, `socket.io`, `mongoose`, `dotenv`, `helmet`, `cookie-parser`, `bcrypt`, `jsonwebtoken`; dev: `eslint`, `supertest`, `mongodb-memory-server`
- [ ] M1: `config.js` with required-key check, `db.js`, `logger.js`, `errors.js`, `security.js`
- [ ] `server/index.js`: static `public/`, `GET /health`
- [ ] `.env.example` with every key (section 5.1)
- [ ] ESLint config and `npm run lint`
- [ ] Test runner with one `/health` test against `mongodb-memory-server`
- [ ] README stub: how to run locally

Done when: `npm run dev` starts, `/health` returns `db: "up"`, lint and tests pass.

### P1. Game engine offline

Goal: the game is correct and fun before networking gets complicated. The first two sockets that connect join one hard-coded room, with no login yet.

- [ ] `physics.js`: players move left and right, gravity, jump only from the sand, cannot cross the net or walls
- [ ] `physics.js`: ball gravity, speed cap, collisions with players, net, walls and ceiling
- [ ] `rules.js`: point when the ball touches sand, serve above the player who lost the point, win at 11 by 2 or at 15 (P6 adds the rally limits: at most 6 touches per side before the ball crosses the net, and at most 12 s on one side; 3.7)
- [ ] `loop.js`: drift-corrected 30 ticks per second
- [ ] `Room.js`: phases `waiting_ready`, `countdown`, `playing`, `point_pause`, `ended`
- [ ] Input-only protocol: `input { seq, left, right, jump }` with a basic shape check
- [ ] Broadcast `state` each tick
- [ ] Client `render.js`: court, blobs, ball, score; draws the latest state as received
- [ ] Client `input.js`: send on key change plus a 100 ms heartbeat
- [ ] Tests: ball falls and bounces, ball off net, player cannot cross net, no double jump, 11-9 wins, 11-10 does not, 15-14 wins
- [ ] Playtest and tune the constants in section 3.14

Done when: a full match plays to the end in two tabs and feels right.

### P2. Accounts and login

Goal: every player has an account, and nothing in the game works without logging in.

- [ ] `User` model with a unique lowercase username index
- [ ] `password.js` (bcrypt cost 12) and `token.js` (JWT HS256, 24 h)
- [ ] `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- [ ] Validators and the generic login error
- [ ] Rate limits for register and login
- [ ] Cookie settings: `httpOnly`, `SameSite=Strict`, `Secure` in production
- [ ] Reject auth POSTs that are not `Content-Type: application/json` (extra CSRF protection)
- [ ] Client: login and register screens, logout button, username shown in the menu
- [ ] Socket auth middleware, first version: reject sockets without a valid cookie
- [ ] Tests: register works; duplicate username in any case is rejected; weak password rejected; wrong password gives the generic error; login rate limit works; `/me` without a cookie returns 401; a tampered JWT is rejected; no response ever contains a password hash

Done when: two different accounts log in on two tabs and can still play the P1 match.

### P3. Online multiplayer

Goal: strangers find each other, and friends join by code.

- [ ] M3 gateway: event routing, presence (one socket per user), basic schemas
- [ ] `queue.js`: join, leave, `tryPair()` (oldest two, skip dead sockets, never pair a user with themselves)
- [ ] `roomCodes.js` and `roomRegistry.js`
- [ ] Private rooms: create, join with the checks in section 3.5, 10-minute idle delete
- [ ] Random side assignment on the server; `match:found` to both
- [ ] Ready and countdown flow
- [ ] Result screen with Play again and Back to menu; ended rooms deleted after 2 idle minutes
- [ ] Client: menu, searching screen with Cancel, create room (code and Copy button), join with code, error messages
- [ ] Tests: queue pairs the oldest two; Cancel removes; the same user cannot queue twice; full room and bad code rejected; joining your own room rejected

Done when: two machines on the same network pair through both the queue and a code, play, and rematch.

### P4. Smooth play and reconnect

Goal: good feel on real connections, and recovery from drops.

- [ ] Compact state messages (numbers rounded to 1 decimal place)
- [ ] Client `interpolation.js`: buffer, 100 ms delay, lerp; hold up to 250 ms, then show "Reconnecting..."
- [ ] Ping display
- [ ] Server `paused` phase on disconnect, 30-second deadline, `match:paused` to the other player
- [ ] Rejoin: the same user connects again and is sent back to the room with the current state, a 3-second countdown, and `match:resumed`
- [ ] Forfeit when the deadline passes; delete the room if both players are gone
- [ ] Lag testing with DevTools throttling or a server-side delay wrapper at 150 and 250 ms
- [ ] Tests with fake timers: pause on disconnect, resume on rejoin, forfeit at 30 s, another account cannot take the seat

Done when: 150 ms of simulated lag looks smooth, and a reload mid-match resumes the same game.

### P5. Stats and leaderboard

Goal: matches count.

- [ ] `Match` model and indexes (section 4.2)
- [ ] `stats.service.recordMatch()` in a transaction. Transactions need a replica set: use MongoDB Atlas or a local single-node replica set, and `MongoMemoryReplSet` in tests.
- [ ] Hook it to the room's `ended` phase, including forfeits
- [ ] Skip matches with no points played
- [ ] Leaderboard endpoints with pagination and the 10-second cache
- [ ] Profile endpoint and recent matches per user
- [ ] Client: leaderboard page (rank, username, wins, losses, win rate, matches), profile page, "You are #N" in the menu, updated stats on the result screen
- [ ] Tests: a finished match writes one match document and updates both users once; a duplicate call changes nothing; forfeits counted correctly; leaderboard order and pagination correct; no password hash in any response

Done when: playing matches moves players up and down the leaderboard correctly.

### P6. Anti-cheat hardening and QA

Goal: every cheating path is blocked and tested.

- [ ] Strict schemas for every client event; unknown events and fields rejected
- [ ] Input rate limit of 60 per second per socket; disconnect after 3 seconds over
- [ ] Strike counter: 10 invalid messages disconnects
- [ ] `seq` must increase; replays dropped
- [ ] Room join limit of 5 attempts per minute per user
- [ ] Code audit: no handler reads a side, position, score, winner or time from a client
- [ ] Integration tests in `test/cheating.test.js` (section 5.4)
- [ ] Full manual checklist (section 5.5) on two machines

Done when: all tests pass and the manual checklist is complete.

### P7. Release

Decided: a local / LAN release only. Deployment is deferred; the checklist for later is in section 7 (P7).

- [x] README: description, screenshots, features, how to play, how to run (locally and on two computers), project structure, architecture, anti-cheat summary, tests, known limits, license
- [x] `LICENSE` (MIT), `CHANGELOG.md` (one section per phase), `package.json` at 1.0.0 with `engines` (Node 26+), license and keywords
- [x] `.env.example` lists every variable the server reads (`LOG_LEVEL` added); `.gitignore` covers `.env`
- [x] `npm audit` run and reported (no dependency changes without approval)
- [ ] ~~Optional deploy~~: deferred (section 7, P7)
- [x] Release checklist (section 5.6), local version
- [ ] Tag `v1.0`: done by the maintainer after merging, not on the release branch

Done when: lint and all tests pass, the README lets a newcomer run and play the game on one or two computers, and the deferred deployment items are recorded.

---

## 3. Runtime flows

### 3.1 Player journey

```mermaid
stateDiagram-v2
    [*] --> LoggedOut
    LoggedOut --> Menu: register or log in
    Menu --> LoggedOut: log out
    Menu --> Leaderboard: view
    Leaderboard --> Menu: back
    Menu --> Queued: Find match
    Queued --> Menu: Cancel
    Menu --> WaitingInRoom: Create private room
    Menu --> InMatch: Join with code
    Queued --> InMatch: match:found
    WaitingInRoom --> InMatch: opponent joins
    InMatch --> Disconnected: connection drops
    Disconnected --> InMatch: back within 30 s
    Disconnected --> Menu: 30 s passed (forfeit loss)
    InMatch --> Result: match:end (stats saved)
    Result --> InMatch: Play again
    Result --> Menu: Back to menu
```

### 3.2 Register and log in (F1)

Register:

1. Player fills in username, password and password confirmation. The client checks the rules for instant feedback.
2. Client sends `POST /api/auth/register { username, password }`.
3. Server validates again (never trust the client), checks the rate limit, and checks the username is free, ignoring case.
4. Server hashes the password with bcrypt (cost 12) and creates the user with zeroed stats.
5. Server signs a JWT `{ sub: userId, username }`, sets the `token` cookie, and returns `201 { username }`.
6. Client goes to the menu.

Log in:

1. Client sends `POST /api/auth/login { username, password }`.
2. Server checks the rate limits, finds the user, and compares the password with bcrypt.
3. Wrong username or password: `401 { error: "invalid_credentials" }`, and the failure counts toward the per-username limit.
4. Success: set the cookie and return `200 { username, stats }`.

On every page load the client calls `GET /api/auth/me`. `200` goes to the menu; `401` shows the login screen.

Log out: `POST /api/auth/logout` clears the cookie and closes the user's socket.

Change password (P5.5): the profile screen's form sends `POST /api/auth/change-password { currentPassword, newPassword }`. The client closes its own socket first. The server checks the rate limit, the current password (`401 invalid_credentials` if wrong), the rules and that the new one differs (`400 password_unchanged`), saves the new hash, clears `mustChangePassword` and increments `tokenVersion`, sets a fresh cookie, leaves the queue, forfeits a match in progress, and closes every socket of the user. Other devices end up on the login screen.

Admin reset (P5.5): `npm run reset-password <username>` sets a random temporary password (16 characters), sets `mustChangePassword` and increments `tokenVersion`, and prints the temporary password once. Logging in with it returns `mustChangePassword: true`, and the client shows only a "Choose a new password" screen until it is changed. Known limit: the script runs in its own process, so a socket already open in the running server stays open until it drops; HTTP requests and reconnects fail at once.

Delete account (P5.5): `DELETE /api/auth/account { password }` from the player's own profile, after a confirm dialog. The server forfeits a match in progress and waits for that result to be saved, closes the sockets, deletes the user, clears the leaderboard cache and the cookie, and returns `204`.

### 3.3 Socket connection

1. After login the client opens Socket.IO on the same origin; the browser sends the `token` cookie automatically.
2. `authMiddleware` parses the cookie, verifies the JWT, and loads the user. On failure the connection is rejected with `unauthorized` and the client shows the login screen.
3. `presence.js`: if the user already has a live socket, the old one gets `error { code: "logged_in_elsewhere" }` and is closed. The user leaves the queue, but keeps any room seat: the new socket takes it (step 4).
4. If the user still has a room (a `paused` seat waiting for them, or a seat held by the socket just replaced), go to the rejoin flow (3.10). A waiting private room re-sends `room:created { roomCode }`; any other room re-sends `match:found` and the current `state` (and `match:end` if it has ended).

### 3.4 Matchmaking queue (F2, F3)

1. Player clicks **Find match**. Client emits `queue:join` with no payload; the server knows the user.
2. Server rejects with `already_busy` if the user is already queued or in a room.
3. Server adds the user to the queue; the client shows "Searching..." with Cancel.
4. `tryPair()` runs after each join: while 2 or more users are queued, take the two oldest, drop entries with no live socket, and never pair a user with themselves.
5. For a pair, the server creates a room with a new `matchId` and code, assigns sides at random (the client never chooses), joins both sockets, and emits `match:found { roomCode, side, opponent: { username, wins, losses } }`.
6. Cancel emits `queue:leave`. Disconnecting while queued also removes the user.

### 3.5 Private rooms (F4)

Create: `room:create` → the server makes a 6-character code from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (31 characters: no `I`, `L`, `O`, `0` or `1`; about 887 million codes), retries on collision, and replies `room:created { roomCode }`. The client shows the code with a Copy button. Empty rooms are deleted after 10 minutes.

Join: `room:join { roomCode }` → the server checks, in order:

1. Rate limit of 5 attempts per minute per user, else `rate_limited`.
2. Format, existence, and not your own room, else `bad_code`. One reason covers all three, so guessing reveals nothing.
3. A free slot, else `room_full`.

Then sides are assigned at random and `match:found` goes to both.

### 3.6 Match start

1. Both clients show the court and "Press Enter when ready". Before the opponent has joined, the client shows "Waiting for opponent…" with no Enter prompt, and Enter does nothing, so an early Enter is never silently lost. The server accepts `ready` only in `waiting_ready` and tracks it by userId.
2. Each emits `ready`. When both are ready the server broadcasts `countdown { seconds: 3 }`.
3. After 3 seconds the phase is `playing`, the first serve goes above a random side, and the server records `startedAt`.

### 3.7 One game tick (F5, F6, F7)

Fixed step `TICK_MS = 1000 / 30` with drift correction. Each tick:

1. **Inputs:** take each side's latest accepted key state, keeping the previous one if none arrived.
2. **Players:** horizontal velocity from the left and right keys; jump only when on the sand; gravity; integrate; clamp to own half, sand and walls.
3. **Ball:** gravity, integrate, cap speed.
4. **Collisions:** ball vs players (push out along the contact normal, reflect, add some player velocity), ball vs net, ball vs walls and ceiling.
5. **Scoring:** ball touches sand → the other side scores → `point_pause` for 1.5 s → serve above the side that lost the point.
   **Rally limits (P6),** so nobody can stall by keeping the ball on their own side. If the ball did not touch the sand this tick:
   - **Touch limit:** each side may touch the ball at most `MAX_TOUCHES` (6) times before it crosses the net. A touch counts only when contact starts after at least `TOUCH_COOLDOWN_TICKS` (5) ticks without contact with that blob, so one bounce, or a ball resting on a blob, is one touch. The serve hitting the server is touch 1. The 7th touch gives the point to the opponent, with fault `touches`.
   - **Backstop:** if the ball stays on one side (by its centre) for more than `MAX_SIDE_TIME_MS` (12 s, 360 ticks) without crossing the net, the opponent gets the point, with fault `held`.
   - **Resets:** both counts reset when the ball crosses the net, and the whole rally resets on every serve. They are counted in `playing` ticks only, so they are frozen during `paused`, the countdown and `point_pause`.
   - **The point:** a fault leads to `point_pause` (or `ended`) like any point, and the next serve goes to the side that lost it. During that `point_pause`, `state` carries `fault: "touches"` or `"held"`, and the client shows "Too many touches" or "Ball held too long".
   - There is no "two touches in a row" rule: it does not fit 1 vs 1.
6. **Match end:** 11 with a 2-point lead, or 15 → `ended` (3.11).
7. **Broadcast** `state`:

```json
{
  "t": 1234,
  "phase": "playing",
  "ball": { "x": 400, "y": 120, "vx": 3.2, "vy": -1.1 },
  "left": { "x": 200, "y": 380, "vx": 0, "vy": 0 },
  "right": { "x": 600, "y": 380, "vx": -4, "vy": 0 },
  "score": { "left": 3, "right": 5 },
  "ack": { "left": 87, "right": 91 }
}
```

`fault` (`"touches"` or `"held"`) is added to `state` only during a `point_pause` that a rally fault caused (step 5).

`physics.step()` is pure, so it can be unit tested and replayed exactly. So is `rules.trackRally()`, which applies the rally limits.

### 3.8 Input validation and anti-cheat pipeline

The client sends key states only: `{ "seq": 92, "left": false, "right": true, "jump": false }`, on every key change and as a 100 ms heartbeat.

Before any message: the Socket.IO handshake needs a valid login cookie (3.3) and passes the Origin check (`allowRequest`, `gateway/origin.js`):
- With no `Origin` header the request is allowed. Browsers send no Origin on same-origin GET requests, and Socket.IO's first request is a long-polling GET. A non-browser client still needs a valid login cookie.
- An `Origin` must match the request's `Host`, or be listed in `ALLOWED_ORIGINS` (5.1, for LAN testing).
- A foreign Origin, the literal `"null"` and a malformed Origin are refused.

Every incoming packet, unknown events included, then passes these checks in the gateway (`socket.use` in `gateway/socket.js`) before it reaches matchmaking or a room:

| # | Check | On failure |
| --- | --- | --- |
| 1 | Socket authenticated and still the user's live socket; user in a room whose phase accepts this event | Drop |
| 2 | Rate limit per socket, a token bucket with one second of burst: `input` 60 per second, every other event (unknown ones included) 10 per second | Drop silently, no strike. When the messages dropped in the last 3 s reach 3 s' worth of the limit (180 inputs or 30 events): `error { code: "rate_limited" }` and the socket is removed |
| 3 | Exact shape: known event, exact fields, correct types, no extra arguments (an ack callback counts as one) | Drop, `error { code: "invalid_message" }` and a strike; the 10th strike removes the socket |
| 4 | `input.seq` greater than the last accepted one | Drop silently. The count starts again at 0 when the player rejoins and when a new match (or rematch) starts; the client restarts at 0 |
| 5 | Side, room and user come from the server's records, never from the message | n/a |

Removing a socket for breaking the rules (rate limit or 10 strikes) is an immediate forfeit, never a pause:
- The user leaves the queue.
- A match in progress (`countdown`, `playing`, `point_pause`, `paused`) ends at once with `forfeit: true, reason: "kicked"`. The other player wins and sees "Your opponent was removed for breaking the rules." The result is saved like any forfeit (3.11).
- Outside a match the room closes and the other player gets `room:closed { reason: "opponent_left" }`.
- The removed client goes to the menu with "You were removed for breaking the rules." Nothing stops them from connecting again; every new socket starts with a fresh bucket and no strikes.

The room join limit stays separate: 5 `room:join` attempts per minute per user (`rate_limited`, the socket stays).

Server-wide defences:

| Cheat attempt | Defence |
| --- | --- |
| Sending positions, ball or score | No such message exists; the server computes everything |
| Moving too fast or jumping in mid-air | Speed cap and on-the-sand check inside physics |
| Stalling by keeping the ball on your side | At most 6 touches per side before the ball crosses the net, and at most 12 s on one side; either fault gives the point to the opponent (3.7) |
| Controlling the other player | Side is bound to the user on the server |
| Claiming a win or editing stats | Only `stats.service` writes results, called by the room at `ended`; no client event or REST endpoint writes stats |
| Flooding or huge messages | Rate limits, strike counter, `maxHttpBufferSize` of 1 KB; a flood or 10 strikes removes the socket and forfeits its match |
| Made-up events (`match:end`, `stats:update`, `state`) | Unknown events are `invalid_message` and a strike; nothing handles them |
| Replaying old inputs | Increasing `seq` |
| A socket opened by another site's page | Origin check on the handshake, `SameSite=Strict` cookie |
| Guessing room codes | About 887 million codes and 5 tries per minute |
| Playing both sides | One socket per user; a user is never paired with themselves |
| Stealing a login | `httpOnly` cookie (no JavaScript access), `SameSite=Strict`, 24 h JWT, HTTPS in production |
| Brute-forcing passwords | bcrypt plus login rate limits |
| Faking time | The server uses only its own clock |

Known limits:
- A bot pressing keys looks like a person.
- One person could farm wins with two accounts. Against farming (P5): only the first 5 matches per UTC day between the same two accounts update stats; later ones are still saved, with `counted: false` (3.11).
- Per-username login lockout: after 5 failed logins in 15 minutes, a username is locked for the rest of that window, even for the right password. Anyone who knows a username can lock it out this way. This is the tradeoff for slowing down password guessing from many IPs. The lock lasts at most 15 minutes and does not affect sessions already logged in.
- Rate limits, strikes and the login limits live in memory in one process, and restart from zero when the server restarts.

#### Handler audit (P6)

No handler reads a side, position, score, winner, time or stats from a client message. Checked against `server/gateway/socket.js`, `server/auth/auth.routes.js` and `server/leaderboard/leaderboard.routes.js`:

| Handler | Reads from the client | Where everything else comes from |
| --- | --- | --- |
| `queue:join` / `queue:leave` | nothing | user from the socket's login (`socket.data.user`); the pair, room, `matchId` and random sides from the server |
| `room:create` | nothing | user from the login; the code from the server |
| `room:join` | `roomCode` (format checked, rate limited) | user from the login; sides random on the server |
| `ready` / `rematch` / `leave` | nothing | user from the login; side from `room.sideOf(userId)`; phase from the room |
| `input` | `seq`, `left`, `right`, `jump` (booleans copied, nothing else) | side from `room.sideOf(userId)`; positions, ball and score from `physics.step` and `rules` |
| `ping_check` | `id` (echoed back only) | n/a |
| Match end | n/a: no client event or REST endpoint | winner and score from the room; `startedAt` and `endedAt` from the server clock; stats written only by `stats.service.recordMatch`, called from the room's `ended` phase |
| `POST /api/auth/register`, `/login` | `username`, `password` (exact fields) | stats start at zero; nothing else is accepted |
| `POST /api/auth/change-password`, `DELETE /api/auth/account` | passwords | user from the cookie |
| `POST /api/auth/logout`, `GET /api/auth/me` | nothing | user from the cookie |
| `GET /api/leaderboard`, `/api/users/:username`, `/api/users/:username/matches`, `/api/matches/recent` | `page`, `limit`, `username` (validated) | read-only queries |

### 3.9 Client rendering (F8, F13)

1. Keep a buffer of recent `state` messages with their arrival times.
2. Render 100 ms behind now, interpolating positions between the two surrounding states.
3. If no newer state arrives, hold for up to 250 ms, then show "Reconnecting...".
4. Draw sky, sand, net, blobs, ball, then the score with usernames at the top and the ping in a corner.
5. Ping: `ping_check { id }` every 2 s; the server echoes `pong_check { id }`.

### 3.10 Disconnect and rejoin (F9, F10)

```mermaid
sequenceDiagram
    participant A as Player A (drops)
    participant S as Server
    participant B as Player B
    A--xS: connection lost
    S->>S: phase = paused, deadline = now + 30 s
    S->>B: match:paused { who: A, secondsLeft: 30 }
    A->>S: reconnects (same account cookie)
    S->>S: user has a paused room waiting
    S->>A: match:found + latest state
    S->>A: countdown 3
    S->>B: match:resumed + countdown 3
    S->>S: phase = playing
```

1. On a disconnect mid-match: start a 30-second deadline. If the player has pause budget left (step 12), pause the loop and freeze the score; otherwise the match plays on without them (step 12).
2. The other player sees "Waiting for opponent (N s)", where N is the time until the pause ends: the earlier of the budget end and the deadline.
3. Only the same account can rejoin. Logging in on another device also works, because the room is tied to the user, not the socket.
4. On rejoin: send the state. If the match was paused for them, run a 3-second countdown for both, then resume. If it was playing on without them, they just play on (no countdown).
5. If the deadline passes: `ended` with `forfeit: true`, and the player who left gets the loss.
6. If both players are gone, the match is paused whatever their budgets: nobody can score while nobody is present. This uses neither player's budget. The first deadline to pass ends the match (`timeout`, the player who left first loses), and the room is deleted because nobody is there. When one player comes back, the normal rules apply to the one still away: a pause if they have budget left, otherwise the match plays on.
7. A deliberate leave (Esc → Leave match, Back to menu, Log out) during `countdown`, `playing`, `point_pause` or `paused` is a forfeit at once: `ended` with `forfeit: true`, the leaver loses and is free to queue again, and the other player sees the result ("Your opponent left the match."). There is no rematch after a forfeit. After a forfeit the loser leaving or disconnecting only detaches them: the winner stays on the result screen until they leave or the room's 2-minute idle timeout.
8. Only those four phases pause. A disconnect in `waiting_opponent` deletes the creator's room; in `waiting_ready` or `ended` the room is closed and the other player gets `room:closed { reason: "opponent_left" }`. A player who lost by timeout can still reconnect into the `ended` room during its 2-minute idle window and see the result.
9. If the same user connects again while their match is running (a second tab or device), the new socket takes the seat. While their pause budget lasts, the room pauses and resumes at once (`match:paused`, then `match:resumed`), and both players get a 3-second countdown; this counts as one of their pauses. Without budget, only their `seq` count starts again: no pause and no countdown.
10. The client reconnects on its own for about 30 seconds after a lost connection; reloading the page also rejoins.
11. Removal for breaking the rules (3.8: rate limit or 10 strikes) is never a pause. In those four phases it is a forfeit at once, like a deliberate leave but with `reason: "kicked"`, and the removed player is out of the room. Outside a match it closes the room (`opponent_left`).
12. Pause budget (P6), so nobody can stall a match by reloading or disconnecting over and over:
    - Each player gets at most `PAUSE_LIMIT` (3) pauses and `PAUSE_BUDGET_MS` (60 s) of pause time in total per match. Only that player's own disconnects count, and only while the other player is present.
    - A pause lasts at most 30 s and at most what is left of the budget. If the budget runs out during a pause, the match resumes with the normal countdown while the player is still away. Their 30 s deadline, counted from the disconnect, still applies.
    - Once the budget is used up, a disconnect does not pause. The match keeps running, their blob gets no input (it stands still), and the opponent can score. The opponent gets `match:away` and sees "Opponent disconnected (no pauses left)".
    - If they are not back within 30 s, they forfeit with `reason: "timeout"` as usual. If they come back, the opponent gets `match:back`, and the returning player just plays on and sees nothing special.
    - The budget resets for a new match and for a rematch.
    - A pause never changes the game: the loop is stopped, and physics only steps in `playing` and `point_pause`. Ball position and velocity, players and score are frozen through the pause and the resume countdown. A pause during `point_pause` keeps the owed serve (same side). A reload can never replay, cancel or award a point.
### 3.11 Match end, stats and rematch (F11, F12)

1. The server sets `ended`, stops the loop, and records `endedAt`.
2. `stats.service.recordMatch()` gets a summary of the match (matchId, room code and type, players with side and score, winner, forfeit and reason, start and end times). A match with no points played is not saved and changes no stats, forfeits included.
3. Otherwise it runs in a transaction: count the matches already counted today (UTC day of `endedAt`) between the same two accounts; insert the `Match` with `counted: true` if there are fewer than 5, else `counted: false` (anti-farming, 3.8). Only a counted match `$inc`s the winner's `wins`, the loser's `losses`, and both players' `matchesPlayed`, `pointsFor` and `pointsAgainst`. A forfeit is a loss for the player who left. A duplicate `matchId` changes nothing.
4. When the save finishes, the server sends each player `match:end { score, winner, forfeit, reason, counted, yourStats }`, with that player's own stats and rank. If the save fails, or has not finished after `RECORD_TIMEOUT_MS` (2 s), `match:end` is sent at once with `yourStats: null` and `counted: false`; the save keeps running in the background (it is idempotent), and a late success still refreshes the stats the server shows (opponent stats in `match:found`, the leaderboard cache, a rejoin's `match:end`).
5. The result screen shows the score, the winner, and the player's new wins, losses and rank, or why the match did not count.
6. Play again: once both emit `rematch`, the countdown starts straight away (no ready step) with a new `matchId`, the score reset and the same sides.
7. Back to menu or leaving: the room is closed and the other player gets `room:closed { reason: "opponent_left" }`, then returns to the menu with a short "Opponent left" notice. Ended rooms with no action are deleted after 2 minutes (`room:closed { reason: "idle" }`).
8. Leaving or disconnecting before the match starts (`waiting_ready`) or after it ends closes the room the same way, with no stats. During a match a disconnect pauses it and a deliberate leave forfeits it (3.10).

### 3.12 Room state machine

```mermaid
stateDiagram-v2
    [*] --> waiting_opponent: room:create
    [*] --> waiting_ready: queue pair
    waiting_opponent --> waiting_ready: second player joins
    waiting_ready --> countdown: both ready
    countdown --> playing: 3 s
    playing --> point_pause: ball hits sand, or a rally fault (touches / held)
    point_pause --> playing: 1.5 s, serve
    point_pause --> ended: win condition met
    playing --> paused: player disconnects
    point_pause --> paused: player disconnects
    countdown --> paused: player disconnects
    paused --> countdown: player rejoins
    paused --> countdown: pause budget used up (player still away)
    paused --> ended: 30 s passed (forfeit)
    ended --> countdown: both rematch
    ended --> [*]: leave or 2 min idle
    waiting_opponent --> [*]: 10 min idle or creator leaves
    waiting_ready --> [*]: player leaves or disconnects
    countdown --> ended: deliberate leave (forfeit)
    playing --> ended: deliberate leave (forfeit)
    point_pause --> ended: deliberate leave (forfeit)
    paused --> ended: deliberate leave (forfeit)
    countdown --> ended: removed for breaking the rules (forfeit, kicked)
    playing --> ended: removed for breaking the rules (forfeit, kicked)
    point_pause --> ended: removed for breaking the rules (forfeit, kicked)
    paused --> ended: removed for breaking the rules (forfeit, kicked)
```

A disconnect with no pause budget left (3.10 step 12) is not a transition: the match stays in `countdown`, `playing` or `point_pause` while that player is away. When both players are away the room is always `paused`.

A player leaving, disconnecting or being removed in `waiting_ready` or `ended` closes the room, and the other player gets `room:closed { reason: "opponent_left" }`. During a match a disconnect pauses (3.10); a deliberate leave or a removal for breaking the rules (3.8) forfeits.

Every handler checks `room.phase` first and ignores events that phase does not allow.

### 3.13 Socket.IO events

| Event | Direction | Payload | Allowed when |
| --- | --- | --- | --- |
| `queue:join` / `queue:leave` | C→S | none | menu / queued |
| `room:create` | C→S | none | menu |
| `room:created` | S→C | `roomCode` | after create |
| `room:join` | C→S | `roomCode` | menu |
| `match:found` | S→C | `roomCode`, `side`, `opponent` | room filled or rejoin |
| `ready` | C→S | none | `waiting_ready` only (tracked by userId) |
| `countdown` | S→C | `seconds` | before play, after rejoin |
| `input` | C→S | `seq`, `left`, `right`, `jump` | `countdown`, `playing`, `point_pause` |
| `state` | S→C | see 3.7; optional `fault` (`touches` or `held`) during a `point_pause` caused by a rally fault | every tick unless paused |
| `match:paused` / `match:resumed` | S→C | `who` (the side that dropped: `left` or `right`), `secondsLeft` (until the pause ends: the earlier of the pause-budget end and the forfeit deadline) / none | opponent dropped / back |
| `match:away` / `match:back` | S→C | `who`, `secondsLeft` (until the forfeit deadline) / `who` | a player dropped with no pause budget left and the match plays on / they are back (P6, 3.10) |
| `match:end` | S→C | `score`, `winner`, `forfeit`, `reason` (only when `forfeit` is true: `left` for a deliberate leave or Log out, `timeout` when the rejoin window ran out, `kicked` when the loser was removed for breaking the rules), `counted` (the result changed stats), `yourStats` (`{ wins, losses, matchesPlayed, pointsFor, pointsAgainst, rank }`, or `null` if the save failed or timed out) | match over, after the result is saved (3.11) |
| `room:closed` | S→C | `reason`: `opponent_left` or `idle` | the other player left, or the room was idle |
| `rematch` | C→S | none | `ended` |
| `leave` | C→S | none | any room phase |
| `ping_check` / `pong_check` | both | `id` | any time |
| `error` | S→C | `code` | any time |

Error codes: `unauthorized`, `logged_in_elsewhere`, `already_busy`, `bad_code`, `room_full`, `rate_limited`, `invalid_message`. A socket of a session that must change its password is refused at connect with `password_change_required` (P5.5).

- `invalid_message` (P6): the message failed its shape check (3.8 check 3). This covers an event not in this table (server events such as `match:end` or `state` included), an extra or missing field, a wrong type, and any extra argument, ack callback included. Each one is a strike. The 10th strike is answered with `invalid_message` and the socket is closed.
- `rate_limited`: room join limit hit (the socket stays), or a message flood (3.8 check 2; the socket is closed right after).
- A handshake from a foreign Origin is refused before any event (3.8).

### 3.14 Tunable constants

Starting values in `server/core/config.js`, tuned during P1 playtesting.

| Name | Start | Notes |
| --- | --- | --- |
| `TICK_RATE` | 30 | per second |
| `FIELD_W` x `FIELD_H` | 800 x 450 | logical units |
| `GROUND_Y` / `NET_HEIGHT` | 400 / 120 | |
| `NET_WIDTH` | 8 | |
| `GRAVITY` | 0.6 | units per tick² |
| `PLAYER_SPEED` / `JUMP_VELOCITY` | 7.7 / -13.65 | units per tick; raised after P1 playtest (from 6 / -12), then after v1.0 (from 7 / -13) |
| `PLAYER_RADIUS` / `BALL_RADIUS` | 40 / 17 | ball radius raised from 14 after the P1 playtest |
| `BALL_MAX_SPEED` | 14.5 | units per tick; lowered after v1.0 (from 16) |
| `BALL_BOUNCE` | 0.9 | restitution off walls, ceiling and net |
| `HIT_BOOST` | 0.45 | lowered after v1.0 (from 0.5); share of the player's velocity added to the ball on contact |
| `POINTS_TO_WIN` / `WIN_BY` / `POINT_CAP` | 11 / 2 / 15 | |
| `POINT_PAUSE_MS` / `REJOIN_WINDOW_MS` | 1500 / 30000 | |
| `PAUSE_LIMIT` / `PAUSE_BUDGET_MS` | 3 / 60000 | pauses and total pause time per player per match (P6, 3.10) |
| `COUNTDOWN_MS` | 3000 | |
| `INTERP_DELAY_MS` | 100 | client |
| `INPUT_HEARTBEAT_MS` | 100 | client resends its key state this often |
| `INPUT_RATE_LIMIT` / `JOIN_RATE_LIMIT` | 60 per s / 5 per min | |
| `EVENT_RATE_LIMIT` | 10 per s | every other client event, unknown ones included (P6) |
| `RATE_LIMIT_KICK_SECONDS` | 3 | dropped messages worth this many seconds of the limit, within this many seconds, remove the socket (P6) |
| `MAX_STRIKES` | 10 | invalid messages before the socket is removed (P6) |
| `JWT_TTL` | 24 h | |
| `MAX_TOUCHES` | 6 | touches per side before the ball crosses the net; the 7th is a fault (P6, 3.7) |
| `TOUCH_COOLDOWN_TICKS` | 5 | about 170 ms: ticks without contact before contact again is a new touch |
| `MAX_SIDE_TIME_MS` | 12000 | the ball on one side longer than this is a fault (counted in ticks: 360) |
| `MAX_COUNTED_PER_PAIR_PER_DAY` | 5 | anti-farming, per UTC day |
| `LEADERBOARD_CACHE_MS` | 10000 | top list cache |
| `LEADERBOARD_MAX_LIMIT` | 50 | |
| `RECORD_TIMEOUT_MS` | 2000 | `match:end` waits at most this long for the save |

---

## 4. Data model and APIs

### 4.1 `users` collection

| Field | Type | Notes |
| --- | --- | --- |
| `_id` | ObjectId | |
| `username` | string | as typed, for display |
| `usernameLower` | string | unique index |
| `passwordHash` | string | bcrypt; `select: false` so it is never returned by default |
| `stats.wins` / `stats.losses` | number | default 0 |
| `stats.matchesPlayed` | number | default 0 |
| `stats.pointsFor` / `stats.pointsAgainst` | number | default 0 |
| `tokenVersion` | number | default 0; in the JWT as `ver`; incremented when the password changes or is reset |
| `mustChangePassword` | boolean | default false; set by the admin reset, cleared by a password change |
| `createdAt` / `lastLoginAt` | Date | |

Indexes: `{ usernameLower: 1 }` unique; `{ "stats.wins": -1, "stats.matchesPlayed": 1 }` for the leaderboard.

### 4.2 `matches` collection

| Field | Type | Notes |
| --- | --- | --- |
| `_id` | ObjectId | |
| `matchId` | string | unique index; makes saving idempotent |
| `roomCode` | string | |
| `type` | `"queue"` or `"private"` | |
| `players` | array of `{ userId, username, side, score }` | always 2 |
| `winnerId` | ObjectId | |
| `forfeit` | boolean | |
| `reason` | `"left"`, `"timeout"` or `"kicked"` | only when `forfeit` is true; `kicked`: removed for breaking the rules (P6) |
| `counted` | boolean | false once the pair has 5 counted matches that UTC day (anti-farming) |
| `pairKey` | string | the two userIds sorted and joined with `:` |
| `startedAt` / `endedAt` | Date | |
| `durationMs` | number | |

Indexes: `{ matchId: 1 }` unique; `{ "players.userId": 1, endedAt: -1 }` for a user's history; `{ endedAt: -1 }` for recent matches; `{ pairKey: 1, endedAt: -1 }` for the daily pair limit.

Matches with no points played are not saved.

### 4.3 REST API

| Method and path | Login needed | Returns |
| --- | --- | --- |
| `POST /api/auth/register` | no | `201 { username }`, sets cookie |
| `POST /api/auth/login` | no | `200 { username, stats, mustChangePassword }`, sets cookie |
| `POST /api/auth/logout` | yes | `204`, clears cookie |
| `GET /api/auth/me` | yes | `{ username, stats, mustChangePassword, rank }` (`rank` is `null` until the player has a counted match) |
| `POST /api/auth/change-password` | yes | body `{ currentPassword, newPassword }`; `200 { username, stats, mustChangePassword: false }`, sets a fresh cookie; `400 password_unchanged` if the same |
| `DELETE /api/auth/account` | yes | body `{ password }`; `204`, clears cookie |
| `GET /api/leaderboard?page=1&limit=20` | no | `{ page, total, players: [{ rank, username, wins, losses, matchesPlayed, winRate }] }`, `limit` at most 50; `winRate` from 0 to 1 |
| `GET /api/users/:username` | no | public profile: `{ username, stats, rank, joinedAt }` |
| `GET /api/users/:username/matches?limit=10` | no | `{ matches }`: that user's recent matches, newest first |
| `GET /api/matches/recent?limit=10` | no | `{ matches }`: latest matches overall |

Leaderboard: players with at least one counted match, ordered by wins, then win rate, then fewer matches; equal players share a rank. `page` is an integer from 1 to 10000 and `limit` from 1 to 50, else `400 invalid_input`. An unknown or invalid username is `404 not_found`. A match in a list is `{ matchId, type, endedAt, durationMs, forfeit, reason, counted, winner, players: [{ username, side, score }] }` (`winner` is a username; user ids are never sent). Only the server's match-end path writes stats; these endpoints are read-only.
| `GET /health` | no | `{ ok, db }` |

All errors are `{ error: "<code>" }` with a matching status: `400`, `401`, `403` (`password_change_required`), `404`, `409` (username taken), `413` (request body over 10 KB), `415` (auth POST or DELETE that is not JSON), `429` (rate limited), `500`.

---

## 5. Development process

### 5.1 Setup

You need Node.js 26 or newer (`engines` in `package.json`), Git, and MongoDB. A free MongoDB Atlas cluster is recommended because it supports transactions; a local MongoDB run as a single-node replica set also works.

```bash
git clone <repo-url> volleyball
cd volleyball
npm ci
cp .env.example .env
npm run dev        # http://localhost:3000
```

| `.env` key | Example | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | |
| `MONGODB_URI` | `mongodb+srv://...` | database connection |
| `JWT_SECRET` | 64 random hex characters | signs login tokens; never commit it |
| `NODE_ENV` | `development` | `production` turns on `Secure` cookies and hides debug logs |
| `SIM_LAG_MS` | `0` | lag testing only: delays every socket message by this many ms in total (half each way); ignored in production |
| `LOG_LEVEL` | empty | optional: `debug`, `info`, `warn`, `error` or `silent`; empty means `debug` in development and `info` in production (silent under tests) |
| `ALLOWED_ORIGINS` | empty | optional, comma-separated page origins allowed to open a socket besides the server's own host, e.g. `http://192.168.1.20:3000` (LAN testing); each must be an `http(s)` origin with no path (P6) |

Generate a secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

npm scripts: `dev` (auto-reload), `start`, `test`, `test:unit`, `test:integration`, `test:cheating`, `lint`, and the admin scripts `reset-password <username>` and `cleanup-accounts` (dry run; `npm run cleanup-accounts -- --apply`, `-- --days N`). The admin scripts read `.env` and connect to its `MONGODB_URI`.

### 5.2 Repository layout

```
volleyball/
├── server/
│   ├── index.js
│   ├── core/          # M1: config, db, logger, errors, security
│   ├── auth/          # M2: user model, routes, service, password, token, requireAuth, validators, rateLimit
│   ├── gateway/       # M3: socket setup, authMiddleware, schemas, rateLimiter, strikes, presence, origin
│   ├── matchmaking/   # M4: queue, roomCodes, roomRegistry
│   ├── game/          # M5 and M6 server side: physics, rules, Room, loop
│   ├── stats/         # M7: match model, stats service
│   └── leaderboard/   # M8: routes, service
├── public/            # M9
│   ├── index.html
│   ├── style.css
│   └── js/
│       ├── main.js
│       ├── api.js
│       ├── screens/   # login, register, menu, queue, room, result, leaderboard, profile
│       ├── game/      # render, input
│       ├── net/       # socket, interpolation, ping
│       └── shared/    # constants
├── scripts/           # M2 admin scripts: resetPassword, cleanupAccounts
├── test/
│   ├── helpers/       # in-memory replica set
│   ├── unit/          # physics, rules, validators, roomCodes, rateLimiter, strikes, origin, queue
│   ├── integration/   # auth, matchmaking, rejoin, stats, leaderboard, origin
│   └── cheating.test.js
├── .env.example
├── eslint.config.js   # ESLint flat config (ESLint 9+ no longer reads .eslintrc.json)
├── package.json
└── README.md
```

### 5.3 Git workflow

- `main` always runs. Work on branches named by module: `feat/m5-physics`, `feat/m2-login`, `fix/m6-rejoin-timer`.
- Small commits, for example `feat(auth): add login rate limit`.
- Before a pull request: `npm run lint && npm test` pass and you have played one match in two windows.
- Pull request text: what changed, module and requirement IDs, how you tested it.
- Squash merge, delete the branch, and tag at the end of each phase.

Definition of done for any task:

- [ ] Code is in the right module folder and lint passes
- [ ] New logic has unit tests, and all tests pass
- [ ] Tested by hand in two windows
- [ ] No client input can change positions, score, results or stats directly
- [ ] No secrets or password hashes in logs or responses

### 5.4 Testing

| Level | Tool | Covers | When |
| --- | --- | --- | --- |
| Unit | `node --test` or Jest | physics, rules, validators, codes, rate limiter, queue | every change |
| Integration | Supertest for REST, Socket.IO client, `MongoMemoryReplSet` | auth, matchmaking, rejoin, stats transaction, leaderboard | before each PR |
| Cheating | Socket.IO client and Supertest | the list below | from P6, then before each PR |
| Manual | two windows, then two machines | feel, visuals, lag, edge cases | end of each phase |

`test/cheating.test.js` must prove that:

- a socket with no cookie, or a tampered JWT, is rejected
- position, score or winner fields in `input` are rejected and nothing moves
- made-up events like `match:end` or `stats:update` from a client do nothing
- 500 inputs in one second are mostly dropped and the socket is disconnected
- an old `seq` is ignored
- 20 room codes in a minute are rate limited after 5
- a second socket for the same user closes the first
- a user is never paired with themselves
- no REST endpoint can change stats
- 20 wrong passwords for one username are rate limited

P6 adds (also in `test/cheating.test.js`; `npm run test:cheating` runs it on its own):

- 10 invalid messages remove the socket. Unknown events, extra arguments and ack callbacks are strikes.
- Messages over the rate limit are dropped silently, with no strike.
- Removal mid-match is a forfeit with `reason: "kicked"`, and it is saved. Removal before the match closes the room (`opponent_left`); removal while queued leaves the queue.
- Change password and delete account allow 5 attempts per 15 minutes per user.
- A token with an old `tokenVersion` is rejected.
- A session that must change its password has its socket refused.
- An old or replayed `seq` is ignored, and a rejoined client counts from 0 again.
- A player who reloads 4 times in a row mid-match pauses it only 3 times. Staying away 30 s after that is still a timeout forfeit, saved with `reason: "timeout"`.

The rally limits are unit-tested in `rules.test.js` and `room.test.js`, not in the cheating suite, because they need exact ticks:
- the 7th touch is a fault (`touches`)
- a ball in contact for several ticks, or touching again within the cooldown, is one touch
- crossing the net resets the count
- a player who stands still under the serve loses the point after 7 bounces
- more than 12 s on one side is a fault (`held`)
- the counts are frozen while paused

`test/integration/origin.test.js` connects like a real browser (default transports, polling first, no Origin header): two such players pair through `queue:join`. Foreign and `"null"` Origins are refused, and `ALLOWED_ORIGINS` entries are accepted. All of these run on `mongodb-memory-server`, never Atlas.

### 5.5 Manual checklist (each phase from P3 on)

- [ ] Register, log out, log in again; a wrong password shows the generic error
- [ ] Full match to 11; win by 2 and the 15 cap both work
- [ ] Queue pairing and Cancel
- [ ] Private room: create, copy, join, wrong code, full room
- [ ] Reload one tab mid-match: it resumes after the countdown
- [ ] Close one tab for 30 s: the other player wins by forfeit
- [ ] Stats and leaderboard update correctly after each case above
- [ ] Rematch and Back to menu
- [ ] Smooth and readable at 150 ms simulated lag

### 5.6 Release checklist

For the v1.0 local / LAN release (P7):

- [x] Lint and all tests pass on a clean clone (`npm ci`, `npm run lint`, `npm test`)
- [x] `.env` is not in Git; `.env.example` is complete
- [x] Database indexes are created at startup (`prepareCollections`)
- [x] README with screenshots, `LICENSE`, `CHANGELOG.md`
- [ ] Manual checklist (5.5) on two machines: done by hand by the maintainer
- [ ] Tag `v1.0`: by the maintainer after merging

Only when deploying (deferred, section 7 P7): a fresh `JWT_SECRET` in the deployed environment, `NODE_ENV=production`, HTTPS on, and the manual checklist on the deployed URL.

---

## 6. Open questions

- ~~Match length: first to 11, win by 2, cap 15. Keep it?~~ Kept for v1.0, together with the rally limits (6 touches, 12 s held).
- Rank by total wins (chosen) or by an Elo rating (fairer, a bit more work in M7)?
- Leaderboard shows every player with at least 1 counted match. Possible later: only players active in the last 90 days.
- ~~Deploy online at the end, or run locally only?~~ v1.0 is a local / LAN release. Deployment is deferred; the checklist is in section 7 (P7).
- New private GitHub repo, or an existing one?
- Password recovery without email: admin reset script + change password (chosen), optional recovery codes later.

---

## 7. Deferred items by phase

Items noticed in earlier phases that belong to a later one.

### P3

- Delete `server/game/offlineRoom.js` and the P1-only `hello` event (replaced by the gateway and `match:found`).
- Move `isValidInput` to `gateway/schemas.js`.
- Random sides.
- Presence: one socket per user (`logged_in_elsewhere`), deferred from P2.
- ~~Keep the ready-before-opponent rule.~~ Superseded in P3: `ready` is only allowed in `waiting_ready`, so a player alone in a room cannot be ready (3.6).

### P4

- ~~Replace the P3 room close on leave or disconnect with the `paused` phase, the 30-second rejoin window and forfeit.~~ Done in P4 for `countdown`, `playing` and `point_pause` (3.10).
- ~~A deliberate leave (Log out, or Esc → Leave match) forfeits immediately instead of waiting 30 seconds.~~ Done in P4.
- ~~"Opponent left" is shown to the remaining player since P3; keep it for a deliberate leave.~~ Kept: the result screen says "Your opponent left the match."
- ~~A replaced socket (`logged_in_elsewhere`) while in a room should rejoin the seat.~~ Done in P4 (3.3).

### P5

- ~~Fill `rank` in `GET /api/auth/me` (currently `null`).~~ Done in P5.
- ~~Decide ranking by wins or by Elo.~~ Done in P5: by wins (section 6).
- ~~Record forfeits: P4 ends the match with `match:end { forfeit: true, reason, winner }` (timeout or deliberate leave); `recordMatch` must count it as a loss for the leaver.~~ Done in P5.
- ~~The `Match` record should store the forfeit reason (`left` or `timeout`) next to `forfeit` (4.2).~~ Done in P5.
- ~~Stop counting results between the same two accounts after 5 matches per day (anti-farming, 3.8).~~ Done in P5: 5 per UTC day, later ones saved with `counted: false`.
- ~~Decide whether the leaderboard shows only players active in the last 90 days.~~ Decided in P5: no filter for now (section 6).
- Known limit: a player who forfeits by leaving goes straight to the menu, which may read `/me` a few ms before the save commits; the next refresh is correct.

### P5.5 Account recovery and cleanup

- ~~Change password while logged in: current + new password, rate limited, invalidates other sessions.~~ Done in P5.5 (`tokenVersion` in the JWT).
- ~~`npm run reset-password <username>` admin script: sets a temporary password and forces a change at next login.~~ Done in P5.5.
- ~~`npm run cleanup-accounts` admin script: deletes accounts with 0 matches and no login for 90 days; dry-run by default.~~ Done in P5.5: also skips anyone in a saved match; `--apply`, `--days N`.
- ~~Optional "Delete account" for players (password required).~~ Done in P5.5.
- ~~No security questions.~~ Kept: none, and no email.
- Known limit: `reset-password` cannot close a socket already open in the running server (separate process); it stays until it drops. HTTP requests and reconnects are refused at once.
- Tokens issued before P5.5 have no `ver` and are rejected: everyone logs in once after the upgrade.

### P6

- ~~Optional `Origin` check on the Socket.IO handshake.~~ Done in P6 (3.8):
  - a missing Origin is allowed
  - an Origin must match the Host or be listed in `ALLOWED_ORIGINS`
  - foreign and `"null"` Origins are refused
- ~~The `seq` check must reset when a player rejoins: the new client counts from 0, and the server already resets that side's `ack` to 0 on rejoin.~~ Done in P6: it resets on rejoin (including a replaced socket) and when a new match or rematch starts.
- ~~Note the per-username lockout tradeoff: anyone can lock a username for 15 minutes by sending wrong passwords.~~ Done in P6: recorded as a known limit in 3.8.
- ~~Strict schemas, rate limits, strikes, `seq` check, code audit, `test/cheating.test.js`.~~ Done in P6 (3.8, 5.4). Removal for breaking the rules is an immediate forfeit (`reason: "kicked"`).
- Pause budget (added in P6): at most 3 pauses and 60 s of pause per player per match. After that a disconnect does not pause, and the match plays on until they return or time out. Both players away always pauses, using neither budget (3.10 step 12).
- Rally limits (added in P6): at most 6 touches per side before the ball crosses the net (a touch needs 5 ticks without contact first), and at most 12 s on one side. Either fault is a point for the opponent, shown as "Too many touches" / "Ball held too long" (3.7).
- Still to do by hand: the full manual checklist (5.5) on two machines.

### P7

- ~~Enable Express `trust proxy` before deploying.~~ ~~Fresh `JWT_SECRET`, `NODE_ENV=production`, HTTPS.~~ ~~Atlas network access for the host.~~ ~~Verify that `bcrypt` loads on the host.~~ Moved to the deployment checklist below. P7 is done as a local / LAN release (v1.0.0): README, LICENSE, CHANGELOG, metadata and `.env.example`. No game, server or security behaviour changed.

`npm audit` at release (2026-12-07):
- Production dependencies: 0 vulnerabilities (`npm audit --omit=dev`).
- Dev dependencies: 3 high, all one advisory ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), `ws` 8.21.3 under `socket.io-client` → `engine.io-client`). It is used only by the tests; the server's own `ws` (8.23.1, under `socket.io`) is not affected.
- `npm audit fix --force` would downgrade `socket.io-client` to 4.2.0 (breaking), so it was not run. Update `socket.io-client` when a fixed `engine.io-client` is released.

**Deployment deferred.** Checklist for when the game is hosted:

- [ ] `app.set('trust proxy', …)` for the actual proxy setup, so per-IP rate limits (register, login) see the real client IP and not the proxy's
- [ ] HTTPS, and `NODE_ENV=production`: the login cookie is `Secure` in production, so it needs HTTPS
- [ ] A fresh `JWT_SECRET` set in the host's environment (never the development one)
- [ ] MongoDB Atlas network access for the host only, and a database user with `readWrite` on the game database only
- [ ] Origin check vs the proxy: the proxy must forward the original `Host` header, or the public origin must be listed in `ALLOWED_ORIGINS`
- [ ] Graceful shutdown on SIGTERM (`server/index.js` already handles it: check that the host sends SIGTERM and waits)
- [ ] Exactly one server instance: rooms, the queue, presence and rate limits live in memory (no horizontal scaling or multiple workers)
- [ ] Install with `npm ci --omit=dev`
- [ ] Check that `bcrypt` (a native module) builds and loads on the host
