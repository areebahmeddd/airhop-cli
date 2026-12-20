// Ink's developer tools, which it loads only when DEV=true. They are not
// shipped, and an ES module bundle cannot leave the import unresolved, so the
// import resolves here and does nothing.

function initialize(): void {}

function connectToDevTools(_options?: unknown): void {}

export default { initialize, connectToDevTools };
