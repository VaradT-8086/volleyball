# Volleyball Game

The full plan is in docs/workflow.md. Read it before any task. It is the source of truth for modules (M1-M10), phases (P0-P7), flows, data model, APIs and tests.

## How we work
- Work on ONE phase at a time, in order (P0 -> P7). Do not start code for a later phase.
- Put code in the module folders listed in workflow.md section 5.2.
- Before saying a task is done: run `npm run lint && npm test` and make sure both pass.
- Follow the "Definition of done" in workflow.md section 5.3.
- If the plan is unclear or something must change, stop and ask; do not silently deviate.

## Environment
- Ubuntu 24.04, Node v26 (via nvm), npm 11. No sudo for npm.
- MongoDB: Atlas (MONGODB_URI in .env). Tests use mongodb-memory-server / MongoMemoryReplSet, never Atlas.

## Security rules (never break these)
- Never commit .env or print secrets, JWT_SECRET, MONGODB_URI or password hashes.
- The server is authoritative: no client message may set positions, score, side, winner, time or stats.
- Validate every client input on the server.

## Git
- Branch per phase/module, e.g. feat/p0-foundation. Small commits like `feat(core): add config loader`.
- Do not push or create tags unless I ask.
