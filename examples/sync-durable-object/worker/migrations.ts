// The table of src/db/schema.ts, in drizzle-kit's `durable-sqlite` shape. Generate this with
// `drizzle-kit generate --driver durable-sqlite` in a real app; it is inlined here to stay small.
const init = `CREATE TABLE todos (
  id text PRIMARY KEY NOT NULL,
  title text NOT NULL,
  completed integer DEFAULT false NOT NULL,
  updatedAt integer NOT NULL
);`;

export default { migrations: { "0000_init": init } };
