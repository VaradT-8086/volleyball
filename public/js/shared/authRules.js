// M9: account rules the client checks for instant feedback. The server checks
// them again (server/auth/validators.js); a test keeps both copies in sync.
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 16;
export const USERNAME_PATTERN = /^[A-Za-z0-9_]+$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX_BYTES = 72; // bcrypt ignores anything past 72 bytes

export function usernameProblem(username) {
  if (typeof username !== 'string') return 'Enter a username.';
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    return `Username must be ${USERNAME_MIN} to ${USERNAME_MAX} characters.`;
  }
  if (!USERNAME_PATTERN.test(username)) return 'Username may only use letters, digits and _.';
  return null;
}

export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) {
    return `Password must be at least ${PASSWORD_MIN} characters.`;
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return 'Password is too long.';
  }
  return null;
}

// The change-password form (workflow.md 3.2): the first problem, or null.
export function passwordChangeProblem({ current, next, confirm }) {
  if (!current) return 'Enter your current password.';
  const problem = passwordProblem(next);
  if (problem) return problem.replace('Password', 'New password');
  if (next !== confirm) return 'The new passwords do not match.';
  if (next === current) return 'Choose a password different from the current one.';
  return null;
}
