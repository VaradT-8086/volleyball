# Volleyball

A real-time 2D beach volleyball game for two players in the browser. Create an account, find an opponent through the matchmaking queue or a private room code, and play live: each player is a blob on their own half of the court, and the first to 11 points (by 2) wins. Every match updates your stats and your place on the leaderboard.

The server runs the whole game, so the browser only sends which keys are pressed. Positions, score and results cannot be faked from the client.

Built with Node.js, Express, Socket.IO, MongoDB (Mongoose) and plain JavaScript with HTML5 Canvas. No front-end framework.

Version 1.0.0: made for local and LAN play. See the [CHANGELOG](CHANGELOG.md) and the full design in [docs/workflow.md](docs/workflow.md).

## Screenshots

| Menu | Match in progress (two windows) |
| --- | --- |
| ![Main menu with rank and stats](docs/screenshots/menu.png) | ![Two players mid-rally, seen from both sides](docs/screenshots/game.png) |

| Result screens | Player profile |
| --- | --- |
| ![Result screens of the winner and the loser](docs/screenshots/result.png) | ![Profile with stats and recent matches](docs/screenshots/profile.png) |

| Leaderboard |
| --- |
| ![Leaderboard with rank, wins, losses and win rate](docs/screenshots/leaderboard.png) |

## Features

- **Accounts:** register, log in and log out, change your password, delete your account. Login uses an `httpOnly` cookie.
- **Matchmaking:** a queue that pairs the two players who have waited longest, or a private room with a 6-character code to share with a friend.
- **Real-time play:** the server simulates the match 30 times per second. The browser draws 100 ms behind the server and blends between updates, so movement stays smooth on slower connections. Ping is shown in the corner.
- **Reconnect:** a dropped connection or a page reload pauses the match and puts you back in your seat. Each player has a limited pause budget, so nobody can stall the match.
- **Stats and leaderboard:** wins, losses, points and rank are saved after every match in a MongoDB transaction. There are profile pages with recent matches.
- **Anti-cheat:** a server-authoritative game, strict message checks, rate limits, and rules against stalling. See [Anti-cheat](#anti-cheat).
- **Admin scripts:** reset a forgotten password, and clean up inactive accounts.

## How to play

Open the game, register (username 3 to 16 letters, digits or `_`; password 8 to 72 characters) and log in. From the menu:

- **Find match:** join the queue. "Searching..." shows until an opponent is found; **Cancel** leaves the queue.
- **Create private room:** get a code with a **Copy** button and wait for a friend.
- **Join:** type a friend's code.
- **Leaderboard** and **My profile**.

Sides are chosen at random. When both players have pressed Enter, a 3-second countdown starts.

### Controls

| Key | Action |
| --- | --- |
| A or ← | move left |
| D or → | move right |
| W, ↑ or Space | jump (only from the sand; holding it jumps again on landing) |
| Enter | ready before the countdown |
| Esc | leave the match (asks first) |

Each player controls their own blob with the same keys. Keys are released when the tab loses focus.

### Rules

- The ball touching the sand on your half is a point for your opponent. The next serve drops above the player who lost the point.
- First to **11** with a **2-point lead** wins, or the first to **15**.
- **Touch limit:** each side may touch the ball at most **6** times before it crosses the net. One bounce is one touch, and the serve landing on you is the first. The 7th touch is a point for the opponent ("Too many touches").
- **Ball held:** a ball kept on one side for more than **12 s** is a point for the opponent ("Ball held too long").
- **Leaving on purpose** (Esc, Back to menu or Log out) during a match loses it at once by forfeit.
- **Disconnects:** losing your connection pauses the match for up to 30 s. You get at most 3 pauses and 60 s of pause time per match. After that the match plays on without you. If you are not back within 30 s, you lose by forfeit.
- **Play again** after a normal finish starts a new match with the same sides. There is no rematch after a forfeit.
- **Stats:** a match counts once at least one point has been played. Only the first 5 matches per day (UTC) between the same two accounts change stats; later ones are saved but marked "not counted".

## Run it locally

### Requirements

- **Node.js 26** or newer (`node -v`), with npm.
- **MongoDB with transactions**, so a replica set is needed. Either:
  - a free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster (easiest), or
  - a local MongoDB run as a single-node replica set:
    ```bash
    mongod --replSet rs0 --dbpath ~/mongo-data
    mongosh --eval "rs.initiate()"      # once
    # MONGODB_URI=mongodb://127.0.0.1:27017/volleyball?replicaSet=rs0
    ```

  A standalone `mongod` without a replica set starts, but cannot save match results.

### Steps

```bash
git clone <repo-url> volleyball
cd volleyball
npm ci
cp .env.example .env
```

Edit `.env`:

- `MONGODB_URI`: your Atlas connection string or the local URI above.
- `JWT_SECRET`: a long random secret. Generate one with
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- The other keys are optional and explained in `.env.example`: `PORT`, `NODE_ENV`, `SIM_LAG_MS`, `ALLOWED_ORIGINS`, `LOG_LEVEL`.

Never commit `.env`; it is in `.gitignore`.

```bash
npm run dev        # auto-reloads on changes; or: npm start
```

Open http://localhost:3000. `GET /health` returns `{ "ok": true, "db": "up" }` when the database is connected. If `MONGODB_URI` or `JWT_SECRET` is missing, the server stops with a message naming the key.

To try a match on one computer, log in as two **different** accounts: tabs in one browser share the login cookie, so use a normal and a private window, or two browsers.

### Two computers on the same Wi-Fi

1. Start the server on one computer with `NODE_ENV=development` (the default). Production mode sets `Secure` cookies, which need HTTPS.
2. Find that computer's local IP address (for example `ip addr` on Linux, or `ipconfig` on Windows), such as `192.168.1.20`.
3. On both computers open `http://192.168.1.20:3000`. If the other computer cannot connect, allow port 3000 through the server's firewall (for example `sudo ufw allow 3000/tcp` on Ubuntu).
4. The socket only accepts pages served from the server's own address. If you open the game through a different host name or port, add that origin to `ALLOWED_ORIGINS` in `.env`, for example `ALLOWED_ORIGINS=http://my-laptop.local:3000`.

The **Copy** button for room codes needs HTTPS or localhost. Over plain HTTP on a LAN, it selects the code for you to copy with Ctrl+C.

To test how the game feels with lag, set `SIM_LAG_MS=150` (or `250`) in `.env`. It delays every socket message by that many milliseconds in total, and is ignored in production.

## Project structure

```
volleyball/
├── server/
│   ├── index.js         # starts Express, Socket.IO and MongoDB
│   ├── core/            # config (.env and game constants), db, logger, errors, HTTP security
│   ├── auth/            # user model, register/login/password routes, JWT, rate limits
│   ├── gateway/         # Socket.IO gateway: auth, Origin check, schemas, rate limits, strikes, presence
│   ├── matchmaking/     # queue, room codes, room registry
│   ├── game/            # physics, rules, Room (phase machine), 30 Hz loop
│   ├── stats/           # Match model and recordMatch (transaction)
│   └── leaderboard/     # leaderboard, profile and match-history endpoints
├── public/              # the browser client: index.html, style.css, js/
│   └── js/              # screens/, game/ (render, input), net/ (socket, interpolation, ping), shared/
├── scripts/             # admin scripts: resetPassword, cleanupAccounts
├── test/                # unit/, integration/, cheating.test.js, helpers/
├── docs/                # workflow.md (full design) and screenshots/
├── .env.example
└── package.json
```

## Architecture

The browser talks to the server in two ways:
- **REST** for accounts and the leaderboard
- **Socket.IO** for everything live

Every socket message goes through the gateway, which checks the login, the page's origin, the exact shape of the message and the rate limits. Only then does the message reach matchmaking or a game room.

A **room** owns one match. It runs the physics and rules at 30 ticks per second and sends the state to both players. When the match ends, the room hands the result to **stats**, which saves it and updates both players in one MongoDB transaction. The **leaderboard** reads those stats.

```mermaid
flowchart LR
    Client["Browser client<br/>Canvas, input, interpolation"]
    subgraph Server["Node.js server"]
        REST["REST API<br/>auth, leaderboard"]
        GW["Socket.IO gateway<br/>auth, Origin, schemas,<br/>rate limits, strikes"]
        MM["Matchmaking<br/>queue, private rooms"]
        ROOM["Game rooms<br/>physics + rules, 30 Hz"]
        STATS["Stats<br/>recordMatch (transaction)"]
        LB["Leaderboard"]
    end
    DB[(MongoDB)]
    Client -->|"HTTP (cookie)"| REST
    Client <-->|"Socket.IO: keys in, state out"| GW
    GW --> MM
    GW --> ROOM
    MM --> ROOM
    ROOM -->|"match ended"| STATS
    REST --> DB
    STATS --> DB
    LB --> DB
    REST --> LB
```

Rooms, the queue and the rate limits live in the server's memory, so the game runs as a single server process. The details of every flow, event and data shape are in [docs/workflow.md](docs/workflow.md).

## Anti-cheat

The server is authoritative. Clients send only key states (`left`, `right`, `jump` and an increasing `seq`) and menu actions such as `ready` and `queue:join`. Everything else is computed or chosen on the server:
- positions, ball and score
- sides, winner and time
- stats, which only the server writes, when a match ends

- **Login:**
  - an `httpOnly`, `SameSite=Strict` cookie with a 24 h JWT; changing your password invalidates other sessions
  - auth requests must be JSON
  - register, login, change password and delete account are rate limited
  - passwords are hashed with bcrypt
- **Socket handshake:** needs a valid login. A page from another site is refused by the Origin check.
- **Every message is checked:**
  - its exact shape: unknown events, extra fields and extra arguments are rejected and count as strikes
  - a rate limit per socket: 60 inputs and 10 other events per second; extra messages are dropped
  - inputs with an old or repeated `seq` are ignored
- **Breaking the rules:** a sustained flood or 10 strikes removes the socket. A match in progress is lost at once by forfeit, and the result is saved.
- **Stalling:**
  - at most 3 pauses and 60 s of pause per player per match
  - at most 6 touches per side before the ball crosses the net, and at most 12 s on one side
  - a pause never changes the ball, the score or the serve
- **Other rules:**
  - room codes are hard to guess: about 887 million codes, and 5 join attempts per minute
  - one live connection per account
  - you are never paired with yourself
  - at most 5 counted matches per day between the same two accounts

The full list of checks and the handler audit are in [docs/workflow.md](docs/workflow.md), section 3.8.

## Tests and scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | start with auto-reload (`node --watch`) |
| `npm start` | start |
| `npm test` | all tests (`node --test`) |
| `npm run test:unit` | unit tests only |
| `npm run test:integration` | integration tests (REST and Socket.IO against a real server) |
| `npm run test:cheating` | the cheating tests in `test/cheating.test.js` |
| `npm run lint` | ESLint |
| `npm run reset-password <username>` | admin: set a temporary password |
| `npm run cleanup-accounts` | admin: list or delete inactive accounts |

Tests run against an in-memory MongoDB (`mongodb-memory-server`), never against the database in your `.env`. The first run downloads a MongoDB binary, so it needs network access; later runs use the cached copy.

### Admin scripts

Both read `.env` and work on the database in `MONGODB_URI`. They never print password hashes.

```bash
npm run reset-password <username>
```

Sets a random 16-character temporary password, prints it once, and logs the player out everywhere. At their next login the player must choose a new password. A browser tab already connected to the running server stays connected until it reconnects. Every new request and reconnect is refused.

```bash
npm run cleanup-accounts                       # dry run: lists the accounts and the count
npm run cleanup-accounts -- --apply            # deletes them
npm run cleanup-accounts -- --days 30          # inactive for 30 days instead of 90
```

Finds accounts with no matches and no login for 90 days (or, if they never logged in, created that long ago). Nothing is deleted without `--apply`. Note the `--` before the options: npm needs it to pass them on.

## Known limits

- **Local and LAN only.** There is no hosting or deploy configuration yet. The checklist for a future deployment is in [docs/workflow.md](docs/workflow.md), section 7 (P7).
- **One server process.** Rooms, the queue and the rate limits are kept in memory. Restarting the server ends running matches and resets the limits.
- **Bots and farming.** A bot pressing keys looks like a person. One person with two accounts can play against themselves, but only 5 matches per day between the same two accounts count.
- **Login lockout.** After 5 wrong passwords in 15 minutes a username is locked for the rest of that window, even for its owner. This is the tradeoff for blocking password guessing.
- **Admin reset and open tabs.** `reset-password` cannot close a browser tab that is already connected; that tab stays connected until it drops.
- **No password recovery by email,** and no security questions: the admin reset script is the way back in.

## License

[MIT](LICENSE) © 2026 Varad Thube
