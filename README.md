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

## Play (P2: accounts and login)

Every player needs an account. Opening http://localhost:3000 shows the login screen; use **Register** to create an account (username 3 to 16 letters, digits or `_`; password at least 8 characters). After logging in, the menu shows your username and a **Play** button. **Log out** ends the session and closes the game connection.

There is still one shared room (matchmaking comes in P3): the first two logged-in players who press **Play** join it (left, then right); a third is told the room is full.

1. Log in as two **different** accounts. Tabs in one browser share the login cookie, so use a normal window and a private window, or two browsers.
2. Press **Play** in both, then Enter in each. When both are ready, a 3-second countdown starts.
3. The ball always lands on the sand of one half and the other side scores. The next serve goes above the player who lost the point.
4. First to 11 with a 2-point lead wins, or the first to 15.

Leaving (Esc or **Back to menu**) or closing a tab resets the room.

Login uses an `httpOnly`, `SameSite=Strict` cookie (`Secure` when `NODE_ENV=production`) holding a 24-hour JWT. Register and login are rate limited, and a wrong username or password always shows the same "Invalid username or password" message.

### Controls

| Key | Action |
| --- | --- |
| A or ← | move left |
| D or → | move right |
| W, ↑ or Space | jump (only from the sand; holding it jumps again on landing) |
| Enter | ready before the countdown |
| Esc | leave the match (asks first) |

Each tab controls its own blob. Keys are released when the tab loses focus.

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
