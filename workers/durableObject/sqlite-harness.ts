// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Real SQLite test harness for MailboxDO (tests only).
 *
 * Wraps Node's built-in `node:sqlite` in the subset of the Durable Object
 * `ctx.storage.sql` API that Drizzle's durable-sqlite driver and the DO's raw
 * queries use, so listing/count SQL can be exercised for real in plain Node.
 */
import { createRequire } from "node:module";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
	DatabaseSync: new (location: string) => any;
};

function makeCursor(rows: Record<string, unknown>[]) {
	return {
		[Symbol.iterator]: () => rows[Symbol.iterator](),
		toArray: () => rows,
		raw: () => ({ toArray: () => rows.map((row) => Object.values(row)) }),
		next: () => rows[Symbol.iterator]().next(),
	};
}

export function makeSqliteState() {
	const db = new DatabaseSync(":memory:");
	const sql = {
		exec(query: string, ...params: unknown[]) {
			const trimmed = query.trim();
			if (/^(select|with|pragma)\b/i.test(trimmed)) {
				return makeCursor(db.prepare(query).all(...params));
			}
			if (params.length > 0) db.prepare(query).run(...params);
			else db.exec(query);
			return makeCursor([]);
		},
	};
	const storage = {
		sql,
		transactionSync: <T>(fn: () => T): T => {
			db.exec("BEGIN");
			try {
				const result = fn();
				db.exec("COMMIT");
				return result;
			} catch (e) {
				try {
					db.exec("ROLLBACK");
				} catch {
					// ignore rollback errors
				}
				throw e;
			}
		},
		setAlarm: async () => {},
		deleteAlarm: async () => {},
	};
	const state = {
		storage,
		getWebSockets: () => [],
		acceptWebSocket: () => {},
		waitUntil: () => {},
	};
	return { state, db };
}
