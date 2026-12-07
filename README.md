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

## Play (P3: online multiplayer)

Every player needs an account. Opening http://localhost:3000 shows the login screen; use **Register** to create an account (username 3 to 16 letters, digits or `_`; password at least 8 characters). Log in as two **different** accounts: tabs in one browser share the login cookie, so use a normal and a private window, two browsers, or two machines.

From the menu:

- **Find match**: join the queue ("Searching..." with **Cancel**). The two players who have waited longest are paired.
- **Create private room**: get a 6-character code with a **Copy** button and wait for a friend. Empty rooms are deleted after 10 minutes.
- **Join**: type a friend's code. A wrong code, your own code and a full room are refused; 5 tries per minute.

The server picks the sides at random. "Press Enter when ready" appears once both players are in; when both have pressed Enter, a 3-second countdown starts. First to 11 with a 2-point lead wins, or the first to 15. The result screen offers **Play again** (when both press it a new match starts straight away, same sides, 0-0) and **Back to menu**.

Leaving (Esc, **Back to menu**, closing the tab or losing the connection) closes the room, and the other player goes back to the menu with "Your opponent left the match." Results are not saved yet (P5), and reconnecting into a running match comes in P4. One connection per account: logging in on another tab or device closes the first one.

### Two machines on one network

Start the server on one machine with `NODE_ENV=development` (so the login cookie works over plain HTTP) and open `http://<that machine's IP>:3000` on both. The Copy button needs HTTPS or localhost, so over plain HTTP it selects the code for you to copy with Ctrl+C.

Login uses an `httpOnly`, `SameSite=Strict` cookie (`Secure` when `NODE_ENV=production`) holding a 24-hour JWT. Register and login are rate limited, and a wrong username or password always shows the same "Invalid username or password" message.

### Controls

| Key | Action |
| --- | --- |
| A or ← | move left |
| D or → | move right |
| W, ↑ or Space | jump (only from the sand; holding it jumps again on landing) |
| Enter | ready before the countdown |
| Esc | leave the match (asks first) |

Each player controls their own blob. Keys are released when the tab loses focus.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | start with auto-reload (`node --watch`) |
| `npm start` | start |
| `npm test` | all tests (`node --test`) |
| `npm run test:unit` | unit tests only |
| `npm run test:integration` | integration tests only (in-memory MongoDB, never your real database) |
| `npm run lint` | ESLint |

The first test run downloads a MongoDB binary for `mongodb-memory-server`, so it needs network access. Later runs use the cached copy.
