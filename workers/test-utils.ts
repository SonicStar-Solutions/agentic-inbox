// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Test helpers: in-memory stand-ins for the R2 bucket, the MailboxDO stub and
 * the `send_email` binding, so Hono routes can be exercised with
 * `app.request(path, init, env)` under plain Node.
 */

export interface StoredRow {
	folder: string;
	email: Record<string, any>;
	attachments: any[];
}

export function makeFakeMailboxStub() {
	const rows: StoredRow[] = [];
	const calls: string[] = [];
	const stub = {
		rows,
		calls,
		rateLimit: null as string | null,
		/** Cutoffs [purgeOlderThan] was called with, oldest call first. */
		purges: [] as string[],
		purgeResult: { deleted: 0, attachments: [] as { email_id: string; id: string; filename: string }[] },
		purgeError: null as Error | null,
		async purgeOlderThan(cutoffIso: string) {
			stub.purges.push(cutoffIso);
			if (stub.purgeError) throw stub.purgeError;
			return stub.purgeResult;
		},
		async checkSendRateLimit() {
			calls.push("checkSendRateLimit");
			return stub.rateLimit;
		},
		async createEmail(folder: string, email: Record<string, any>, attachments: any[] = []) {
			calls.push("createEmail");
			rows.push({ folder, email, attachments });
			return email;
		},
		async markThreadRead(_threadId: string) {
			calls.push("markThreadRead");
		},
		async getEmail(id: string) {
			const row = rows.find((r) => r.email.id === id);
			return row ? { ...row.email, folder_id: row.folder } : null;
		},
		async getFolders() {
			return [];
		},
		snoozed: new Map<string, { until: string; originalFolder: string }>(),
		async snoozeEmail(emailId: string, untilIso: string) {
			const row = rows.find((r) => r.email.id === emailId);
			if (!row || ["sent", "draft", "trash", "snoozed"].includes(row.folder)) return false;
			const originalFolder = stub.snoozed.get(emailId)?.originalFolder ?? row.folder;
			stub.snoozed.set(emailId, { until: untilIso, originalFolder });
			row.folder = "snoozed";
			row.email.read = true;
			return true;
		},
		async snoozeThread(threadId: string, untilIso: string) {
			const targets = rows.filter(
				(r) => r.email.thread_id === threadId && !["sent", "draft", "trash", "snoozed"].includes(r.folder),
			);
			for (const row of targets) {
				const originalFolder = stub.snoozed.get(row.email.id)?.originalFolder ?? row.folder;
				stub.snoozed.set(row.email.id, { until: untilIso, originalFolder });
				row.folder = "snoozed";
				row.email.read = true;
			}
			return targets.length;
		},
		async unsnoozeEmail(emailId: string) {
			const snooze = stub.snoozed.get(emailId);
			if (!snooze) return false;
			stub.snoozed.delete(emailId);
			const row = rows.find((r) => r.email.id === emailId);
			if (row) {
				row.folder = snooze.originalFolder;
				row.email.read = false;
			}
			return true;
		},
		async listSnoozed() {
			return [...stub.snoozed.entries()].map(([email_id, snooze]) => {
				const row = rows.find((r) => r.email.id === email_id);
				return {
					email_id,
					thread_id: row?.email.thread_id ?? null,
					subject: row?.email.subject ?? null,
					sender: row?.email.sender ?? null,
					snooze_until: snooze.until,
				};
			});
		},
		async deleteEmail(id: string) {
			calls.push("deleteEmail");
			const i = rows.findIndex((r) => r.email.id === id);
			if (i < 0) return null;
			const [row] = rows.splice(i, 1);
			return row.attachments;
		},
		upsertDraftCalls: [] as Record<string, any>[],
		/** Force the return value of upsertDraft in a test ("created", "updated", null). */
		upsertDraftResult: undefined as "created" | "updated" | null | undefined,
		upsertDraftError: null as Error | null,
		async upsertDraft(email: Record<string, any>) {
			calls.push("upsertDraft");
			stub.upsertDraftCalls.push(email);
			if (stub.upsertDraftError) throw stub.upsertDraftError;
			if (stub.upsertDraftResult !== undefined) return stub.upsertDraftResult;
			const i = rows.findIndex((r) => r.email.id === email.id);
			if (i >= 0) {
				const old = rows[i].email;
				if (rows[i].folder !== "draft") return null;
				rows[i].email = {
					...old,
					...email,
					in_reply_to: email.in_reply_to ?? old.in_reply_to ?? null,
					thread_id: email.thread_id ?? old.thread_id ?? null,
				};
				return "updated";
			}
			rows.push({
				folder: "draft",
				email: {
					...email,
					thread_id: email.thread_id ?? email.in_reply_to ?? email.id,
				},
				attachments: [],
			});
			return "created";
		},
		idempotencyKeys: new Map<string, { hash: string; token: string; status: number | null; body: string | null; createdAt: number }>(),
		async claimIdempotencyKey(key: string, requestHash: string) {
			const existing = stub.idempotencyKeys.get(key);
			if (existing && Date.now() - existing.createdAt < 24 * 60 * 60 * 1000) {
				if (existing.hash !== requestHash) return { state: "conflict" };
				if (existing.status === null) return { state: "in-progress" };
				return { state: "replay", status: existing.status, body: existing.body ?? "" };
			}
			const token = crypto.randomUUID();
			stub.idempotencyKeys.set(key, { hash: requestHash, token, status: null, body: null, createdAt: Date.now() });
			return { state: "new", token };
		},
		async completeIdempotencyKey(key: string, claimToken: string, status: number, body: string) {
			const row = stub.idempotencyKeys.get(key);
			if (row && row.token === claimToken) {
				row.status = status;
				row.body = body;
			}
		},
		async releaseIdempotencyKey(key: string, claimToken: string) {
			const row = stub.idempotencyKeys.get(key);
			if (row && row.token === claimToken && row.status === null) stub.idempotencyKeys.delete(key);
		},
		async hasMessageId(id: string) {
			return rows.some((r) => r.email.message_id === id);
		},
		async findImportThreadCandidates(normalized: string) {
			return rows
				.filter((r) => String(r.email.subject ?? "").toLowerCase().endsWith(normalized))
				.map((r) => ({
					thread_id: (r.email.thread_id as string) ?? (r.email.id as string),
					subject: r.email.subject as string,
					sender: r.email.sender as string,
					recipient: r.email.recipient as string,
					date: r.email.date as string,
				}));
		},
		async notifyChanged(_scope?: string) {
			calls.push("notifyChanged");
		},
		async findThreadBySubject(_subject: string, _sender?: string) {
			return null as string | null;
		},
		async findThreadByMessageIds(ids: string[]) {
			for (const id of ids) {
				const row = rows.find((r) => r.email.message_id === id);
				if (row) return (row.email.thread_id as string) ?? (row.email.id as string);
			}
			return null as string | null;
		},
	};
	return stub;
}

export type FakeMailboxStub = ReturnType<typeof makeFakeMailboxStub>;

export function makeFakeEnv(opts: {
	mailboxes?: string[];
	sendImpl?: (message: any) => Promise<{ messageId: string }>;
	emailAddresses?: string[];
	stubs?: Record<string, FakeMailboxStub>;
	importJobs?: Record<string, any>;
} = {}) {
	const mailboxes = new Set((opts.mailboxes ?? ["alice@example.com"]).map((m) => m.toLowerCase()));
	const stubs: Record<string, FakeMailboxStub> = opts.stubs ?? {};
	const objects = new Map<string, unknown>();
	const sent: any[] = [];
	const agentCalls: { name: string; url: string; body: any }[] = [];

	const env: any = {
		DOMAINS: "example.com",
		EMAIL_ADDRESSES: opts.emailAddresses ?? [],
		AI: {},
		EMAIL_MCP: {},
		BUCKET: {
			async head(key: string) {
				const m = key.match(/^mailboxes\/(.+)\.json$/);
				if (m) return mailboxes.has(m[1]) ? { key } : null;
				return objects.has(key) ? { key } : null;
			},
			async get(key: string) {
				if (!objects.has(key)) return null;
				const value = objects.get(key);
				return {
					body: value,
					json: async () => {
						if (typeof value === "string") {
							try { return JSON.parse(value); } catch { return {}; }
						}
						return value && typeof value === "object" ? value : {};
					},
					arrayBuffer: async () => {
						if (value instanceof Uint8Array) {
							return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
						}
						if (value instanceof ArrayBuffer) return value;
						if (typeof value === "string") return new TextEncoder().encode(value).buffer;
						return new ArrayBuffer(0);
					},
				};
			},
			async put(key: string, value: unknown) {
				objects.set(key, value);
			},
			async list(options: { prefix?: string } = {}) {
				const keys = new Set([...mailboxes].map((m) => `mailboxes/${m}.json`));
				for (const k of objects.keys()) keys.add(k);
				const prefix = options.prefix ?? "";
				return { objects: [...keys].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false };
			},
			async delete(keys: string | string[]) {
				for (const k of [keys].flat()) objects.delete(k);
			},
		},
		MAILBOX: {
			idFromName: (name: string) => name,
			get: (id: string) => (stubs[id] ??= makeFakeMailboxStub()),
		},
		IMPORT_JOB: {
			idFromName: (name: string) => name,
			get: (id: string) => (opts.importJobs ?? {})[id],
		},
		EMAIL: {
			async send(message: any) {
				sent.push(message);
				if (opts.sendImpl) return opts.sendImpl(message);
				return { messageId: "<provider-id-1@example.com>" };
			},
		},
		EMAIL_AGENT: {
			idFromName: (name: string) => name,
			get: (id: string) => ({
				async fetch(req: Request) {
					agentCalls.push({ name: id, url: req.url, body: await req.json() });
					return new Response("ok");
				},
			}),
		},
	};
	return { env, stubs, sent, agentCalls, objects };
}

export function fakeExecutionCtx() {
	const pending: Promise<unknown>[] = [];
	return {
		ctx: {
			waitUntil: (p: Promise<unknown>) => {
				pending.push(p);
			},
			passThroughOnException() {},
		} as unknown as ExecutionContext,
		flush: () => Promise.allSettled(pending),
	};
}

export const jsonPost = (body: unknown): RequestInit => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: typeof body === "string" ? body : JSON.stringify(body),
});

/** Build the argument `receiveEmail` expects from a raw RFC 822 string. */
export function rawEmailEvent(raw: string, envelopeTo?: string, envelopeFrom = "sender@example.net") {
	const bytes = new TextEncoder().encode(raw);
	return {
		raw: new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes);
				controller.close();
			},
		}),
		rawSize: bytes.byteLength,
		to: envelopeTo as string,
		from: envelopeFrom,
	};
}

export function rfc822(headers: Record<string, string>, body = "hello") {
	return Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n") + "\r\n\r\n" + body;
}
