/** Feature checks: the whole backend on a real MySQL (npm run test:features).
 *  Kept apart from `npm test`, which needs no database. See test-features/README.md. */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/test-features/**/*.test.js'],
  setupFiles: ['<rootDir>/test-features/env.js'],
  globalSetup: '<rootDir>/test-features/createDatabase.js',
  testTimeout: 30_000,
  maxWorkers: 1,
  // The app keeps timers and a DB pool open by design; it has no "stop".
  forceExit: true,
};
