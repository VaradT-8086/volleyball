// M7: the `matches` collection (workflow.md section 4.2). Written only by
// stats.service.recordMatch, which the server calls when a room ends.
import mongoose from 'mongoose';

const playerSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    username: { type: String, required: true },
    side: { type: String, enum: ['left', 'right'], required: true },
    score: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const matchSchema = new mongoose.Schema({
  matchId: { type: String, required: true },
  roomCode: { type: String, required: true },
  type: { type: String, enum: ['queue', 'private'], required: true },
  players: {
    type: [playerSchema],
    validate: { validator: (players) => players.length === 2, message: 'a match has exactly 2 players' },
  },
  winnerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  forfeit: { type: Boolean, required: true },
  reason: { type: String, enum: ['left', 'timeout', 'kicked'] }, // only when forfeit is true
  counted: { type: Boolean, required: true }, // false: over the daily pair limit
  pairKey: { type: String, required: true }, // both userIds, sorted, joined by ':'
  startedAt: { type: Date },
  endedAt: { type: Date, required: true },
  durationMs: { type: Number, min: 0 },
});

matchSchema.index({ matchId: 1 }, { unique: true });
matchSchema.index({ 'players.userId': 1, endedAt: -1 });
matchSchema.index({ endedAt: -1 });
matchSchema.index({ pairKey: 1, endedAt: -1 });

export const Match = mongoose.models.Match || mongoose.model('Match', matchSchema);
