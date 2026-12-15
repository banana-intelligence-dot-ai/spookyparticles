/**
 * A chainable stand-in for the drizzle client in unit tests. Every builder method returns the same
 * chain; awaiting it asks the handler for rows. The handler sees which table and what was written,
 * so a test can answer selects and check inserts and updates without a database.
 */
export type FakeOp = { op: "select" | "insert" | "update" | "delete"; table: unknown; values?: unknown; set?: unknown };
export type FakeHandler = (q: FakeOp) => unknown[] | Promise<unknown[]>;

export function fakeDb(handler: FakeHandler) {
  const ops: FakeOp[] = [];
  const chain = (q: FakeOp): unknown => {
    const proxy: unknown = new Proxy(() => {}, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
            ops.push(q);
            Promise.resolve().then(() => handler(q)).then(resolve, reject);
          };
        }
        return (...args: unknown[]) => {
          if (prop === "from") q.table = args[0];
          if (prop === "values") q.values = args[0];
          if (prop === "set") q.set = args[0];
          return proxy;
        };
      },
    });
    return proxy;
  };
  const self = (): unknown => db;
  const db = {
      select: () => chain({ op: "select", table: null }),
      selectDistinct: () => chain({ op: "select", table: null }),
      insert: (table: unknown) => chain({ op: "insert", table }),
      update: (table: unknown) => chain({ op: "update", table }),
      delete: (table: unknown) => chain({ op: "delete", table }),
      /** Runs the callback on this same fake, so its ops are recorded; the callback gets the db as `tx`. */
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(self()),
  };
  return { ops, db };
}
