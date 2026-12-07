# Volleyball

A real-time 2D beach volleyball game for two players in the browser. Node.js, Express, Socket.IO, MongoDB (Mongoose) and HTML5 Canvas.

Work in progress. The full plan is in [docs/workflow.md](docs/workflow.md).

## Requirements

- Node.js 22 or newer
- MongoDB: a free MongoDB Atlas cluster (recommended), or a local MongoDB run as a single-node replica set

## Run locally

```bash
npm install
cp .env.example .env
# edit .env: set MONGODB_URI and JWT_SECRET
# generate a secret with:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
npm run dev
```

Open http://localhost:3000. `GET /health` returns `{ "ok": true, "db": "up" }` when the database is connected.

The server reads `.env` on startup and exits with a clear message if `MONGODB_URI` or `JWT_SECRET` is missing.

## Play (P5.5: accounts and admin scripts)

Every player needs an account. Opening http://localhost:3000 shows the login screen; use **Register** to create an account (username 3 to 16 letters, digits or `_`; password at least 8 characters). Log in as two **different** accounts: tabs in one browser share the login cookie, so use a normal and a private window, two browsers, or two machines.

From the menu:

- **Find match**: join the queue ("Searching..." with **Cancel**). The two players who have waited longest are paired.
- **Create private room**: get a 6-character code with a **Copy** button and wait for a friend. Empty rooms are deleted after 10 minutes.
- **Join**: type a friend's code. A wrong code, your own code and a full room are refused; 5 tries per minute.

The server picks the sides at random. "Press Enter when ready" appears once both players are in; when both have pressed Enter, a 3-second countdown starts. First to 11 with a 2-point lead wins, or the first to 15. The result screen offers **Play again** (when both press it a new match starts straight away, same sides, 0-0) and **Back to menu**.

During a match:

- **Lost connection or reload:** the match pauses and the other player sees "Waiting for opponent (N s)". The game reconnects on its own; reloading the page also brings you back. After a 3-second countdown play goes on with the same score. If you are not back within 30 seconds, you lose by forfeit.
- **Leaving on purpose** (Esc → Leave match, **Back to menu**, or Log out) loses the match at once; the other player sees "Your opponent left the match." There is no Play again after a forfeit.
- **One connection per account:** logging in on another tab or device closes the first one, and the new tab takes over your seat.

Before the match starts or on the result screen, leaving or disconnecting closes the room and sends the other player back to the menu.

### Stats and leaderboard

Every match with at least one point played is saved, forfeits included (the player who left gets the loss). The result screen shows your new wins, losses and rank; the menu shows "You are #N". **Leaderboard** ranks every player with at least one counted match by wins, then win rate, then fewer matches; click a name for that player's profile and recent matches. Only the first 5 matches per day (UTC) between the same two accounts count toward stats; later ones are saved but marked "not counted".

Saving uses a MongoDB transaction, so the database must be Atlas or a replica set (a standalone local `mongod` cannot save results).

The game draws positions 100 ms behind the server and blends between updates, so movement stays smooth on slower connections. Your round-trip time (ping) is shown in the top-left corner.

### Your account

On your own profile (menu → **My profile**):

- **Change password**: enter the current and a new password (at least 8 characters, different from the current one). Every other device logged in to the account is logged out, and a match in progress there is lost by forfeit. 5 attempts per 15 minutes.
- **Delete account**: asks for your password. A match in progress is lost by forfeit, then the account, stats and rank are deleted for good. Saved matches keep your name, and the username can be registered again.

There are no security questions and no email. If you forget your password, ask the admin to reset it (below): log in with the temporary password and the game asks you to choose a new one before anything else.

### Lag testing

Set `SIM_LAG_MS` in `.env` (for example `150` or `250`) to delay every socket message by that many milliseconds in total, half each way. The server prints a warning while it is on, and it is ignored when `NODE_ENV=production`. The ping display should show about the same number.

### Two machines on one network

Start the server on one machine with `NODE_ENV=development` (so the login cookie works over plain HTTP) and open `http://<that machine's IP>:3000` on both. The Copy button needs HTTPS or localhost, so over plain HTTP it selects the code for you to copy with Ctrl+C.

The socket only accepts pages served by this server's own address. If the page is opened from another address (another port or host name), list that origin in `ALLOWED_ORIGINS` in `.env`, for example `ALLOWED_ORIGINS=http://192.168.1.20:3000`.

Login uses an `httpOnly`, `SameSite=Strict` cookie (`Secure` when `NODE_ENV=production`) holding a 24-hour JWT. Register and login are rate limited, and a wrong username or password always shows the same "Invalid username or password" message.

### Anti-cheat

The server runs the whole game. Clients only send key states (`left`, `right`, `jump` and an increasing `seq`), plus menu actions like `ready` and `queue:join`. Positions, score, sides, winner, time and stats are all computed or chosen on the server, and only the server writes results, when a match ends.

- **Login**:
  - an `httpOnly`, `SameSite=Strict` cookie, and a JWT that a password change invalidates
  - auth requests must be JSON
  - register, login, change password and delete account are rate limited
- **Socket handshake**: needs a valid login. A page from another site is refused by the Origin check.
- **Every message is checked**:
  - its exact shape: unknown events, extra fields and extra arguments are rejected with `invalid_message` and count as a strike
  - a rate limit: inputs 60 per second, other events 10 per second; extra messages are dropped
  - inputs with an old or repeated `seq` are ignored
- **Breaking the rules**: a sustained flood (3 seconds' worth of extra messages) or 10 strikes removes the socket. A match in progress is lost at once by forfeit, and the result is saved.
- **Stalling**: at most 3 pauses and 60 s of pause per player per match. After that a disconnect no longer pauses: the match plays on without them (their blob stands still), and after 30 s away they lose by forfeit. A pause never changes the ball, the score or the serve. Keeping the ball on your own side doesn't work either: the 7th touch before it crosses the net, or 12 s on one side, gives the point to the opponent (checked by the server every tick).
- **Room codes**: about 887 million of them, and 5 join attempts per minute.
- **Other rules**: one live socket per account, you are never paired with yourself, and at most 5 counted matches per day between the same two accounts.

Known limits:
- A bot pressing keys looks like a person.
- Anyone can lock a username's login for 15 minutes with 5 wrong passwords. This is the tradeoff for blocking password guessing.

`npm run test:cheating` runs the cheating tests. The full list is in [docs/workflow.md](docs/workflow.md), sections 3.8 and 5.4.

### Controls

| Key | Action |
| --- | --- |
| A or ← | move left |
| D or → | move right |
| W, ↑ or Space | jump (only from the sand; holding it jumps again on landing) |
| Enter | ready before the countdown |
| Esc | leave the match (asks first) |

Each player controls their own blob. Keys are released when the tab loses focus.

### Game rules

- The ball touching the sand on your half is a point for your opponent. The next serve goes above the player who lost the point.
- First to 11 with a 2-point lead wins, or the first to 15.
- Each side may touch the ball at most 6 times before it crosses the net. One bounce is one touch, and the serve landing on you is the first. The 7th touch is a point for the opponent ("Too many touches").
- A ball kept on one side for more than 12 s is a point for the opponent ("Ball held too long").

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | start with auto-reload (`node --watch`) |
| `npm start` | start |
| `npm test` | all tests (`node --test`) |
| `npm run test:unit` | unit tests only |
| `npm run test:integration` | integration tests only (in-memory MongoDB, never your real database) |
| `npm run test:cheating` | the cheating tests (`test/cheating.test.js`, in-memory MongoDB) |
| `npm run lint` | ESLint |

The first test run downloads a MongoDB binary for `mongodb-memory-server`, so it needs network access. Later runs use the cached copy.

## Admin scripts

Both read `.env` and work on the database in `MONGODB_URI`, so set `.env` first. They never print password hashes.

```bash
npm run reset-password <username>
```

Sets a random 16-character temporary password, prints it once, and logs the player out everywhere. Give it to the player: at their next login they must choose a new password. An unknown username prints `No user named "<name>".` and exits with code 1. A browser tab that is already connected to the running server stays connected until it reconnects; every new request and reconnect is refused.

```bash
npm run cleanup-accounts                       # dry run: lists the accounts and the count
npm run cleanup-accounts -- --apply            # deletes them
npm run cleanup-accounts -- --days 30          # inactive for 30 days instead of 90
```

Finds accounts with no matches (none counted and none saved) and no login for 90 days (or, if they never logged in, created that long ago). Nothing is deleted without `--apply`. Note the `--` before the options: npm needs it to pass them on.

After upgrading to this version every player logs in once: older login cookies are no longer accepted.
