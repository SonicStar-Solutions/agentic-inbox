// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { app, receiveEmail } from "../index";
import { fakeExecutionCtx, jsonPost, makeFakeEnv, rawEmailEvent, rfc822 } from "../test-utils";

const raw = rfc822({
	From: "Boss <boss@example.com>",
	To: "alice@example.com",
	Subject: "Quarterly report",
	"Message-ID": "<rule-1@example.com>",
});

function setup(settings: Record<string, unknown>) {
	const fake = makeFakeEnv();
	fake.objects.set("mailboxes/alice@example.com.json", settings);
	const stub: any = fake.env.MAILBOX.get("alice@example.com");
	stub.moveEmail = vi.fn(async (id: string, folderId: string) => {
		const row = stub.rows.find((r: any) => r.email.id === id);
		if (row) row.folder = folderId;
		return true;
	});
	stub.updateEmail = vi.fn(async () => null);
	stub.listLabels = vi.fn(async () => [{ id: "l-work", name: "Work" }]);
	stub.createLabel = vi.fn(async (name: string) => ({ id: `l-${name}`, name }));
	stub.bulkUpdate = vi.fn(async () => ({ count: 1, attachments: [] }));
	return { ...fake, stub };
}

async function deliver(env: any) {
	const { ctx, flush } = fakeExecutionCtx();
	await receiveEmail(rawEmailEvent(raw, "alice@example.com") as any, env, ctx);
	await flush();
}

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("inbound mail rules", () => {
	it("does nothing for disabled rules", async () => {
		const { env, stub, agentCalls } = setup({
			rules: [{ id: "r1", enabled: false, match: "all", conditions: [{ field: "from", contains: "boss" }], actions: [{ type: "move", folder: "archive" }] }],
		});
		await deliver(env);
		expect(stub.moveEmail).not.toHaveBeenCalled();
		expect(stub.rows[0].folder).toBe("inbox");
		expect(agentCalls).toHaveLength(1);
	});

	it("runs matching actions in order and stops at a stop rule", async () => {
		const { env, stub } = setup({
			rules: [
				{
					id: "r1",
					enabled: true,
					match: "all",
					conditions: [{ field: "from", contains: "boss@example.com" }],
					actions: [
						{ type: "star" },
						{ type: "label", label: "Work" },
						{ type: "label", label: "New label" },
						{ type: "move", folder: "archive" },
					],
				},
				{
					id: "r2",
					enabled: true,
					stop: true,
					match: "any",
					conditions: [{ field: "subject", contains: "report" }],
					actions: [{ type: "mark_read" }],
				},
				{
					id: "r3",
					enabled: true,
					match: "all",
					conditions: [{ field: "to", contains: "alice" }],
					actions: [{ type: "trash" }],
				},
			],
		});

		await deliver(env);

		expect(stub.updateEmail).toHaveBeenCalledWith(expect.any(String), { starred: true });
		expect(stub.bulkUpdate).toHaveBeenNthCalledWith(1, { action: "label", ids: [expect.any(String)], labelId: "l-work" });
		expect(stub.createLabel).toHaveBeenCalledWith("New label", "slate");
		expect(stub.bulkUpdate).toHaveBeenNthCalledWith(2, { action: "label", ids: [expect.any(String)], labelId: "l-New label" });
		expect(stub.moveEmail).toHaveBeenCalledWith(expect.any(String), "archive");
		expect(stub.updateEmail).toHaveBeenCalledWith(expect.any(String), { read: true });
		expect(stub.moveEmail).not.toHaveBeenCalledWith(expect.any(String), "trash");
		expect(stub.rows[0].folder).toBe("archive");
	});

	it("blocks senders into Spam and skips automation", async () => {
		const { env, stub, agentCalls } = setup({ blockedSenders: ["*@spam.example"] });
		const spamRaw = rfc822({ From: "Deal <x@spam.example>", To: "alice@example.com", Subject: "Buy now", "Message-ID": "<rule-2@spam.example>" });

		const { ctx, flush } = fakeExecutionCtx();
		await receiveEmail(rawEmailEvent(spamRaw, "alice@example.com") as any, env, ctx);
		await flush();

		expect(stub.moveEmail).toHaveBeenCalledWith(expect.any(String), "spam");
		expect(stub.rows[0].folder).toBe("spam");
		expect(agentCalls).toHaveLength(0);
	});

	it("forwards matching mail through the EMAIL binding", async () => {
		const { env, sent } = setup({
			fromName: "Alice",
			rules: [{ id: "r1", enabled: true, match: "all", conditions: [{ field: "subject", contains: "report" }], actions: [{ type: "forward", to: "cfo@example.net" }] }],
		});

		await deliver(env);

		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ to: "cfo@example.net", from: { email: "alice@example.com", name: "Alice" }, subject: "Fwd: Quarterly report" });
	});

	it("forwards the original attachments with the forwarded copy", async () => {
		const { env, sent } = setup({
			rules: [{ id: "r1", enabled: true, match: "all", conditions: [{ field: "subject", contains: "report" }], actions: [{ type: "forward", to: "cfo@example.net" }] }],
		});
		const boundary = "b1";
		const rawWithAttachment = [
			"From: Boss <boss@example.com>",
			"To: alice@example.com",
			"Subject: Quarterly report",
			"Message-ID: <rule-att@example.com>",
			`Content-Type: multipart/mixed; boundary="${boundary}"`,
			"",
			`--${boundary}`,
			"Content-Type: text/plain",
			"",
			"See attached.",
			`--${boundary}`,
			'Content-Type: text/plain; name="report.txt"',
			"Content-Transfer-Encoding: base64",
			'Content-Disposition: attachment; filename="report.txt"',
			"",
			Buffer.from("hello file").toString("base64"),
			`--${boundary}--`,
			"",
		].join("\r\n");

		const { ctx, flush } = fakeExecutionCtx();
		await receiveEmail(rawEmailEvent(rawWithAttachment, "alice@example.com") as any, env, ctx);
		await flush();

		expect(sent).toHaveLength(1);
		expect(sent[0].attachments).toHaveLength(1);
		expect(sent[0].attachments[0].filename).toBe("report.txt");
		expect(sent[0].attachments[0].type).toBe("text/plain");
		expect(new TextDecoder().decode(sent[0].attachments[0].content)).toBe("hello file");
	});

	it("skips document automation when a rule moves mail to Spam or Trash", async () => {
		const { env, stub, agentCalls } = setup({
			rules: [{ id: "r1", enabled: true, match: "all", conditions: [{ field: "from", contains: "boss" }], actions: [{ type: "move", folder: "spam" }] }],
		});
		await deliver(env);
		expect(stub.rows[0].folder).toBe("spam");
		expect(agentCalls).toHaveLength(0);
	});
});

describe("PUT /mailboxes/:id rule settings validation", () => {
	const put = (env: any, settings: unknown) =>
		app.request(
			"/api/v1/mailboxes/alice@example.com",
			{ ...jsonPost({ settings }), method: "PUT" },
			env,
			fakeExecutionCtx().ctx,
		);

	it("accepts valid rules and rejected malformed ones with 400", async () => {
		const { env } = makeFakeEnv();
		const good = {
			rules: [{ id: "r1", enabled: true, match: "all", conditions: [{ field: "from", contains: "boss" }], actions: [{ type: "star" }] }],
			blockedSenders: ["spam@example.net"],
		};
		expect((await put(env, good)).status).toBe(200);

		const bad = { rules: [{ id: "r1", enabled: true, match: "all", conditions: [], actions: [{ type: "star" }] }] };
		const res = await put(env, bad);
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error).toMatch(/condition/);
	});
});
