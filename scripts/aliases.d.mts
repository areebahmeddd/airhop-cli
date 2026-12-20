// Types for aliases.mjs, which vitest.config.ts imports.

export interface Alias {
  find: RegExp;
  replacement: string;
}

export declare const cliRoot: string;
export declare const airhopRoot: string;
export declare const shimsRoot: string;
export declare const SHIMS: Record<string, string>;
export declare function airhopAliases(): Alias[];
export declare function shimAliases(): Alias[];
export declare function allAliases(): Alias[];
