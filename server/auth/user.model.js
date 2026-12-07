// M2: the `users` collection (workflow.md section 4.1).
import mongoose from 'mongoose';

const statsSchema = new mongoose.Schema(
  {
    wins: { type: Number, default: 0 },
    losses: { type: Number, default: 0 },
    matchesPlayed: { type: Number, default: 0 },
    pointsFor: { type: Number, default: 0 },
    pointsAgainst: { type: Number, default: 0 },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, trim: true }, // as typed, for display
    usernameLower: { type: String, required: true },
    // Never returned by default; only login asks for it with +passwordHash.
    passwordHash: { type: String, required: true, select: false },
    stats: { type: statsSchema, default: () => ({}) },
    lastLoginAt: { type: Date },
    // In the JWT as `ver`; bumped when the password changes or is reset, so
    // older tokens stop working (workflow.md M2).
    tokenVersion: { type: Number, default: 0, min: 0 },
    // Set by the admin reset: the session may only choose a new password.
    mustChangePassword: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

userSchema.pre('validate', function setLower() {
  if (typeof this.username === 'string') this.usernameLower = this.username.toLowerCase();
});

userSchema.index({ usernameLower: 1 }, { unique: true });
userSchema.index({ 'stats.wins': -1, 'stats.matchesPlayed': 1 });

export const User = mongoose.models.User || mongoose.model('User', userSchema);

// The only shape of a user that ever leaves the server. Fields are picked one
// by one so a password hash can never slip through.
export function toPublic(user) {
  const s = user.stats ?? {};
  return {
    username: user.username,
    stats: {
      wins: s.wins ?? 0,
      losses: s.losses ?? 0,
      matchesPlayed: s.matchesPlayed ?? 0,
      pointsFor: s.pointsFor ?? 0,
      pointsAgainst: s.pointsAgainst ?? 0,
    },
  };
}
