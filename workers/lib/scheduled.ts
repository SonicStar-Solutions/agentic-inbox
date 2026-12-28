// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { z } from "zod";
import type { Env } from "../types";
import { SendEmailRequestSchema } from "./schemas";

/** Scheduled ("send later") messages (#89). */

export const MIN_SCHEDULE_LEAD_MS = 60 * 1000;
export const MAX_SCHEDULE_LEAD_MS = 90 * 24 * 60 * 60 * 1000;
/** Total attachment size allowed on a scheduled message (decoded bytes). */
export const MAX_SCHEDULED_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const ScheduleRequestSchema = z
	.object({
		kind: z.enum(["compose", "reply"]),
		/** The message being replied to (kind "reply"). */
		originalEmailId: z.string().min(1).optional(),
		/** ISO timestamp to send at. */
		send_at: z.string().min(1),
		email: SendEmailRequestSchema,
	})
	.refine((v) => v.kind !== "reply" || !!v.originalEmailId, { message: "originalEmailId is required for a reply" });

export type ScheduleRequest = z.infer<typeof ScheduleRequestSchema>;

export type OutboundAttachment = {
	content: string;
	filename: string;
	type: string;
	disposition: "attachment" | "inline";
	contentId?: string;
};

/** What the scheduled_emails payload keeps for an attachment; the bytes live in R2 under `key`. */
export interface ScheduledAttachmentMeta {
	key: string;
	filename: string;
	type: string;
	disposition: "attachment" | "inline";
	contentId?: string;
}

/** Decoded size of base64 content, computed without decoding it. */
export function base64DecodedSize(content: string): number {
	const clean = content.replace(/\s/g, "");
	const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
	return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/** Total decoded attachment size; pass [limit] to test the comparison with a small limit. */
export function scheduledAttachmentsBytes(attachments: { content: string }[] | undefined): number {
	return (attachments ?? []).reduce((sum, att) => sum + base64DecodedSize(att.content), 0);
}

export function scheduledAttachmentsOverLimit(
	attachments: { content: string }[] | undefined,
	limit: number = MAX_SCHEDULED_ATTACHMENT_BYTES,
): boolean {
	return scheduledAttachmentsBytes(attachments) > limit;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

/** Raised when a caller sends attachment content that is not valid base64. */
export class InvalidScheduledAttachmentError extends Error {}

/**
 * Store scheduled attachment bytes in R2 and return the metadata kept in the job payload.
 * If a later attachment fails to decode or upload, any objects already written for this
 * job are deleted before the error is rethrown, so a partial upload leaves nothing behind.
 */
export async function storeScheduledAttachments(
	bucket: Env["BUCKET"],
	scheduledId: string,
	attachments: OutboundAttachment[] | undefined,
): Promise<ScheduledAttachmentMeta[]> {
	const metas: ScheduledAttachmentMeta[] = [];
	const written: string[] = [];
	try {
		for (const att of attachments ?? []) {
			let bytes: Uint8Array;
			try {
				const binary = atob(att.content);
				bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
			} catch {
				throw new InvalidScheduledAttachmentError(`Attachment "${att.filename || "untitled"}" is not valid base64`);
			}
			const safeFilename = (att.filename || "untitled").replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_");
			const key = `attachments/scheduled/${scheduledId}/${crypto.randomUUID()}/${safeFilename}`;
			await bucket.put(key, bytes);
			written.push(key);
			metas.push({
				key,
				filename: safeFilename,
				type: att.type,
				disposition: att.disposition,
				...(att.contentId ? { contentId: att.contentId } : {}),
			});
		}
		return metas;
	} catch (e) {
		if (written.length > 0) await bucket.delete(written).catch(() => {});
		throw e;
	}
}

/** Read scheduled attachment bytes back from R2 for delivery. Throws if a file is missing. */
export async function loadScheduledAttachments(
	bucket: Env["BUCKET"],
	metas: ScheduledAttachmentMeta[] | undefined,
): Promise<OutboundAttachment[]> {
	const out: OutboundAttachment[] = [];
	for (const meta of metas ?? []) {
		const obj = await bucket.get(meta.key);
		if (!obj) throw new Error(`Scheduled attachment "${meta.filename}" is missing`);
		const buffer = await obj.arrayBuffer();
		out.push({
			content: bytesToBase64(new Uint8Array(buffer)),
			filename: meta.filename,
			type: meta.type,
			disposition: meta.disposition,
			...(meta.contentId ? { contentId: meta.contentId } : {}),
		});
	}
	return out;
}

/** Remove scheduled attachment bytes from R2. */
export async function deleteScheduledAttachments(bucket: Env["BUCKET"], keys: string[]): Promise<void> {
	if (keys.length === 0) return;
	await bucket.delete(keys);
}

/**
 * Finish a successfully delivered scheduled send: remove its R2 blobs first, then the SQL row.
 * If R2 deletion fails the row stays in the table (the caller marks it failed) so its payload
 * still records the keys and a later cancel can clean them up — blobs are never orphaned.
 */
export async function finalizeScheduledSend(
	sql: { exec(query: string, ...params: unknown[]): unknown },
	bucket: Env["BUCKET"],
	rowId: string,
	attachmentKeys: string[],
): Promise<void> {
	await deleteScheduledAttachments(bucket, attachmentKeys);
	sql.exec(`DELETE FROM scheduled_emails WHERE id = ?`, rowId);
}

/** Returns the normalised ISO time, or an error message. */
export function validateSendAt(sendAt: string, now: Date = new Date()): { ok: true; iso: string } | { ok: false; error: string } {
	const t = new Date(sendAt).getTime();
	if (Number.isNaN(t)) return { ok: false, error: "send_at is not a valid date" };
	if (t < now.getTime() + MIN_SCHEDULE_LEAD_MS) return { ok: false, error: "send_at must be at least a minute in the future" };
	if (t > now.getTime() + MAX_SCHEDULE_LEAD_MS) return { ok: false, error: "send_at must be within 90 days" };
	return { ok: true, iso: new Date(t).toISOString() };
}

export interface ScheduledEmailSummary {
	id: string;
	kind: "compose" | "reply";
	send_at: string;
	status: "pending" | "sending" | "failed";
	error: string | null;
	to: string;
	subject: string;
}
