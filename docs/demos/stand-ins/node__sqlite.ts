/** The part of `node:sqlite` that the guide uses, on sql.js. */
import initSqlJs, { type SqlValue } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";

const SQL = await initSqlJs({ locateFile: () => wasmUrl });

/** The files on this "disk", so that an app can close one and open it again. */
const disk = new Map<string, Uint8Array>();

export class DatabaseSync {
  private readonly db;
  private readonly path: string;
  constructor(path: string) {
    this.path = path;
    this.db = new SQL.Database(disk.get(path));
  }
  exec(sql: string) {
    this.db.exec(sql);
  }
  prepare(sql: string) {
    let arrays = false;
    return {
      setReturnArrays: (on: boolean) => void (arrays = on),
      run: (...values: SqlValue[]) => {
        this.db.run(sql, values);
        return { changes: this.db.getRowsModified() };
      },
      all: (...values: SqlValue[]) => {
        const statement = this.db.prepare(sql, values);
        const rows = [];
        while (statement.step()) rows.push(arrays ? statement.get() : statement.getAsObject());
        statement.free();
        return rows;
      },
    };
  }
  close() {
    if (this.path !== ":memory:") disk.set(this.path, this.db.export());
    this.db.close();
  }
}
