import { statSync } from "node:fs";

export function fileMode(file: string): number {
  return statSync(file).mode & 0o777;
}
