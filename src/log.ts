// Diagnostics, one line each, to stderr unless something else owns the
// terminal.
//
// Lines carry what happened to the node (a radio refusing, a relay dropping),
// never what people said: no keys, no message text, no file names a peer
// chose. The daemon's stderr is journald under systemd, which adds its own
// timestamps, so lines carry none.

export type LogLevel = "error" | "warn" | "info" | "debug";

const RANK: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

const LOG_LEVELS: readonly LogLevel[] = ["error", "warn", "info", "debug"];

export interface Logger {
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
  debug(message: string): void;
}

type Sink = (line: string) => void;

let threshold: LogLevel = "warn";
let sink: Sink = (line) => {
  process.stderr.write(`${line}\n`);
};

export function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

export function setLogLevel(level: LogLevel): void {
  threshold = level;
}

// The chat screen takes the terminal over while it runs, so it routes lines
// to itself instead; the returned function puts stderr back.
export function setLogSink(next: Sink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

export function createLogger(scope: string): Logger {
  const write =
    (level: LogLevel) =>
    (message: string): void => {
      if (RANK[level] > RANK[threshold]) return;
      sink(`${level} ${scope}: ${message}`);
    };
  return {
    error: write("error"),
    warn: write("warn"),
    info: write("info"),
    debug: write("debug"),
  };
}

// A thrown value as one line of text, never a stack trace.
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// A filesystem error's code (ENOSPC, EACCES), for a line that must not carry
// the paths Node puts in the message.
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unknown";
}
