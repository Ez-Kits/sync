/**
 * What `npx drizzle-kit generate` writes. Both schemas of the guide use this file, so `listId` may
 * be empty here.
 */
export default {
  migrations: {
    "20261226000000_start": `CREATE TABLE \`lists\` (
	\`id\` text PRIMARY KEY,
	\`name\` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE \`todos\` (
	\`id\` text PRIMARY KEY,
	\`listId\` text,
	\`title\` text NOT NULL,
	\`completed\` integer DEFAULT 0 NOT NULL,
	\`updatedAt\` integer NOT NULL,
	CONSTRAINT \`fk_todos_listId_lists_id_fk\` FOREIGN KEY (\`listId\`) REFERENCES \`lists\`(\`id\`) ON DELETE CASCADE
);`,
  },
};
