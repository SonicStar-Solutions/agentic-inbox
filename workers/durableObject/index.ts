// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { DurableObject } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { eq, ne, and, or, asc, desc, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import * as schema from "../db/schema";
import { Folders } from "../../shared/folders";
import type { Env } from "../types";
import { applyMigrations, mailboxMigrations } from "./migrations";
import { splitLikeTerm } from "../lib/search";
import { buildFtsQuery, FTS_SETUP_STATEMENTS } from "../lib/fts";
import { buildReferencesChain, buildThreadingHeaders, generateMessageId, resolveOriginalEmail, senderNameOf, validateSender } from "../lib/email-helpers";
import { deliverRaw } from "../lib/send";
import { aliasesOf } from "../lib/aliases";
import { readMailboxSettings } from "../lib/mailbox-settings";
import {
	deleteScheduledAttachments,
	finalizeScheduledSend,
	loadScheduledAttachments,
	type ScheduleRequest,
	type ScheduledAttachmentMeta,
	type ScheduledEmailSummary,
} from "../lib/scheduled";
import { purgeMailbox } from "../lib/mailbox-purge";
import { storeAttachments } from "../lib/attachments";
import type { EmailFull } from "../lib/schemas";
import { attachLabels, labelIdFromName, MAX_LABELS, type Label, type LabelColor, type LabelWithCount } from "../lib/labels";
import { buildBulkWhere, type BulkRequest } from "../lib/bulk";
import { buildContacts, type Contact, type ContactSource } from "../lib/contacts";
import { resolveSnoozeFolder, SNOOZE_FOLDER, type SnoozeSummary } from "../lib/snooze";
import { IDEMPOTENCY_TTL_MS, type IdempotencyClaim } from "../lib/idempotency";

/**
 * SQL expression to normalize email subjects by stripping common
 * reply/forward prefixes (Re:, Fwd:, FW:, AW:, WG:, Réf:, SV:).
 * Used for conversation grouping. Hardcoded to the `subject` column.
 */
const NORMALIZED_SUBJECT_SQL = `LOWER(TRIM(
	REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
		LOWER(subject),
		'aw: ', ''), 'wg: ', ''), 'réf: ', ''), 'sv: ', ''),
		're: ', ''), 'fwd: ', ''), 'fw: ', '')
))`;

const ALLOWED_SORT_COLUMNS = [
	"id",
	"subject",
	"sender",
	"recipient",
	"date",
	"read",
	"starred",
] as const;

type SortColumn = (typeof ALLOWED_SORT_COLUMNS)[number];

/**
 * Map SortColumn string names to Drizzle column references for safe
 * ORDER BY construction (no string interpolation into SQL).
 */
const SORT_COLUMN_MAP = {
	id: schema.emails.id,
	subject: schema.emails.subject,
	sender: schema.emails.sender,
	recipient: schema.emails.recipient,
	date: schema.emails.date,
	read: schema.emails.read,
	starred: schema.emails.starred,
} satisfies Record<SortColumn, typeof schema.emails[keyof typeof schema.emails]>;

interface SearchFilterOptions {
	query: string;
	folder?: string;
	from?: string;
	to?: string;
	subject?: string;
	date_start?: string;
	date_end?: string;
	is_read?: boolean;
	is_starred?: boolean;
	has_attachment?: boolean;
	/** One result per conversation (the newest matching message), with the number of matches. */
	group_by_thread?: boolean;
}

/** Keyset position: only rows strictly older than this (date, then id) are returned. */
export interface BeforeCursor {
	date: string;
	id: string;
}

interface GetEmailsOptions {
	folder?: string;
	thread_id?: string;
	page?: number;
	limit?: number;
	sortColumn?: SortColumn;
	sortDirection?: "ASC" | "DESC";
	/** Newest-first keyset paging, used by the domain-wide merged list. Ignores `page`. */
	before?: BeforeCursor;
}

interface EmailData {
	id: string;
	subject: string;
	sender: string;
	sender_name?: string | null;
	reply_to?: string | null;
	recipient: string;
	cc?: string | null;
	bcc?: string | null;
	date: string;
	body: string;
	read?: boolean;
	starred?: boolean;
	in_reply_to?: string | null;
	email_references?: string | null;
	thread_id?: string | null;
	message_id?: string | null;
	raw_headers?: string | null;
}

interface AttachmentData {
	id: string;
	email_id: string;
	filename: string;
	mimetype: string;
	size: number;
	content_id?: string | null;
	disposition?: string | null;
}

export class MailboxDO extends DurableObject<Env> {
	declare __DURABLE_OBJECT_BRAND: never;
	db: ReturnType<typeof drizzle>;

	constructor(state: DurableObjectState, env: Env) {
		super(state, env);
		this.db = drizzle(this.ctx.storage, { schema });
		applyMigrations(this.ctx.storage.sql, mailboxMigrations, this.ctx.storage);
		this.#fts = this.#setupFts();
	}

	// ── Live updates (#89) ─────────────────────────────────────────

	/** Browsers connect here (via /api/v1/mailboxes/:id/events) to hear about changes. */
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
			return new Response("Expected a WebSocket upgrade", { status: 426 });
		}
		const pair = new WebSocketPair();
		// Hibernation API: the object can be evicted while sockets stay connected.
		this.ctx.acceptWebSocket(pair[1]);
		return new Response(null, { status: 101, webSocket: pair[0] });
	}

	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		// Keep-alive from the client
		if (message === "ping") ws.send("pong");
	}

	async webSocketClose(ws: WebSocket, code: number): Promise<void> {
		try {
			ws.close(code === 1005 ? 1000 : code);
		} catch {
			// already closed
		}
	}

	/** Tell connected browsers that something changed so they refetch. Never throws. */
	#notify(scope: "emails" | "folders" | "scheduled" | "all"): void {
		try {
			const sockets = this.ctx.getWebSockets();
			if (sockets.length === 0) return;
			const message = JSON.stringify({ type: "changed", scope });
			for (const ws of sockets) {
				try {
					ws.send(message);
				} catch {
					// a socket that just closed
				}
			}
		} catch {
			// notifications are best effort
		}
	}

	/** True when the FTS5 index exists and search can use it (#89). */
	#fts = false;

	/**
	 * Create the full-text index if it isn't there yet. All-or-nothing, and never
	 * fatal: if FTS5 is unavailable the mailbox still works and search falls back
	 * to LIKE.
	 */
	#setupFts(): boolean {
		try {
			const sql = this.ctx.storage.sql;
			const exists = [...sql.exec(`SELECT 1 FROM sqlite_master WHERE name = 'emails_fts'`)].length > 0;
			if (!exists) {
				this.ctx.storage.transactionSync(() => {
					for (const statement of FTS_SETUP_STATEMENTS) sql.exec(statement);
				});
			}
			return true;
		} catch (e) {
			console.error("Full-text index unavailable, falling back to LIKE search:", (e as Error).message);
			return false;
		}
	}

	// ── Email CRUD (Drizzle) ───────────────────────────────────────

	async getEmails(options: GetEmailsOptions = {}) {
		const {
			folder,
			thread_id,
			page = 1,
			limit: rawLimit = 25,
			sortColumn: rawSortColumn = "date",
			sortDirection = "DESC",
			before,
		} = options;

		// Cap pagination limit to prevent unbounded queries
		const limit = Math.min(Math.max(rawLimit, 1), 100);

		const sortColumn: SortColumn = ALLOWED_SORT_COLUMNS.includes(
			rawSortColumn as SortColumn,
		)
			? rawSortColumn
			: "date";

		const offset = before ? 0 : (page - 1) * limit;

		// The hidden snooze folder is never listed, even when requested by id/name or unfiltered.
		const conditions: SQL[] = [ne(schema.emails.folder_id, SNOOZE_FOLDER)];
		if (folder) {
			conditions.push(
				sql`${schema.emails.folder_id} = (SELECT id FROM folders WHERE name = ${folder} OR id = ${folder} LIMIT 1)`,
			);
		}
		if (thread_id) {
			conditions.push(eq(schema.emails.thread_id, thread_id));
		}
		if (before) {
			conditions.push(
				sql`(${schema.emails.date} < ${before.date} OR (${schema.emails.date} = ${before.date} AND ${schema.emails.id} < ${before.id}))`,
			);
		}

		const orderCol = SORT_COLUMN_MAP[sortColumn];
		const orderDir = sortDirection === "ASC" ? asc(orderCol) : desc(orderCol);

		const result = this.db
			.select({
				id: schema.emails.id,
				subject: schema.emails.subject,
				sender: schema.emails.sender,
				sender_name: schema.emails.sender_name,
				recipient: schema.emails.recipient,
				cc: schema.emails.cc,
				bcc: schema.emails.bcc,
				date: schema.emails.date,
				read: schema.emails.read,
				starred: schema.emails.starred,
				in_reply_to: schema.emails.in_reply_to,
				email_references: schema.emails.email_references,
				thread_id: schema.emails.thread_id,
				folder_id: schema.emails.folder_id,
				snippet: sql<string>`SUBSTR(${schema.emails.body}, 1, 300)`,
			})
			.from(schema.emails)
			.where(conditions.length > 0 ? and(...conditions) : undefined)
			// id breaks date ties the same way the merged domain list does, so paging is stable.
			.orderBy(orderDir, sortDirection === "ASC" ? asc(schema.emails.id) : desc(schema.emails.id))
			.limit(limit)
			.offset(offset)
			.all();

		return result.map((email) => ({
			...email,
			read: !!email.read,
			starred: !!email.starred,
		}));
	}

	/**
	 * Count total emails matching the given filters (for pagination).
	 */
	async countEmails(options: { folder?: string; thread_id?: string } = {}) {
		const { folder, thread_id } = options;
		const conditions: string[] = [`folder_id != '${SNOOZE_FOLDER}'`];
		const params: (string | number)[] = [];

		if (folder) {
			conditions.push(
				"folder_id = (SELECT id FROM folders WHERE name = ?1 OR id = ?1 LIMIT 1)",
			);
			params.push(folder);
		}

		if (thread_id) {
			conditions.push(`thread_id = ?${params.length + 1}`);
			params.push(thread_id);
		}

		const where =
			conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
		const row = [
			...this.ctx.storage.sql.exec(
				`SELECT COUNT(*) as total FROM emails ${where}`,
				...params,
			),
		][0] as { total: number } | undefined;

		return row?.total ?? 0;
	}

	// ── Threaded queries (raw SQL — too complex for Drizzle's builder) ──

	async getThreadedEmails(options: GetEmailsOptions = {}) {
		const {
			folder,
			page = 1,
			limit: rawLimit = 25,
			before,
		} = options;
		const limit = Math.min(Math.max(rawLimit, 1), 100);

		if (!folder) {
			// Fallback to regular getEmails if no folder specified
			return this.getEmails(options);
		}

		const offset = before ? 0 : (page - 1) * limit;
		// ?4/?5 are the keyset position; NULL means "first page", so one statement serves both.
		const beforeDate = before?.date ?? null;
		const beforeId = before?.id ?? null;

		// Thread grouping strategy:
		// For DRAFT folder: group by in_reply_to (the email being replied to).
		//   This ensures reply-drafts to different emails stay separate, even if
		//   they share a thread_id or subject. New drafts (no in_reply_to) each
		//   get their own group via their unique id.
		// For other folders:
		//   1. Primary: group by thread_id (from email threading headers)
		//   2. Fallback: group by normalized subject (strips Re:/Fwd:/FW: prefixes)
		//      for legacy emails that lack threading headers (thread_id IS NULL).
		const isDraftFolder = folder === Folders.DRAFT;

		if (isDraftFolder) {
			const result = this.ctx.storage.sql.exec(
				`WITH
				folder_emails AS (
					SELECT *,
						COALESCE(in_reply_to, id) as draft_group_key
					FROM emails
					WHERE folder_id = (SELECT id FROM folders WHERE name = ?1 OR id = ?1 LIMIT 1)
						AND folder_id != 'snoozed'
				),
				draft_stats AS (
					SELECT
						draft_group_key,
						COUNT(*) as thread_count,
						SUM(CASE WHEN read = 0 THEN 1 ELSE 0 END) as thread_unread_count,
						GROUP_CONCAT(DISTINCT sender) as participants
					FROM folder_emails
					GROUP BY draft_group_key
				),
				latest_per_group AS (
					SELECT
						fe.*,
						ROW_NUMBER() OVER (
							PARTITION BY fe.draft_group_key
							ORDER BY fe.date DESC
						) as rn
					FROM folder_emails fe
				)
				SELECT
					lp.id, lp.subject, lp.sender, lp.sender_name, lp.recipient, lp.date,
					lp.read, lp.starred, lp.thread_id, lp.folder_id,
					lp.in_reply_to, lp.email_references,
					SUBSTR(lp.body, 1, 300) as snippet,
					ds.thread_count, ds.thread_unread_count, ds.participants
				FROM latest_per_group lp
				JOIN draft_stats ds ON lp.draft_group_key = ds.draft_group_key
				WHERE lp.rn = 1
					AND (?4 IS NULL OR lp.date < ?4 OR (lp.date = ?4 AND lp.id < ?5))
				ORDER BY lp.date DESC, lp.id DESC
				LIMIT ?2 OFFSET ?3`,
				folder, limit, offset, beforeDate, beforeId
			);

			const rows = [...result];
			return rows.map((row: any) => ({
				...row,
				read: !!row.read,
				starred: !!row.starred,
				thread_count: row.thread_count || 1,
				thread_unread_count: row.thread_unread_count || 0,
				participants: row.participants || row.sender,
			}));
		}

		// Non-draft folders: full threading logic
		const result = this.ctx.storage.sql.exec(
			`WITH
			folder_emails AS (
				SELECT *,
					COALESCE(thread_id, id) as raw_thread_id,
					${NORMALIZED_SUBJECT_SQL} as normalized_subject
				FROM emails
				WHERE folder_id = (SELECT id FROM folders WHERE name = ?1 OR id = ?1 LIMIT 1)
					AND folder_id != 'snoozed'
			),
			thread_to_conversation AS (
				SELECT
					raw_thread_id,
					normalized_subject,
					CASE
						WHEN thread_id IS NOT NULL THEN raw_thread_id
						ELSE MIN(raw_thread_id) OVER (PARTITION BY normalized_subject)
					END as conversation_id
				FROM folder_emails
				GROUP BY raw_thread_id, normalized_subject, thread_id
			),
			all_emails_with_conversation AS (
				SELECT
					e.*,
					COALESCE(tc.conversation_id, COALESCE(e.thread_id, e.id)) as conversation_id
				FROM emails e
				LEFT JOIN thread_to_conversation tc
					ON COALESCE(e.thread_id, e.id) = tc.raw_thread_id
				WHERE e.folder_id != 'snoozed'
			),
			conversation_stats AS (
				SELECT
					conversation_id,
					COUNT(*) as thread_count,
					SUM(CASE WHEN read = 0 THEN 1 ELSE 0 END) as thread_unread_count,
					SUM(CASE WHEN read = 1 THEN 1 ELSE 0 END) as thread_read_count,
					GROUP_CONCAT(DISTINCT sender) as participants,
					SUM(CASE WHEN folder_id = (SELECT id FROM folders WHERE name = 'draft' LIMIT 1) THEN 1 ELSE 0 END) as has_draft
				FROM all_emails_with_conversation
				WHERE conversation_id IN (
					SELECT DISTINCT conversation_id FROM all_emails_with_conversation
					WHERE folder_id = (SELECT id FROM folders WHERE name = ?1 OR id = ?1 LIMIT 1)
						AND folder_id != 'snoozed'
				)
				GROUP BY conversation_id
			),
			latest_message_per_conversation AS (
				SELECT
					conversation_id,
					folder_id,
					ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY date DESC) as rn
				FROM all_emails_with_conversation
			),
			latest_in_folder AS (
				SELECT
					fe.*,
					COALESCE(tc.conversation_id, fe.raw_thread_id) as conversation_id,
					ROW_NUMBER() OVER (
						PARTITION BY COALESCE(tc.conversation_id, fe.raw_thread_id)
						ORDER BY fe.date DESC
					) as rn
				FROM folder_emails fe
				LEFT JOIN thread_to_conversation tc
					ON fe.raw_thread_id = tc.raw_thread_id
			)
			SELECT
				lif.id, lif.subject, lif.sender, lif.sender_name, lif.recipient, lif.date,
				lif.read, lif.starred, lif.thread_id, lif.folder_id,
				lif.in_reply_to, lif.email_references,
				SUBSTR(lif.body, 1, 300) as snippet,
				cs.thread_count, cs.thread_unread_count, cs.participants,
				CASE WHEN lmc.folder_id != (SELECT id FROM folders WHERE name = 'sent' LIMIT 1)
					AND lmc.folder_id != (SELECT id FROM folders WHERE name = 'draft' LIMIT 1)
					AND cs.thread_read_count > 0
					THEN 1 ELSE 0 END as needs_reply,
				CASE WHEN cs.has_draft > 0 THEN 1 ELSE 0 END as has_draft
			FROM latest_in_folder lif
			JOIN conversation_stats cs ON lif.conversation_id = cs.conversation_id
			LEFT JOIN latest_message_per_conversation lmc
				ON lmc.conversation_id = lif.conversation_id AND lmc.rn = 1
			WHERE lif.rn = 1
				AND (?4 IS NULL OR lif.date < ?4 OR (lif.date = ?4 AND lif.id < ?5))
			ORDER BY lif.date DESC, lif.id DESC
			LIMIT ?2 OFFSET ?3`,
			folder, limit, offset, beforeDate, beforeId
		);

		const rows = [...result];
		return rows.map((row: any) => ({
			...row,
			read: !!row.read,
			starred: !!row.starred,
			thread_count: row.thread_count || 1,
			thread_unread_count: row.thread_unread_count || 0,
			participants: row.participants || row.sender,
			needs_reply: !!row.needs_reply,
			has_draft: !!row.has_draft,
		}));
	}

	/**
	 * Count threaded conversations in a folder (for pagination).
	 * Returns the number of conversation groups, not individual emails.
	 */
	async countThreadedEmails(folder: string) {
		const isDraftFolder = folder === Folders.DRAFT;

		if (isDraftFolder) {
			const row = [
				...this.ctx.storage.sql.exec(
					`SELECT COUNT(DISTINCT COALESCE(in_reply_to, id)) as total
					 FROM emails
					 WHERE folder_id = (SELECT id FROM folders WHERE name = ?1 OR id = ?1 LIMIT 1)
						AND folder_id != 'snoozed'`,
					folder,
				),
			][0] as { total: number } | undefined;
			return row?.total ?? 0;
		}

		const row = [
			...this.ctx.storage.sql.exec(
				`WITH
				folder_emails AS (
					SELECT
						COALESCE(thread_id, id) as raw_thread_id,
						thread_id,
					${NORMALIZED_SUBJECT_SQL} as normalized_subject
					FROM emails
					WHERE folder_id = (SELECT id FROM folders WHERE name = ?1 OR id = ?1 LIMIT 1)
						AND folder_id != 'snoozed'
				),
				thread_to_conversation AS (
					SELECT
						raw_thread_id,
						CASE
							WHEN thread_id IS NOT NULL THEN raw_thread_id
							WHEN normalized_subject != '' THEN MIN(raw_thread_id) OVER (PARTITION BY normalized_subject)
							ELSE raw_thread_id
						END as conversation_id
					FROM folder_emails
					GROUP BY raw_thread_id, normalized_subject, thread_id
				)
				SELECT COUNT(DISTINCT conversation_id) as total
				FROM thread_to_conversation`,
				folder,
			),
		][0] as { total: number } | undefined;
		return row?.total ?? 0;
	}

	// ── Single email operations (Drizzle) ──────────────────────────

	async getEmail(id: string) {
		const email = this.db
			.select()
			.from(schema.emails)
			.where(eq(schema.emails.id, id))
			.get();

		if (!email) return null;

		const emailAttachments = this.db
			.select()
			.from(schema.attachments)
			.where(eq(schema.attachments.email_id, id))
			.all();

		return {
			...email,
			read: !!email.read,
			starred: !!email.starred,
			attachments: emailAttachments,
		};
	}

	/**
	 * Fetch all emails in a thread with full bodies and attachments in
	 * two queries (one for emails, one for attachments) instead of
	 * N+1 individual getEmail calls.
	 */
	async getThreadEmails(threadId: string) {
		const emailRows = [
			...this.ctx.storage.sql.exec(
				`SELECT * FROM emails WHERE thread_id = ?1 ORDER BY date ASC`,
				threadId,
			),
		] as any[];

		if (emailRows.length === 0) return [];

		const emailIds = emailRows.map((e) => e.id as string);

		// Batch-fetch all attachments for the thread in a single query
		const placeholders = emailIds.map((_, i) => `?${i + 1}`).join(",");
		const attachmentRows = [
			...this.ctx.storage.sql.exec(
				`SELECT * FROM attachments WHERE email_id IN (${placeholders})`,
				...emailIds,
			),
		] as any[];

		// Group attachments by email_id
		const attachmentsByEmail = new Map<string, any[]>();
		for (const att of attachmentRows) {
			const list = attachmentsByEmail.get(att.email_id) || [];
			list.push(att);
			attachmentsByEmail.set(att.email_id, list);
		}

		return emailRows.map((email) => ({
			...email,
			read: !!email.read,
			starred: !!email.starred,
			attachments: attachmentsByEmail.get(email.id) || [],
		}));
	}

	async updateEmail(
		id: string,
		{ read, starred }: { read?: boolean; starred?: boolean },
	) {
		this.#notify("emails");
		const data: { read?: number; starred?: number } = {};
		if (read !== undefined) {
			data.read = read ? 1 : 0;
		}
		if (starred !== undefined) {
			data.starred = starred ? 1 : 0;
		}

		if (Object.keys(data).length === 0) {
			return this.getEmail(id);
		}

		this.db
			.update(schema.emails)
			.set(data)
			.where(eq(schema.emails.id, id))
			.run();

		return this.getEmail(id);
	}

	async markThreadRead(threadId: string) {
		this.#notify("emails");
		this.ctx.storage.sql.exec(
			`UPDATE emails SET read = 1 WHERE thread_id = ? AND read = 0`,
			threadId,
		);
		return { threadId, markedRead: true };
	}

	async deleteEmail(id: string) {
		this.#notify("emails");
		const email = this.db
			.select({ id: schema.emails.id })
			.from(schema.emails)
			.where(eq(schema.emails.id, id))
			.get();

		if (!email) return null;

		const emailAttachments = this.db
			.select({
				id: schema.attachments.id,
				filename: schema.attachments.filename,
			})
			.from(schema.attachments)
			.where(eq(schema.attachments.email_id, id))
			.all();

		this.db
			.delete(schema.emails)
			.where(eq(schema.emails.id, id))
			.run();

		// A deleted snoozed email must not leave a stale snooze row (or a live alarm for it).
		const snoozed = Number(
			([...this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM snoozed_emails WHERE email_id = ?`, id)][0] as { n: number } | undefined)?.n ?? 0,
		);
		if (snoozed > 0) {
			this.ctx.storage.sql.exec(`DELETE FROM snoozed_emails WHERE email_id = ?`, id);
			await this.#armAlarm();
		}

		return emailAttachments;
	}

	/**
	 * Retention: permanently delete every message dated before [cutoffIso], in any folder except
	 * Drafts (a draft is work in progress, not mail that has aged out). Returns how many went and
	 * their attachment keys so the caller can remove the blobs from R2.
	 */
	async purgeOlderThan(cutoffIso: string): Promise<{ deleted: number; attachments: { email_id: string; id: string; filename: string }[] }> {
		const sql = this.ctx.storage.sql;
		const where = `date < ?1 AND folder_id != '${Folders.DRAFT}'`;
		const attachments = [
			...sql.exec(
				`SELECT email_id, id, filename FROM attachments WHERE email_id IN (SELECT id FROM emails WHERE ${where})`,
				cutoffIso,
			),
		] as unknown as { email_id: string; id: string; filename: string }[];
		const deleted = Number(([...sql.exec(`SELECT COUNT(*) AS n FROM emails WHERE ${where}`, cutoffIso)][0] as { n: number }).n);
		if (deleted === 0) return { deleted: 0, attachments: [] };
		sql.exec(`DELETE FROM emails WHERE ${where}`, cutoffIso);
		// Retention can remove a snoozed email; drop its snooze row so no stale alarm/listing remains.
		sql.exec(`DELETE FROM snoozed_emails WHERE email_id NOT IN (SELECT id FROM emails)`);
		await this.#armAlarm();
		this.#notify("emails");
		return { deleted, attachments };
	}

	async getAttachment(id: string) {
		return (
			this.db
				.select()
				.from(schema.attachments)
				.where(eq(schema.attachments.id, id))
				.get() ?? null
		);
	}

	// ── Folders (Drizzle) ──────────────────────────────────────────

	async getFolders() {
		const result = this.db
			.select({
				id: schema.folders.id,
				name: schema.folders.name,
				unreadCount: sql<number>`COALESCE(SUM(CASE WHEN ${schema.emails.read} = 0 THEN 1 ELSE 0 END), 0)`.mapWith(Number),
			})
			.from(schema.folders)
			.leftJoin(schema.emails, eq(schema.emails.folder_id, schema.folders.id))
			.groupBy(schema.folders.id, schema.folders.name)
			.all();
		// The snooze holding folder is an implementation detail; it is never listed as a folder.
		return result.filter((folder) => folder.id !== SNOOZE_FOLDER);
	}

	async createFolder(id: string, name: string, is_deletable: number = 1) {
		this.#notify("folders");
		try {
			const result = this.db
				.insert(schema.folders)
				.values({ id, name, is_deletable })
				.returning({ id: schema.folders.id, name: schema.folders.name })
				.get();
			return { ...result, unreadCount: 0 };
		} catch (e: unknown) {
			if (e instanceof Error && e.message.includes("UNIQUE constraint failed")) {
				return null;
			}
			throw e;
		}
	}

	async updateFolder(id: string, name: string) {
		this.#notify("folders");
		// Only custom folders can be renamed; Inbox, Sent, etc. keep their names (#89).
		const existing = this.db
			.select({ is_deletable: schema.folders.is_deletable })
			.from(schema.folders)
			.where(eq(schema.folders.id, id))
			.get();
		if (!existing || existing.is_deletable === 0) return undefined;

		const result = this.db
			.update(schema.folders)
			.set({ name })
			.where(eq(schema.folders.id, id))
			.returning({ id: schema.folders.id, name: schema.folders.name })
			.get();
		return result;
	}

	async deleteFolder(id: string, options: { silent?: boolean } = {}) {
		if (!options.silent) this.#notify("all");
		const folder = this.db
			.select({ is_deletable: schema.folders.is_deletable })
			.from(schema.folders)
			.where(eq(schema.folders.id, id))
			.get();

		if (!folder || folder.is_deletable === 0) {
			return false;
		}

		// Deleting a folder must not delete its mail (the foreign key cascades):
		// move the messages to Archive first (#89). Snoozed mail that came from this folder
		// is also repointed to Archive so restoring it never targets a deleted folder.
		this.ctx.storage.sql.exec(`UPDATE emails SET folder_id = ? WHERE folder_id = ?`, Folders.ARCHIVE, id);
		this.ctx.storage.sql.exec(`UPDATE snoozed_emails SET original_folder_id = ? WHERE original_folder_id = ?`, Folders.ARCHIVE, id);

		this.db
			.delete(schema.folders)
			.where(eq(schema.folders.id, id))
			.run();

		return true;
	}

	async moveEmail(id: string, folderId: string, options: { silent?: boolean } = {}) {
		if (!options.silent) this.#notify("emails");
		// The hidden snooze folder is managed by snoozeEmail(), never a move target.
		if (folderId === SNOOZE_FOLDER) return false;
		const folder = this.db
			.select({ id: schema.folders.id })
			.from(schema.folders)
			.where(eq(schema.folders.id, folderId))
			.get();

		if (!folder) return false;

		const sql = this.ctx.storage.sql;
		const before = [...sql.exec(`SELECT folder_id FROM emails WHERE id = ?`, id)][0] as { folder_id: string } | undefined;

		this.db
			.update(schema.emails)
			.set({ folder_id: folderId })
			.where(eq(schema.emails.id, id))
			.run();

		// Moving a snoozed email is an unsnooze: drop its snooze row (so expiry cannot later
		// overwrite the move) and bring it back unread in the destination folder.
		if (before?.folder_id === SNOOZE_FOLDER) {
			sql.exec(`DELETE FROM snoozed_emails WHERE email_id = ?`, id);
			sql.exec(`UPDATE emails SET read = 0 WHERE id = ?`, id);
			if (!options.silent) await this.#armAlarm();
		}

		return true;
	}

	// ── Search (raw SQL — dynamic condition builder) ───────────────

	/**
	 * Build WHERE conditions and params for search queries.
	 * Shared between searchEmails and countSearchResults.
	 */
	#buildSearchConditions(
		options: SearchFilterOptions,
		tableAlias = "",
	): { conditions: string[]; params: (string | number)[] } {
		const { query, folder, from, to, subject, date_start, date_end, is_read, is_starred, has_attachment } = options;
		const prefix = tableAlias ? `${tableAlias}.` : "";
		const conditions: string[] = [`${prefix}folder_id != '${SNOOZE_FOLDER}'`];
		const params: (string | number)[] = [];
		let paramIdx = 0;

		const addParam = (value: string | number) => {
			paramIdx++;
			params.push(value);
			return `?${paramIdx}`;
		};

		// DO SQLite rejects LIKE patterns over 50 bytes, so a long term is split
		// into <=48-byte chunks that are ANDed together (each chunk may match in
		// any of the given columns). Short terms behave exactly as before (#36).
		const likeAny = (columns: string[], term: string): string =>
			splitLikeTerm(term)
				.map((chunk) => {
					const p = addParam(`%${chunk}%`);
					return `(${columns.map((col) => `${prefix}${col} LIKE ${p}`).join(" OR ")})`;
				})
				.join(" AND ");

		if (query) {
			const match = this.#fts ? buildFtsQuery(query) : null;
			if (match) {
				// Indexed word search over subject, body and addresses (#89)
				conditions.push(`${prefix}rowid IN (SELECT rowid FROM emails_fts WHERE emails_fts MATCH ${addParam(match)})`);
			} else {
				const c = likeAny(["subject", "body", "sender", "recipient", "cc", "bcc"], query);
				if (c) conditions.push(`(${c})`);
			}
		}
		if (folder) {
			const p = addParam(folder);
			conditions.push(`${prefix}folder_id = (SELECT id FROM folders WHERE name = ${p} OR id = ${p} LIMIT 1)`);
		}
		if (from) { const c = likeAny(["sender"], from); if (c) conditions.push(`(${c})`); }
		if (to) { const c = likeAny(["recipient", "cc", "bcc"], to); if (c) conditions.push(`(${c})`); }
		if (subject) { const c = likeAny(["subject"], subject); if (c) conditions.push(`(${c})`); }
		if (date_start) { const p = addParam(date_start); conditions.push(`${prefix}date >= ${p}`); }
		if (date_end) { const p = addParam(date_end); conditions.push(`${prefix}date <= ${p}`); }
		if (is_read !== undefined) { const p = addParam(is_read ? 1 : 0); conditions.push(`${prefix}read = ${p}`); }
		if (is_starred !== undefined) { const p = addParam(is_starred ? 1 : 0); conditions.push(`${prefix}starred = ${p}`); }
		if (has_attachment) { conditions.push(`${prefix}id IN (SELECT DISTINCT email_id FROM attachments)`); }

		return { conditions, params };
	}

	async searchEmails(options: SearchFilterOptions & { page?: number; limit?: number; before?: BeforeCursor }) {
		const { page = 1, limit: rawLimit = 25, before } = options;
		const limit = Math.min(Math.max(rawLimit, 1), 100);
		const { conditions, params } = this.#buildSearchConditions(options, "e");

		// Keyset paging (domain-wide merged search). Grouped results are filtered after grouping,
		// so a conversation's newest match is what the cursor compares against.
		let keyset = "";
		if (before) {
			params.push(before.date, before.id);
			const d = `?${params.length - 1}`;
			const i = `?${params.length}`;
			const col = (name: string) => (options.group_by_thread ? name : `e.${name}`);
			keyset = `(${col("date")} < ${d} OR (${col("date")} = ${d} AND ${col("id")} < ${i}))`;
		}
		if (keyset && !options.group_by_thread) conditions.push(keyset);

		const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
		const offset = before ? 0 : (page - 1) * limit;

		// Grouped by conversation (#89): newest matching message per thread, and how
		// many messages of the thread matched.
		const query = options.group_by_thread
			? `
			SELECT * FROM (
				SELECT e.id, e.subject, e.sender, e.sender_name, e.recipient, e.cc, e.bcc, e.date,
					e.read, e.starred, e.in_reply_to, e.email_references,
					e.thread_id, e.folder_id,
					SUBSTR(e.body, 1, 300) as snippet,
					f.name as folder_name,
					ROW_NUMBER() OVER (PARTITION BY COALESCE(e.thread_id, e.id) ORDER BY e.date DESC) AS rn,
					COUNT(*) OVER (PARTITION BY COALESCE(e.thread_id, e.id)) AS thread_count
				FROM emails e
				LEFT JOIN folders f ON e.folder_id = f.id
				${where}
			) WHERE rn = 1${keyset ? ` AND ${keyset}` : ""}
			ORDER BY date DESC, id DESC LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`
			: `
			SELECT e.id, e.subject, e.sender, e.sender_name, e.recipient, e.cc, e.bcc, e.date,
				e.read, e.starred, e.in_reply_to, e.email_references,
				e.thread_id, e.folder_id,
				SUBSTR(e.body, 1, 300) as snippet,
				f.name as folder_name
			FROM emails e
			LEFT JOIN folders f ON e.folder_id = f.id
			${where}
			ORDER BY e.date DESC, e.id DESC LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`;
		params.push(limit, offset);

		const result = this.ctx.storage.sql.exec(query, ...params);
		return [...result].map((row: any) => ({
			...row,
			read: !!row.read,
			starred: !!row.starred,
		}));
	}

	/**
	 * Count total search results matching the given filters (for pagination).
	 */
	async countSearchResults(options: SearchFilterOptions) {
		const { conditions, params } = this.#buildSearchConditions(options);

		const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
		const query = options.group_by_thread
			? `SELECT COUNT(DISTINCT COALESCE(thread_id, id)) as total FROM emails ${where}`
			: `SELECT COUNT(*) as total FROM emails ${where}`;

		const row = [...this.ctx.storage.sql.exec(query, ...params)][0] as
			| { total: number }
			| undefined;
		return row?.total ?? 0;
	}

	// ── Threading helpers (raw SQL) ────────────────────────────────

	async findThreadBySubject(subject: string, senderAddress?: string): Promise<string | null> {
		const normalized = subject
			.replace(/^(?:(?:re|fwd?|fw|aw|wg|r[eé]f|sv)\s*:\s*)+/i, "")
			.trim()
			.toLowerCase();

		if (!normalized) return null;

		const result = this.ctx.storage.sql.exec(
			`SELECT thread_id, subject,
			        GROUP_CONCAT(DISTINCT LOWER(sender)) as senders,
			        GROUP_CONCAT(DISTINCT LOWER(recipient)) as recipients
			 FROM emails
			 WHERE thread_id IS NOT NULL
			   AND thread_id != id
			   AND date >= datetime('now', '-7 days')
			 GROUP BY thread_id
			 ORDER BY MAX(date) DESC
			 LIMIT 50`,
		);

		const normalizedSender = senderAddress?.toLowerCase().trim();

		for (const row of result) {
			const rowSubject = String((row as any).subject || "")
				.replace(/^(?:(?:re|fwd?|fw|aw|wg|r[eé]f|sv)\s*:\s*)+/i, "")
				.trim()
				.toLowerCase();
			if (rowSubject !== normalized) continue;

			if (normalizedSender) {
				const threadSenders = String((row as any).senders || "");
				const threadRecipients = String((row as any).recipients || "");
				const allParticipants = `${threadSenders},${threadRecipients}`;
				if (!allParticipants.includes(normalizedSender)) {
					continue;
				}
			}

			return String((row as any).thread_id);
		}
		return null;
	}

	/**
	 * Find the thread of an already-stored message by its RFC 5322 Message-ID.
	 *
	 * `messageIds` is ordered by priority (nearest ancestor first); the thread of
	 * the first one that is stored wins. Returns null if none are stored.
	 */
	async findThreadByMessageIds(messageIds: string[]): Promise<string | null> {
		const ids = [...new Set(messageIds.filter(Boolean))].slice(0, 25);
		if (ids.length === 0) return null;

		const placeholders = ids.map(() => "?").join(", ");
		const rows = this.ctx.storage.sql
			.exec(`SELECT id, thread_id, message_id FROM emails WHERE message_id IN (${placeholders})`, ...ids)
			.toArray();

		for (const id of ids) {
			const row = rows.find((r) => (r as any).message_id === id) as any;
			if (row) return String(row.thread_id || row.id);
		}
		return null;
	}

	// ── Scheduled sends ("send later") ─────────────────────────────

	async scheduleEmail(
		item: {
			id: string;
			mailboxId: string;
			request: ScheduleRequest;
			sendAt: string;
			attachments?: ScheduledAttachmentMeta[];
		},
		options: { silent?: boolean } = {},
	): Promise<string> {
		const sql = this.ctx.storage.sql;
		// Arm the alarm BEFORE inserting the row. If setAlarm fails, nothing was stored, the
		// idempotency claim is released, and a retry inserts exactly one schedule. If the insert
		// fails after arming, the early alarm simply fires, finds nothing due, and re-arms.
		const existing = [...sql.exec(`SELECT MIN(send_at) AS next FROM scheduled_emails WHERE status = 'pending'`)][0] as
			| { next: string | null }
			| undefined;
		const times = [existing?.next, item.sendAt]
			.filter((t): t is string => !!t)
			.map((t) => new Date(t).getTime())
			.filter((n) => !Number.isNaN(n));
		await this.ctx.storage.setAlarm(Math.max(Math.min(...times), Date.now() + 1000));
		sql.exec(
			`INSERT INTO scheduled_emails (id, kind, original_email_id, payload, send_at, status, updated_at)
			 VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
			item.id,
			item.request.kind,
			item.request.originalEmailId ?? null,
			JSON.stringify({ mailboxId: item.mailboxId, request: item.request, attachments: item.attachments ?? [] }),
			item.sendAt,
			new Date().toISOString(),
		);
		if (!options.silent) this.#notify("scheduled");
		return item.id;
	}

	async listScheduled(): Promise<ScheduledEmailSummary[]> {
		const rows = [
			...this.ctx.storage.sql.exec(
				`SELECT id, kind, payload, send_at, status, error FROM scheduled_emails ORDER BY send_at ASC LIMIT 200`,
			),
		] as any[];
		return rows.map((r) => {
			let to = "";
			let subject = "";
			try {
				const email = JSON.parse(r.payload).request.email;
				to = Array.isArray(email.to) ? email.to.join(", ") : String(email.to ?? "");
				subject = String(email.subject ?? "");
			} catch {
				// leave blank
			}
			return { id: r.id, kind: r.kind, send_at: r.send_at, status: r.status, error: r.error ?? null, to, subject };
		});
	}

	/**
	 * Cancel a scheduled message. A message that is mid-send can't be cancelled.
	 * R2 attachment bytes are deleted BEFORE the SQL row: if storage cleanup fails the
	 * row stays put, so retrying the cancel can finish the job instead of getting a 404.
	 * Returns the deleted R2 keys, or null when the row is missing or already sending.
	 */
	async cancelScheduled(id: string): Promise<string[] | null> {
		const row = [...this.ctx.storage.sql.exec(`SELECT status, payload FROM scheduled_emails WHERE id = ?`, id)][0] as
			| { status: string; payload?: string }
			| undefined;
		if (!row || row.status === "sending") return null;
		let keys: string[] = [];
		try {
			const parsed = JSON.parse(row.payload ?? "{}") as { attachments?: ScheduledAttachmentMeta[] };
			keys = (parsed.attachments ?? []).map((a) => a.key).filter((k) => typeof k === "string");
		} catch {
			keys = [];
		}
		await deleteScheduledAttachments(this.env.BUCKET, keys);
		this.ctx.storage.sql.exec(`DELETE FROM scheduled_emails WHERE id = ?`, id);
		await this.#armAlarm();
		this.#notify("scheduled");
		return keys;
	}

	async alarm(): Promise<void> {
		await this.#restoreDueSnoozes();
		await this.#sendDueScheduled();
		await this.#armAlarm();
	}

	async #armAlarm(): Promise<void> {
		const sql = this.ctx.storage.sql;
		const nextScheduled = [...sql.exec(`SELECT MIN(send_at) AS next FROM scheduled_emails WHERE status = 'pending'`)][0] as
			| { next: string | null }
			| undefined;
		const nextSnooze = [...sql.exec(`SELECT MIN(snooze_until) AS next FROM snoozed_emails`)][0] as
			| { next: string | null }
			| undefined;
		const times = [nextScheduled?.next, nextSnooze?.next]
			.filter((t): t is string => !!t)
			.map((t) => new Date(t).getTime())
			.filter((n) => !Number.isNaN(n));
		if (times.length > 0) {
			await this.ctx.storage.setAlarm(Math.max(Math.min(...times), Date.now() + 1000));
		} else {
			await this.ctx.storage.deleteAlarm();
		}
	}

	// ── Snooze ──────────────────────────────────────────────────────

	/** Move one email into the hidden snooze folder; the alarm restores its original folder, unread. */
	async snoozeEmail(emailId: string, untilIso: string, options: { silent?: boolean } = {}): Promise<boolean> {
		const sql = this.ctx.storage.sql;
		// Only received mail can be snoozed: Sent, Drafts, Trash and already-snoozed rows are rejected.
		const row = [...sql.exec(`SELECT id, folder_id FROM emails WHERE id = ?`, emailId)][0] as
			| { id: string; folder_id: string }
			| undefined;
		if (!row || ["sent", "draft", "trash", SNOOZE_FOLDER].includes(row.folder_id)) return false;
		sql.exec(
			`INSERT INTO snoozed_emails (email_id, original_folder_id, snooze_until, created_at)
			 SELECT id, folder_id, ?, ? FROM emails WHERE id = ?
			 ON CONFLICT(email_id) DO UPDATE SET snooze_until = excluded.snooze_until`,
			untilIso,
			new Date().toISOString(),
			emailId,
		);
		sql.exec(`UPDATE emails SET folder_id = ?, read = 1 WHERE id = ?`, SNOOZE_FOLDER, emailId);
		if (!options.silent) {
			this.#notify("emails");
			await this.#armAlarm();
		}
		return true;
	}

	/**
	 * Snooze the received messages of a thread (Sent, Drafts, Trash and already-snoozed rows are
	 * left alone). Returns how many were snoozed (0 = no snoozable messages in the thread).
	 */
	async snoozeThread(threadId: string, untilIso: string): Promise<number> {
		const sql = this.ctx.storage.sql;
		const ids = [
			...sql.exec(
				`SELECT id FROM emails WHERE thread_id = ? AND folder_id NOT IN ('sent', 'draft', 'trash', 'snoozed')`,
				threadId,
			),
		].map((r: any) => String(r.id));
		if (ids.length === 0) return 0;
		const now = new Date().toISOString();
		for (const id of ids) {
			sql.exec(
				`INSERT INTO snoozed_emails (email_id, original_folder_id, snooze_until, created_at)
				 SELECT id, folder_id, ?, ? FROM emails WHERE id = ?
				 ON CONFLICT(email_id) DO UPDATE SET snooze_until = excluded.snooze_until`,
				untilIso,
				now,
				id,
			);
			sql.exec(`UPDATE emails SET folder_id = ?, read = 1 WHERE id = ?`, SNOOZE_FOLDER, id);
		}
		this.#notify("emails");
		await this.#armAlarm();
		return ids.length;
	}

	/** Bring a snoozed email back to its original folder, unread, now. Returns false when it was not snoozed. */
	async unsnoozeEmail(emailId: string, options: { silent?: boolean } = {}): Promise<boolean> {
		const sql = this.ctx.storage.sql;
		const row = [...sql.exec(`SELECT email_id, original_folder_id FROM snoozed_emails WHERE email_id = ?`, emailId)][0] as
			| { email_id: string; original_folder_id: string }
			| undefined;
		if (!row) return false;
		const folder = resolveSnoozeFolder(row.original_folder_id, (folderId) =>
			[...sql.exec(`SELECT 1 FROM folders WHERE id = ?`, folderId)].length > 0,
		);
		sql.exec(`UPDATE emails SET folder_id = ?, read = 0 WHERE id = ?`, folder, emailId);
		sql.exec(`DELETE FROM snoozed_emails WHERE email_id = ?`, emailId);
		if (!options.silent) {
			this.#notify("emails");
			await this.#armAlarm();
		}
		return true;
	}

	async listSnoozed(): Promise<SnoozeSummary[]> {
		const rows = [
			...this.ctx.storage.sql.exec(
				`SELECT s.email_id, s.snooze_until, e.thread_id, e.subject, e.sender
				 FROM snoozed_emails s LEFT JOIN emails e ON e.id = s.email_id
				 ORDER BY s.snooze_until ASC LIMIT 200`,
			),
		] as any[];
		return rows.map((r) => ({
			email_id: r.email_id,
			thread_id: r.thread_id ?? null,
			subject: r.subject ?? null,
			sender: r.sender ?? null,
			snooze_until: r.snooze_until,
		}));
	}

	/** Alarm work: return due snoozed emails to their original folder, unread. */
	async #restoreDueSnoozes(): Promise<void> {
		const sql = this.ctx.storage.sql;
		const due = [
			...sql.exec(
				`SELECT email_id, original_folder_id FROM snoozed_emails WHERE snooze_until <= ? ORDER BY snooze_until ASC LIMIT 100`,
				new Date().toISOString(),
			),
		] as { email_id: string; original_folder_id: string }[];
		if (due.length === 0) return;
		for (const { email_id, original_folder_id } of due) {
			const folder = resolveSnoozeFolder(original_folder_id, (folderId) =>
				[...sql.exec(`SELECT 1 FROM folders WHERE id = ?`, folderId)].length > 0,
			);
			sql.exec(`UPDATE emails SET folder_id = ?, read = 0 WHERE id = ?`, folder, email_id);
			sql.exec(`DELETE FROM snoozed_emails WHERE email_id = ?`, email_id);
		}
		this.#notify("emails");
	}

	async #sendDueScheduled(): Promise<void> {
		const sql = this.ctx.storage.sql;
		const now = new Date();
		// A row left in 'sending' means the object was interrupted mid-send. Don't
		// retry it blindly (that could double-send): flag it for the user instead, and
		// delete any attachment bytes those interrupted rows still hold.
		const staleCutoff = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
		const stale = [
			...sql.exec(`SELECT payload FROM scheduled_emails WHERE status = 'sending' AND updated_at < ?`, staleCutoff),
		] as { payload: string }[];
		sql.exec(
			`UPDATE scheduled_emails SET status = 'failed', error = ?, updated_at = ? WHERE status = 'sending' AND updated_at < ?`,
			"Interrupted while sending. Check Sent before sending it again.",
			now.toISOString(),
			staleCutoff,
		);
		for (const row of stale) {
			try {
				const parsed = JSON.parse(row.payload) as { attachments?: ScheduledAttachmentMeta[] };
				const keys = (parsed.attachments ?? []).map((a) => a.key).filter((k) => typeof k === "string");
				await deleteScheduledAttachments(this.env.BUCKET, keys).catch((e) => {
					console.error("Could not delete attachments of an interrupted scheduled send:", (e as Error).message);
				});
			} catch {
				// Malformed payload: nothing to clean up.
			}
		}
		const due = [
			...sql.exec(`SELECT id, payload FROM scheduled_emails WHERE status = 'pending' AND send_at <= ? ORDER BY send_at ASC LIMIT 20`, now.toISOString()),
		] as { id: string; payload: string }[];

		for (const row of due) {
			sql.exec(`UPDATE scheduled_emails SET status = 'sending', updated_at = ? WHERE id = ?`, new Date().toISOString(), row.id);
			let attachmentKeys: string[] = [];
			try {
				const { mailboxId, request, attachments = [] } = JSON.parse(row.payload) as {
					mailboxId: string;
					request: ScheduleRequest;
					attachments?: ScheduledAttachmentMeta[];
				};
				attachmentKeys = attachments.map((a) => a.key);
				const loaded = attachments.length > 0 ? await loadScheduledAttachments(this.env.BUCKET, attachments) : undefined;
				await this.#sendScheduled(mailboxId, { ...request, email: { ...request.email, attachments: loaded } });
				// Blobs are removed before the row: if R2 cleanup fails, the row (marked failed below)
				// still records the keys so a cancel retry can remove them.
				await finalizeScheduledSend(sql, this.env.BUCKET, row.id, attachmentKeys);
			} catch (e) {
				const message = (e as Error)?.message || "unknown error";
				console.error(`Scheduled send ${row.id} failed:`, message);
				sql.exec(`UPDATE scheduled_emails SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`, message, new Date().toISOString(), row.id);
				// Permanent failure: the failed row stays for the user to see, but its files are not kept.
				await deleteScheduledAttachments(this.env.BUCKET, attachmentKeys).catch(() => {});
			}
		}
		if (due.length > 0) this.#notify("scheduled");
	}

	/** Send one scheduled message and file it in Sent (compose or reply). Throws on failure. */
	async #sendScheduled(mailboxId: string, request: ScheduleRequest): Promise<void> {
		const { to, cc, bcc, from, subject, html, text, attachments } = request.email;
		const aliases = aliasesOf(await readMailboxSettings(this.env.BUCKET, mailboxId));
		const { toStr, fromEmail, fromDomain } = validateSender(to, from, mailboxId, aliases);

		const rateLimitError = await this.checkSendRateLimit();
		if (rateLimitError) throw new Error(rateLimitError);

		let threading: { originalMsgId: string; references: string[]; threadId: string } | null = null;
		if (request.kind === "reply") {
			const raw = (await this.getEmail(request.originalEmailId!)) as EmailFull | null;
			if (!raw) throw new Error("The message being replied to no longer exists");
			const original = await resolveOriginalEmail(this as any, raw);
			threading = buildReferencesChain(original);
		}

		const { messageId, outgoingMessageId } = generateMessageId(fromDomain);
		const delivery = await deliverRaw(
			this.env,
			{
				to,
				cc,
				bcc,
				from,
				subject,
				html,
				text,
				...(attachments && attachments.length > 0 ? { attachments } : {}),
				...(threading ? { headers: buildThreadingHeaders(threading.originalMsgId, threading.references) } : {}),
			},
			outgoingMessageId,
		);
		if (!delivery.ok) throw new Error(delivery.error);

		// Keep a copy of the files on the Sent message; the scheduled copies are deleted by the caller.
		const attachmentData = await storeAttachments(this.env.BUCKET, messageId, attachments);

		const join = (v: unknown) => (Array.isArray(v) ? v.join(", ") : (v as string | undefined));
		await this.createEmail(
			Folders.SENT,
			{
				id: messageId,
				subject,
				sender: fromEmail,
				sender_name: senderNameOf(from),
				recipient: toStr,
				cc: cc ? join(cc)!.toLowerCase() : null,
				bcc: bcc ? join(bcc)!.toLowerCase() : null,
				date: new Date().toISOString(),
				body: html || text || "",
				in_reply_to: threading?.originalMsgId ?? null,
				email_references: threading ? JSON.stringify(threading.references) : null,
				thread_id: threading?.threadId ?? messageId,
				message_id: delivery.messageId,
				raw_headers: JSON.stringify([
					{ key: "from", value: typeof from === "string" ? from : `${from.name} <${from.email}>` },
					{ key: "to", value: join(to) },
					...(cc ? [{ key: "cc", value: join(cc) }] : []),
					...(bcc ? [{ key: "bcc", value: join(bcc) }] : []),
					{ key: "subject", value: subject },
					{ key: "date", value: new Date().toISOString() },
					{ key: "message-id", value: `<${delivery.messageId}>` },
					...(threading ? [{ key: "in-reply-to", value: `<${threading.originalMsgId}>` }] : []),
				]),
			},
			attachmentData,
		);
		if (threading) await this.markThreadRead(threading.threadId);
	}

	// ── Purge (mailbox deletion) ───────────────────────────────────

	/**
	 * Delete everything this mailbox stores and return its attachment keys so the
	 * caller can remove the blobs from R2. The schema is re-applied afterwards so
	 * the same address can be created again.
	 */
	async purgeAll(): Promise<{
		attachments: { email_id: string; id: string; filename: string }[];
		/** R2 keys of attachments held by pending/failed scheduled sends. */
		scheduledAttachmentKeys: string[];
	}> {
		this.#notify("all");
		return purgeMailbox({
			sql: this.ctx.storage.sql as any,
			bucket: this.env.BUCKET,
			deleteAll: () => this.ctx.storage.deleteAll(),
			reset: () => {
				applyMigrations(this.ctx.storage.sql, mailboxMigrations, this.ctx.storage);
				this.#fts = this.#setupFts();
			},
		});
	}

	// ── Labels ─────────────────────────────────────────────────────

	async listLabels(): Promise<LabelWithCount[]> {
		const rows = [
			...this.ctx.storage.sql.exec(
				`SELECT l.id, l.name, l.color,
				        (SELECT COUNT(*) FROM email_labels el JOIN emails e ON e.id = el.email_id
				          WHERE el.label_id = l.id AND e.folder_id NOT IN ('trash', 'snoozed')) AS count
				 FROM labels l ORDER BY l.name COLLATE NOCASE ASC`,
			),
		] as any[];
		return rows.map((r) => ({ id: r.id, name: r.name, color: r.color, count: Number(r.count) }));
	}

	async createLabel(name: string, color: LabelColor): Promise<Label | { error: string }> {
		const sql = this.ctx.storage.sql;
		const total = Number(([...sql.exec(`SELECT COUNT(*) AS n FROM labels`)][0] as { n: number }).n);
		if (total >= MAX_LABELS) return { error: `A mailbox can have at most ${MAX_LABELS} labels` };
		if ([...sql.exec(`SELECT 1 FROM labels WHERE name = ?`, name)].length > 0) {
			return { error: "A label with this name already exists" };
		}
		// Two different names can slug to the same id ("A b" and "a-b"); add a suffix.
		const base = labelIdFromName(name);
		let id = base;
		for (let i = 2; [...sql.exec(`SELECT 1 FROM labels WHERE id = ?`, id)].length > 0; i++) id = `${base}-${i}`;
		sql.exec(`INSERT INTO labels (id, name, color, created_at) VALUES (?, ?, ?, ?)`, id, name, color, new Date().toISOString());
		this.#notify("all");
		return { id, name, color };
	}

	async updateLabel(id: string, patch: { name?: string; color?: LabelColor }): Promise<Label | { error: string } | null> {
		const sql = this.ctx.storage.sql;
		const current = [...sql.exec(`SELECT id, name, color FROM labels WHERE id = ?`, id)][0] as unknown as Label | undefined;
		if (!current) return null;
		if (patch.name !== undefined && patch.name.toLowerCase() !== current.name.toLowerCase()) {
			if ([...sql.exec(`SELECT 1 FROM labels WHERE name = ? AND id != ?`, patch.name, id)].length > 0) {
				return { error: "A label with this name already exists" };
			}
		}
		const next = { id, name: patch.name ?? current.name, color: (patch.color ?? current.color) as LabelColor };
		sql.exec(`UPDATE labels SET name = ?, color = ? WHERE id = ?`, next.name, next.color, id);
		this.#notify("all");
		return next;
	}

	async deleteLabel(id: string): Promise<boolean> {
		const sql = this.ctx.storage.sql;
		if ([...sql.exec(`SELECT 1 FROM labels WHERE id = ?`, id)].length === 0) return false;
		sql.exec(`DELETE FROM email_labels WHERE label_id = ?`, id);
		sql.exec(`DELETE FROM labels WHERE id = ?`, id);
		this.#notify("all");
		return true;
	}

	/** Attach `labels` to list rows (by message, and by thread for conversation rows). */
	async withLabels<T extends { id: string; thread_id?: string | null }>(rows: T[]): Promise<(T & { labels: Label[] })[]> {
		if (rows.length === 0) return [];
		const sql = this.ctx.storage.sql;
		const byEmail = new Map<string, Label[]>();
		const byThread = new Map<string, Label[]>();
		const push = (map: Map<string, Label[]>, key: string, label: Label) => {
			const list = map.get(key) ?? [];
			if (!list.some((l) => l.id === label.id)) list.push(label);
			map.set(key, list);
		};

		const ids = [...new Set(rows.map((r) => r.id))];
		const threadIds = [...new Set(rows.map((r) => r.thread_id).filter((t): t is string => !!t))];
		for (let i = 0; i < ids.length; i += 100) {
			const chunk = ids.slice(i, i + 100);
			const found = [
				...sql.exec(
					`SELECT el.email_id AS k, l.id, l.name, l.color FROM email_labels el JOIN labels l ON l.id = el.label_id
					 WHERE el.email_id IN (${chunk.map(() => "?").join(", ")}) ORDER BY l.name COLLATE NOCASE`,
					...chunk,
				),
			] as any[];
			for (const r of found) push(byEmail, r.k, { id: r.id, name: r.name, color: r.color });
		}
		for (let i = 0; i < threadIds.length; i += 100) {
			const chunk = threadIds.slice(i, i + 100);
			const found = [
				...sql.exec(
					`SELECT DISTINCT e.thread_id AS k, l.id, l.name, l.color FROM email_labels el
					 JOIN emails e ON e.id = el.email_id JOIN labels l ON l.id = el.label_id
					 WHERE e.thread_id IN (${chunk.map(() => "?").join(", ")}) ORDER BY l.name COLLATE NOCASE`,
					...chunk,
				),
			] as any[];
			for (const r of found) push(byThread, r.k, { id: r.id, name: r.name, color: r.color });
		}
		return attachLabels(rows, byEmail, byThread);
	}

	/** Messages carrying a label, newest first (Trash excluded). */
	async getEmailsByLabel(labelId: string, page = 1, limit = 25) {
		const sql = this.ctx.storage.sql;
		const size = Math.min(Math.max(limit, 1), 100);
		const offset = (Math.max(page, 1) - 1) * size;
		const emails = [
			...sql.exec(
				`SELECT e.id, e.subject, e.sender, e.sender_name, e.recipient, e.cc, e.bcc, e.date, e.read, e.starred,
				        e.in_reply_to, e.email_references, e.thread_id, e.folder_id, SUBSTR(e.body, 1, 300) AS snippet
				 FROM emails e JOIN email_labels el ON el.email_id = e.id
				 WHERE el.label_id = ? AND e.folder_id NOT IN ('trash', 'snoozed')
				 ORDER BY e.date DESC LIMIT ? OFFSET ?`,
				labelId,
				size,
				offset,
			),
		] as any[];
		const totalCount = Number(
			([...sql.exec(`SELECT COUNT(*) AS n FROM email_labels el JOIN emails e ON e.id = el.email_id WHERE el.label_id = ? AND e.folder_id NOT IN ('trash', 'snoozed')`, labelId)][0] as { n: number }).n,
		);
		return {
			emails: emails.map((email) => ({
				...email,
				read: !!email.read,
				starred: !!email.starred,
			})),
			totalCount,
		};
	}

	// ── Bulk actions ───────────────────────────────────────────────

	async bulkUpdate(
		req: BulkRequest,
		options: { silent?: boolean } = {},
	): Promise<
		{ count: number; attachments: { email_id: string; id: string; filename: string }[] } | { error: string }
	> {
		if (!options.silent) this.#notify("emails");
		const { where, params } = buildBulkWhere(req);
		const sql = this.ctx.storage.sql;
		// rowsWritten also counts index writes, so count the matched rows instead.
		const matched = (): number =>
			Number(([...sql.exec(`SELECT COUNT(*) AS n FROM emails WHERE ${where}`, ...params)][0] as { n: number }).n);

		switch (req.action) {
			case "read":
			case "unread": {
				const count = matched();
				sql.exec(`UPDATE emails SET read = ? WHERE ${where}`, req.action === "read" ? 1 : 0, ...params);
				return { count, attachments: [] };
			}
			case "star":
			case "unstar": {
				const count = matched();
				sql.exec(`UPDATE emails SET starred = ? WHERE ${where}`, req.action === "star" ? 1 : 0, ...params);
				return { count, attachments: [] };
			}
			case "move": {
				const folder = [...sql.exec(`SELECT id FROM folders WHERE id = ? LIMIT 1`, req.folderId!)][0] as { id: string } | undefined;
				if (!folder || req.folderId === SNOOZE_FOLDER) return { error: "Folder not found" };
				// Snoozed emails are hidden and managed by the snooze lifecycle; a bulk move must not
				// pull them out behind the snooze row's back, so exclude them and count only moved rows.
				const movableWhere = `${where} AND folder_id != '${SNOOZE_FOLDER}'`;
				const count = Number(
					([...sql.exec(`SELECT COUNT(*) AS n FROM emails WHERE ${movableWhere}`, ...params)][0] as { n: number }).n,
				);
				sql.exec(`UPDATE emails SET folder_id = ? WHERE ${movableWhere}`, folder.id, ...params);
				return { count, attachments: [] };
			}
			case "label":
			case "unlabel": {
				const label = [...sql.exec(`SELECT id FROM labels WHERE id = ?`, req.labelId!)][0] as { id: string } | undefined;
				if (!label) return { error: "Label not found" };
				const count = matched();
				if (req.action === "label") {
					sql.exec(`INSERT OR IGNORE INTO email_labels (email_id, label_id) SELECT id, ? FROM emails WHERE ${where}`, label.id, ...params);
				} else {
					sql.exec(`DELETE FROM email_labels WHERE label_id = ? AND email_id IN (SELECT id FROM emails WHERE ${where})`, label.id, ...params);
				}
				return { count, attachments: [] };
			}
			case "delete": {
				const ids = [...sql.exec(`SELECT id FROM emails WHERE ${where}`, ...params)].map((r: any) => String(r.id));
				if (ids.length === 0) return { count: 0, attachments: [] };
				const marks = ids.map(() => "?").join(", ");
				const attachments = [
					...sql.exec(`SELECT email_id, id, filename FROM attachments WHERE email_id IN (${marks})`, ...ids),
				] as unknown as { email_id: string; id: string; filename: string }[];
				sql.exec(`DELETE FROM emails WHERE id IN (${marks})`, ...ids);
				sql.exec(`DELETE FROM snoozed_emails WHERE email_id IN (${marks})`, ...ids);
				await this.#armAlarm();
				return { count: ids.length, attachments };
			}
		}
	}

	// ── Contacts (recipient suggestions) ────────────────────────────

	async searchContacts(query: string, self?: string, limit = 8): Promise<Contact[]> {
		const rows = [
			...this.ctx.storage.sql.exec(
				`SELECT sender, recipient, cc, bcc, date FROM emails ORDER BY date DESC LIMIT 3000`,
			),
		] as ContactSource[];
		return buildContacts(rows, { self, query, limit });
	}

	// ── Rate limiting (raw SQL) ────────────────────────────────────

	/**
	 * Check if the mailbox has exceeded the send rate limit.
	 * Limits: 20 emails per hour, 100 per day per mailbox.
	 * Returns null if under limit, or an error message string if exceeded.
	 */
	async checkSendRateLimit(): Promise<string | null> {
		const hourRow = [...this.ctx.storage.sql.exec(
			`SELECT COUNT(*) as cnt FROM emails
			 WHERE folder_id = ?1
			   AND date >= datetime('now', '-1 hour')`,
			Folders.SENT,
		)][0] as { cnt: number } | undefined;

		if ((hourRow?.cnt ?? 0) >= 20) {
			return "Rate limit exceeded: max 20 emails per hour per mailbox";
		}

		const dayRow = [...this.ctx.storage.sql.exec(
			`SELECT COUNT(*) as cnt FROM emails
			 WHERE folder_id = ?1
			   AND date >= datetime('now', '-1 day')`,
			Folders.SENT,
		)][0] as { cnt: number } | undefined;

		if ((dayRow?.cnt ?? 0) >= 100) {
			return "Rate limit exceeded: max 100 emails per day per mailbox";
		}

		return null;
	}

	// ── Email creation (Drizzle) ───────────────────────────────────

	/** Tell connected browsers to refetch. Used by the importer, which inserts quietly and notifies once per batch. */
	async notifyChanged(scope: "emails" | "folders" | "all" = "all") {
		this.#notify(scope);
	}

	/** True when a message with this Message-ID is already stored (used to skip duplicates on import). */
	async hasMessageId(messageId: string): Promise<boolean> {
		const rows = this.ctx.storage.sql
			.exec("SELECT 1 AS found FROM emails WHERE message_id = ? LIMIT 1", messageId)
			.toArray();
		return rows.length > 0;
	}

	/**
	 * Stored messages whose subject ends with `normalizedSubject`, as candidates
	 * for import-time subject threading. The caller applies the matching rules.
	 */
	async findImportThreadCandidates(normalizedSubject: string): Promise<
		{ thread_id: string; subject: string | null; sender: string | null; recipient: string | null; date: string }[]
	> {
		if (!normalizedSubject) return [];
		const escaped = normalizedSubject.replace(/[\\%_]/g, (c) => `\\${c}`);
		return this.ctx.storage.sql
			.exec(
				`SELECT COALESCE(thread_id, id) AS thread_id, subject, sender, recipient, date
				 FROM emails
				 WHERE LOWER(subject) LIKE ? ESCAPE '\\'
				 ORDER BY date DESC
				 LIMIT 100`,
				`%${escaped}`,
			)
			.toArray() as any;
	}

	/** The id of the folder with this name, creating it if it does not exist yet. */
	async ensureFolderByName(name: string): Promise<string> {
		const wanted = name.trim();
		const existing = this.ctx.storage.sql
			.exec("SELECT id FROM folders WHERE LOWER(name) = LOWER(?) LIMIT 1", wanted)
			.toArray();
		if (existing.length > 0) return String((existing[0] as any).id);

		const base =
			wanted
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, "-")
				.replace(/^-+|-+$/g, "")
				.slice(0, 40) || "imported";
		for (let i = 0; i < 50; i++) {
			const id = i === 0 ? base : `${base}-${i + 1}`;
			const created = await this.createFolder(id, wanted);
			if (created) return id;
		}
		throw new Error(`Could not create folder "${wanted}"`);
	}

	// ── Idempotency keys (send / reply / forward / schedule) ────────────

	/**
	 * Claim an idempotency key for this mailbox. Keys live 24h. Concurrent
	 * duplicates see "in-progress"; a completed request replays its response;
	 * the same key with a different request fingerprint is a conflict.
	 */
	async claimIdempotencyKey(key: string, requestHash: string, now: Date = new Date()): Promise<IdempotencyClaim> {
		const sql = this.ctx.storage.sql;
		sql.exec(
			`CREATE TABLE IF NOT EXISTS idempotency_keys (
				key TEXT PRIMARY KEY,
				request_hash TEXT NOT NULL,
				claim_token TEXT NOT NULL,
				status INTEGER,
				body TEXT,
				created_at TEXT NOT NULL
			)`,
		);
		sql.exec(`DELETE FROM idempotency_keys WHERE created_at < ?`, new Date(now.getTime() - IDEMPOTENCY_TTL_MS).toISOString());
		const existing = [
			...sql.exec(`SELECT request_hash, status, body FROM idempotency_keys WHERE key = ?`, key),
		][0] as { request_hash: string; status: number | null; body: string | null } | undefined;
		if (existing) {
			if (existing.request_hash !== requestHash) return { state: "conflict" };
			if (existing.status === null || existing.status === undefined) return { state: "in-progress" };
			return { state: "replay", status: existing.status, body: existing.body ?? "" };
		}
		// The claim token is an immutable generation id: even if this key expires and is
		// reclaimed with an identical request hash, the old request cannot touch the new claim.
		const token = crypto.randomUUID();
		sql.exec(
			`INSERT INTO idempotency_keys (key, request_hash, claim_token, status, body, created_at) VALUES (?, ?, ?, NULL, NULL, ?)`,
			key,
			requestHash,
			token,
			now.toISOString(),
		);
		return { state: "new", token };
	}

	/** Store the result only for the exact claim generation (key + claim token). */
	async completeIdempotencyKey(key: string, claimToken: string, status: number, body: string): Promise<void> {
		this.ctx.storage.sql.exec(
			`UPDATE idempotency_keys SET status = ?, body = ? WHERE key = ? AND claim_token = ?`,
			status,
			body,
			key,
			claimToken,
		);
	}

	/** Drop our still-pending claim after a failed attempt so the client can retry. */
	async releaseIdempotencyKey(key: string, claimToken: string): Promise<void> {
		this.ctx.storage.sql.exec(
			`DELETE FROM idempotency_keys WHERE key = ? AND claim_token = ? AND status IS NULL`,
			key,
			claimToken,
		);
	}

	async createEmail(
		folder: string,
		email: EmailData,
		attachments: AttachmentData[],
		options: { silent?: boolean } = {},
	) {
		if (!options.silent) this.#notify("emails");
		// Resolve folder name or ID to the actual folder ID.
		const folderRow = this.db
			.select({ id: schema.folders.id })
			.from(schema.folders)
			.where(or(eq(schema.folders.id, folder), eq(schema.folders.name, folder)))
			.limit(1)
			.get();

		if (!folderRow) {
			throw new Error(
				`createEmail: folder "${folder}" not found. ` +
					"Ensure the folder exists before inserting an email.",
			);
		}

		const folderId = folderRow.id;
		const isSent = folderId === Folders.SENT;

		// Sent emails are always read — the sender obviously knows what they wrote.
		// This prevents sent replies from inflating thread_unread_count.
		this.db
			.insert(schema.emails)
			.values({
				id: email.id,
				folder_id: folderId,
				subject: email.subject,
				sender: email.sender,
				sender_name: email.sender_name ?? null,
				reply_to: email.reply_to ?? null,
				recipient: email.recipient,
				cc: email.cc ?? null,
				bcc: email.bcc ?? null,
				date: email.date,
				read: isSent ? 1 : (email.read ? 1 : 0),
				starred: email.starred ? 1 : 0,
				body: email.body,
				in_reply_to: email.in_reply_to ?? null,
				email_references: email.email_references ?? null,
				thread_id: email.thread_id ?? null,
				message_id: email.message_id ?? null,
				raw_headers: email.raw_headers ?? null,
			})
			.run();

		if (attachments.length > 0) {
			this.db.insert(schema.attachments).values(attachments).run();
		}
	}

	/**
	 * Create or replace a draft in one transaction. Updating keeps the draft's
	 * id and, when the caller does not supply new ones, its thread fields.
	 * Returns null when the id belongs to an email outside the Drafts folder.
	 */
	async upsertDraft(
		email: EmailData,
		options: { silent?: boolean } = {},
	): Promise<"created" | "updated" | null> {
		const result = this.ctx.storage.transactionSync(() => {
			const existing = this.db
				.select({
					folder_id: schema.emails.folder_id,
					in_reply_to: schema.emails.in_reply_to,
					email_references: schema.emails.email_references,
					thread_id: schema.emails.thread_id,
					message_id: schema.emails.message_id,
					raw_headers: schema.emails.raw_headers,
				})
				.from(schema.emails)
				.where(eq(schema.emails.id, email.id))
				.get();

			if (existing && existing.folder_id !== Folders.DRAFT) return null;

			const values = {
				id: email.id,
				folder_id: Folders.DRAFT,
				subject: email.subject,
				sender: email.sender,
				sender_name: null,
				reply_to: null,
				recipient: email.recipient,
				cc: email.cc ?? null,
				bcc: email.bcc ?? null,
				date: email.date,
				read: 0,
				starred: 0,
				body: email.body,
				in_reply_to: email.in_reply_to ?? existing?.in_reply_to ?? null,
				email_references: email.email_references ?? existing?.email_references ?? null,
				thread_id: email.thread_id ?? existing?.thread_id ?? email.in_reply_to ?? email.id,
				message_id: email.message_id ?? existing?.message_id ?? null,
				raw_headers: email.raw_headers ?? existing?.raw_headers ?? null,
			};

			if (existing) {
				this.db
					.update(schema.emails)
					.set(values)
					.where(eq(schema.emails.id, email.id))
					.run();
				return "updated" as const;
			}

			this.db.insert(schema.emails).values(values).run();
			return "created" as const;
		});

		if (result !== null && !options.silent) this.#notify("emails");
		return result;
	}
}
