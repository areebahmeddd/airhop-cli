// Splits a byte stream into newline-terminated JSON messages.
//
// Bounded, because the other end is a separate process: a line longer than
// the cap is a broken or hostile peer, and the connection is dropped rather
// than buffered without end. The cap leaves room for the largest message the
// API carries, a 1 MiB file as base64 inside its envelope.

export const MAX_LINE_BYTES = 8 * 1024 * 1024;

export class LineTooLongError extends Error {
  constructor() {
    super("Message over the control socket's size limit");
    this.name = "LineTooLongError";
  }
}

export class LineReader {
  private chunks: Buffer[] = [];
  private buffered = 0;

  constructor(private readonly onLine: (line: string) => void) {}

  // Throws LineTooLongError; the caller closes the connection.
  push(chunk: Buffer): void {
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(0x0a, start);
      if (newline === -1) break;
      const piece = chunk.subarray(start, newline);
      const line =
        this.buffered === 0
          ? piece.toString("utf8")
          : Buffer.concat([...this.chunks, piece]).toString("utf8");
      this.chunks = [];
      this.buffered = 0;
      start = newline + 1;
      if (line.trim().length > 0) this.onLine(line);
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      this.buffered += rest.length;
      if (this.buffered > MAX_LINE_BYTES) {
        this.chunks = [];
        this.buffered = 0;
        throw new LineTooLongError();
      }
      this.chunks.push(rest);
    }
  }
}
