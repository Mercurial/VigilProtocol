// Pure display constants shared by the landing/how pages and the app.
// Kept free of chain-library imports so `/` and `/how` stay small.

export const LOVELACE_PER_ADA = 1_000_000n
export const DEPOSIT_LOVELACE = 2_000_000n
/** Illustrative fallback minimum for static examples and demo mode; live accounts supply computed `minFeeLovelace`. */
export const MIN_WITHDRAWAL_FEE = 1_000_000n
export const MIN_DEPOSIT = 5_000_000n
export const KEEP_IN_WALLET = 5_000_000n
export const MIN_WALLET_TO_OPEN = 3_000_000n

/** Static illustrative withdrawal figures for `/` and `/how` (verified against `vigilFee` in unit tests). */
export const EXAMPLE_REWARDS_LOVELACE = 61_730_215n
export const EXAMPLE_FEE_LOVELACE = 3_086_511n
export const SMALL_EXAMPLE_REWARDS_LOVELACE = 8_000_000n
export const SMALL_EXAMPLE_FEE_LOVELACE = 1_000_000n
