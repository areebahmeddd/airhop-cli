// Airhop's modules read React Native's __DEV__ flag; a release build is the
// one that ships.

(globalThis as { __DEV__?: boolean }).__DEV__ = false;
