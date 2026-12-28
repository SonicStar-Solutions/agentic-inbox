// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { makeFakeEnv } from "../test-utils";
import {
	base64DecodedSize,
	deleteScheduledAttachments,
	finalizeScheduledSend,
	InvalidScheduledAttachmentError,
	loadScheduledAttachments,
	ScheduleRequestSchema,
	scheduledAttachmentsOverLimit,
	storeScheduledAttachments,
	validateSendAt,
} from "./scheduled";

const email = { to: "dave@example.net", from: "alice@example.com", subject: "Hi", text: "hello" };
const now = new Date("2026-11-14T12:00:00Z");

describe("validateSendAt (#89)", () => {
	it("accepts a time between a minute and 90 days ahead", () => {
		expect(validateSendAt("2026-11-14T12:05:00Z", now)).toEqual({ ok: true, iso: "2026-11-14T12:05:00.000Z" });
		expect(validateSendAt("2027-01-01T00:00:00Z", now).ok).toBe(true);
	});
	it("rejects past, too-soon, too-far and invalid times", () => {
		expect(validateSendAt("2026-11-14T11:00:00Z", now).ok).toBe(false);
		expect(validateSendAt("2026-11-14T12:00:30Z", now).ok).toBe(false);
		expect(validateSendAt("2027-06-01T00:00:00Z", now).ok).toBe(false);
		expect(validateSendAt("soon", now).ok).toBe(false);
	});
});

describe("ScheduleRequestSchema", () => {
	it("accepts compose and reply requests", () => {
		expect(ScheduleRequestSchema.safeParse({ kind: "compose", send_at: "x", email }).success).toBe(true);
		expect(ScheduleRequestSchema.safeParse({ kind: "reply", originalEmailId: "e1", send_at: "x", email }).success).toBe(true);
	});
	it("requires the original for a reply and accepts attachments", () => {
		expect(ScheduleRequestSchema.safeParse({ kind: "reply", send_at: "x", email }).success).toBe(false);
		const withAtt = { ...email, attachments: [{ content: "QQ==", filename: "a.txt", type: "text/plain", disposition: "attachment" }] };
		expect(ScheduleRequestSchema.safeParse({ kind: "compose", send_at: "x", email: withAtt }).success).toBe(true);
	});
});

describe("scheduled attachments", () => {
	it("computes base64 decoded size and the 25 MB limit", () => {
		expect(base64DecodedSize("QQ==")).toBe(1);
		expect(base64DecodedSize("QUJD")).toBe(3);
		expect(scheduledAttachmentsOverLimit([{ content: "QQ==" }], 0)).toBe(true);
		expect(scheduledAttachmentsOverLimit([{ content: "QQ==" }], 1)).toBe(false);
		expect(scheduledAttachmentsOverLimit([], 0)).toBe(false);
		expect(scheduledAttachmentsOverLimit(undefined, 0)).toBe(false);
	});

	it("stores bytes in R2 and loads them back as base64", async () => {
		const { env, objects } = makeFakeEnv();
		const original = { content: btoa("hello world"), filename: "a/../b.txt", type: "text/plain", disposition: "attachment" as const, contentId: "cid-1" };

		const metas = await storeScheduledAttachments(env.BUCKET, "job-1", [original]);

		expect(metas).toHaveLength(1);
		expect(metas[0].key).toBe("attachments/scheduled/job-1/" + metas[0].key.split("/")[3] + "/a_.._b.txt");
		expect(metas[0]).toMatchObject({ filename: "a_.._b.txt", type: "text/plain", disposition: "attachment", contentId: "cid-1" });
		expect(objects.get(metas[0].key)).toBeInstanceOf(Uint8Array);

		const loaded = await loadScheduledAttachments(env.BUCKET, metas);
		expect(loaded).toEqual([{ ...original, filename: "a_.._b.txt" }]);

		await deleteScheduledAttachments(env.BUCKET, metas.map((m) => m.key));
		expect(objects.has(metas[0].key)).toBe(false);
	});

	it("cleans up already-written objects when a later attachment fails to upload", async () => {
		const { env, objects } = makeFakeEnv();
		const realPut = env.BUCKET.put.bind(env.BUCKET);
		let puts = 0;
		env.BUCKET.put = async (key: string, value: unknown) => {
			puts++;
			if (puts === 2) throw new Error("R2 unavailable");
			await realPut(key, value);
		};
		const attachments = [
			{ content: "QQ==", filename: "one.txt", type: "text/plain", disposition: "attachment" as const },
			{ content: "Qg==", filename: "two.txt", type: "text/plain", disposition: "attachment" as const },
		];

		await expect(storeScheduledAttachments(env.BUCKET, "job-2", attachments)).rejects.toThrow("R2 unavailable");
		expect([...objects.keys()].filter((k) => k.startsWith("attachments/scheduled/job-2/"))).toEqual([]);
	});

	it("rejects invalid base64 and writes nothing", async () => {
		const { env, objects } = makeFakeEnv();
		const attachments = [
			{ content: "QQ==", filename: "one.txt", type: "text/plain", disposition: "attachment" as const },
			{ content: "!!!not-base64!!!", filename: "bad.txt", type: "text/plain", disposition: "attachment" as const },
		];

		await expect(storeScheduledAttachments(env.BUCKET, "job-3", attachments)).rejects.toBeInstanceOf(InvalidScheduledAttachmentError);
		expect([...objects.keys()].filter((k) => k.startsWith("attachments/scheduled/job-3/"))).toEqual([]);
	});

	it("throws when a stored attachment is missing", async () => {
		const { env } = makeFakeEnv();
		await expect(
			loadScheduledAttachments(env.BUCKET, [{ key: "attachments/scheduled/job-1/x/missing.txt", filename: "missing.txt", type: "text/plain", disposition: "attachment" }]),
		).rejects.toThrow("missing");
	});

	it("finalizeScheduledSend keeps the SQL row when R2 cleanup fails, so the keys are not orphaned", async () => {
		const { env } = makeFakeEnv();
		const sqlCalls: string[] = [];
		const sql = { exec: (query: string) => { sqlCalls.push(query); return []; } };
		const failingBucket = { delete: async () => { throw new Error("R2 down"); } } as any;

		await expect(
			finalizeScheduledSend(sql, failingBucket, "s1", ["attachments/scheduled/s1/x/a.txt"]),
		).rejects.toThrow("R2 down");
		expect(sqlCalls).toEqual([]);

		env.BUCKET.delete = async () => {};
		await finalizeScheduledSend(sql, env.BUCKET, "s1", ["attachments/scheduled/s1/x/a.txt"]);
		expect(sqlCalls).toEqual([expect.stringContaining("DELETE FROM scheduled_emails")]);
	});
});
