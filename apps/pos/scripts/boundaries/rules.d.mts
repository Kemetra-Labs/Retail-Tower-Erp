// RT-1712: types for rules.mjs, so the TypeScript unit test is type-checked and lint-clean.

export declare const BOUNDARY_EXCEPTIONS: Readonly<Record<string, readonly string[]>>;

export declare function boundaryConfigs(): Array<Record<string, unknown>>;
