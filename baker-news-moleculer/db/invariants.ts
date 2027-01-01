import type { Transaction } from "./index.ts";

/** Throws an error if the data breaks a rule that must always hold. Reads the data, but never changes it. */
export type InvariantCheck = (tx: Transaction, id: number) => Promise<void>;

/**
 * Changes data, and checks its invariants right before and right after. An error before the change means that the data was
 * already wrong. An error after it means that the change is wrong. Either way the error undoes the whole transaction, so
 * don't catch it inside.
 *
 * Lock the row with `id` first. Otherwise another change between the two checks could be blamed on this one. For new
 * data there is nothing to check before, so call the check alone, after the insert.
 */
export async function keepInvariants<Result>(
  tx: Transaction,
  check: InvariantCheck,
  id: number,
  change: () => Promise<Result>,
): Promise<Result> {
  await check(tx, id);
  const result = await change();
  await check(tx, id);
  return result;
}
