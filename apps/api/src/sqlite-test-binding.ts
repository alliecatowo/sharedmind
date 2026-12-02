import type { DatabaseSync, SQLInputValue } from "node:sqlite";

export function sqliteBinding(db: DatabaseSync) {
  function prepare(sql: string, bindings: SQLInputValue[] = []) {
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async (column?: string) => {
        const row = db.prepare(sql).get(...bindings);
        return column ? (row?.[column] ?? null) : (row ?? null);
      },
      all: async () => evaluate(),
      run: async () => evaluate(),
      raw: async () => {
        const statement = db.prepare(sql);
        statement.setReturnArrays(true);
        return statement.all(...bindings);
      },
      evaluate,
    };
    function evaluate() {
      const statement = db.prepare(sql);
      const results = statement.columns().length
        ? statement.all(...bindings)
        : (statement.run(...bindings), []);
      const changes = db.prepare("SELECT changes() AS count").get()?.count;
      return { success: true, results, meta: { changes } };
    }
  }
  return {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      db.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.evaluate());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}
