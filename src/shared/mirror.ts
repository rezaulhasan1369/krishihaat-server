import type { Query, Schema } from "mongoose";

/**
 * The assignment names some fields differently from the names this project (and the already-deployed production API)
 * uses: e.g. users.isVerified vs users.verified, orders.paymentStatus vs orders.paymentState.
 * Renaming would break the live production code that shares this database, so the assignment-named field is stored
 * ADDITIVELY and kept in step with its legacy counterpart by this plugin:
 *   - on document validation (create / save), and
 *   - on every updateOne / updateMany / findOneAndUpdate that sets the legacy field.
 * scripts/db-integrity.ts asserts that each pair agrees (invariants D21–D25), and scripts/migrate-r1.ts backfills history.
 */
export function mirrorFields(schema: Schema, pairs: ReadonlyArray<readonly [legacy: string, assignment: string]>): void {
  schema.pre("validate", function () {
    for (const [from, to] of pairs) if (this.get(from) !== undefined) this.set(to, this.get(from));
  });
  const onUpdate = function (this: Query<unknown, unknown>) {
    const u = this.getUpdate() as Record<string, Record<string, unknown> & unknown> | unknown[] | null;
    if (!u || Array.isArray(u)) return;
    const set = (u.$set ?? {}) as Record<string, unknown>;
    const onInsert = u.$setOnInsert as Record<string, unknown> | undefined;
    for (const [from, to] of pairs) {
      if (onInsert && onInsert[from] !== undefined) onInsert[to] = onInsert[from]; // upserts (seed scripts)
      const value = from in set ? set[from] : (u as Record<string, unknown>)[from];
      if (value === undefined) continue;
      set[to] = value;
      u.$set = set;
    }
  };
  schema.pre(["updateOne", "updateMany", "findOneAndUpdate"], onUpdate);
}
