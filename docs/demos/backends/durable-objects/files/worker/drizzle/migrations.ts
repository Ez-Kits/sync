/** What `npx drizzle-kit generate` writes for the guide's schema. */
export default {
  migrations: {
    "20261226000000_start": `CREATE TABLE \`lists\` (
	\`id\` text PRIMARY KEY,
	\`name\` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE \`todos\` (
	\`id\` text PRIMARY KEY,
	\`list_id\` text NOT NULL,
	\`title\` text NOT NULL,
	\`done\` integer DEFAULT 0 NOT NULL,
	CONSTRAINT \`fk_todos_list_id_lists_id_fk\` FOREIGN KEY (\`list_id\`) REFERENCES \`lists\`(\`id\`) ON DELETE CASCADE
);`,
  },
};
