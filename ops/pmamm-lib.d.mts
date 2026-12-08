// Types for the app's test that checks the keeper and the app derive the same call market ids.
export declare const CALL_MARKET_BASE: bigint;
export declare function callMarketId(poolId: number, roundId: number, leg: number): bigint;
