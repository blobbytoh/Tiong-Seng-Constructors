module.exports = {
  preset: '@react-native/jest-preset',
  // The app smoke test mounts the full camera screen, which can be slow on
  // a busy machine.
  testTimeout: 15000,
};
