// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import type { Env } from "../types";
import type { ScheduledAttachmentMeta } from "./scheduled";

type SqlLike = { exec(query: string, ...params: unknown[]): Iterable<unknown> };

export interface MailboxPurgeAttachments {
	email_id: string;
	id: string;
	filename: string;
}

export interface MailboxPurgeResult {
	attachments: MailboxPurgeAttachments[];
	/** R2 keys of attachments held by pending/failed scheduled sends. */
	scheduledAttachmentKeys: string[];
}

interface PurgeTargets extends MailboxPurgeResult {
	/** Every R2 object belonging to the mailbox: normal attachments plus scheduled-send blobs. */
	r2Keys: string[];
}

/** Collect the R2 keys and attachment metadata a mailbox currently owns. */
export function collectMailboxPurgeTargets(sql: SqlLike): PurgeTargets {
	const attachments = [
		...sql.exec(`SELECT email_id, id, filename FROM attachments`),
	] as MailboxPurgeAttachments[];
	const scheduledAttachmentKeys: string[] = [];
	for (const row of [...sql.exec(`SELECT payload FROM scheduled_emails`)] as { payload: string }[]) {
		try {
			const parsed = JSON.parse(row.payload) as { attachments?: ScheduledAttachmentMeta[] };
			for (const att of parsed.attachments ?? []) {
				if (typeof att?.key === "string") scheduledAttachmentKeys.push(att.key);
			}
		} catch {
			// Malformed scheduled payload: nothing to clean up.
		}
	}
	return {
		attachments,
		scheduledAttachmentKeys,
		r2Keys: [
			...attachments.map((a) => `attachments/${a.email_id}/${a.id}/${a.filename}`),
			...scheduledAttachmentKeys,
		],
	};
}

/** Delete R2 keys in batches of 1000 (the R2 delete limit). */
export async function deletePurgeKeys(bucket: Env["BUCKET"], keys: string[]): Promise<void> {
	for (let i = 0; i < keys.length; i += 1000) {
		await bucket.delete(keys.slice(i, i + 1000));
	}
}

export interface PurgeDeps {
	sql: SqlLike;
	bucket: Env["BUCKET"];
	/** Wipe the Durable Object's SQLite/SQL storage (ctx.storage.deleteAll). */
	deleteAll: () => Promise<void>;
	/** Recreate the empty schema after the wipe (migrations + FTS setup). */
	reset: () => void;
}

/**
 * Purge a mailbox's attachments and Durable Object state.
 *
 * R2 blobs are removed BEFORE storage is wiped: if R2 deletion fails, the DO still holds the
 * attachment rows and scheduled payloads, so the mailbox delete can be retried and will find
 * the same keys again instead of reporting success while blobs are stranded.
 */
export async function purgeMailbox(deps: PurgeDeps): Promise<MailboxPurgeResult> {
	const { attachments, scheduledAttachmentKeys, r2Keys } = collectMailboxPurgeTargets(deps.sql);
	if (r2Keys.length > 0) await deletePurgeKeys(deps.bucket, r2Keys);
	await deps.deleteAll();
	deps.reset();
	return { attachments, scheduledAttachmentKeys };
}
