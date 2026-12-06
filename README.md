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
