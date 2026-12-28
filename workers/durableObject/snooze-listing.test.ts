// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		ctx: any;
		env: any;
		constructor(state: any, env: any) {
			this.ctx = state;
			this.env = env;
		}
	},
}));

import { MailboxDO } from "./index";
import { makeSqliteState } from "./sqlite-harness";

function setup() {
	const { state, db } = makeSqliteState();
	const mailbox = new MailboxDO(state as any, {} as any);
	const insert = db.prepare(
		`INSERT INTO emails (id, folder_id, subject, sender, recipient, date, read, starred, body, thread_id)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	insert.run("i1", "inbox", "Inbox one", "a@x.test", "alice@example.com", "2026-01-02T00:00:00.000Z", 0, 0, "body inbox", "t-inbox");
	insert.run("s1", "snoozed", "Snoozed one", "b@x.test", "alice@example.com", "2026-01-03T00:00:00.000Z", 1, 0, "body snoozed", "t-snooze");
	insert.run("i2", "inbox", "Inbox thread", "c@x.test", "alice@example.com", "2026-01-04T00:00:00.000Z", 0, 0, "body inbox 2", "t-thread");
	insert.run("s2", "snoozed", "Snoozed thread", "d@x.test", "alice@example.com", "2026-01-05T00:00:00.000Z", 1, 0, "body snoozed 2", "t-thread");
	return { mailbox, db };
}

describe("snoozed folder is hidden from every normal email listing", () => {
	it("getEmails() without a folder excludes snoozed mail and countEmails() matches", async () => {
		const { mailbox } = setup();

		const rows = await mailbox.getEmails();
		expect(rows.map((r: any) => r.id).sort()).toEqual(["i1", "i2"]);
		expect(await mailbox.countEmails()).toBe(2);
	});

	it("getEmails({ thread_id }) and countEmails({ thread_id }) exclude snoozed messages in the thread", async () => {
		const { mailbox } = setup();

		const rows = await mailbox.getEmails({ thread_id: "t-thread" });
		expect(rows.map((r: any) => r.id)).toEqual(["i2"]);
		expect(await mailbox.countEmails({ thread_id: "t-thread" })).toBe(1);
	});

	it("getEmails({ folder: 'snoozed' }) and countEmails({ folder: 'snoozed' }) return nothing", async () => {
		const { mailbox } = setup();

		expect(await mailbox.getEmails({ folder: "snoozed" })).toEqual([]);
		expect(await mailbox.countEmails({ folder: "snoozed" })).toBe(0);
		expect((await mailbox.getEmails({ folder: "inbox" })).map((r: any) => r.id).sort()).toEqual(["i1", "i2"]);
		expect(await mailbox.countEmails({ folder: "inbox" })).toBe(2);
	});

	it("threaded listing and count exclude snoozed mail and refuse the snoozed folder", async () => {
		const { mailbox } = setup();

		const inbox = await mailbox.getThreadedEmails({ folder: "inbox" });
		expect(inbox.map((r: any) => r.id).sort()).toEqual(["i1", "i2"]);
		expect(inbox.find((r: any) => r.id === "i2")?.thread_count).toBe(1);
		expect(await mailbox.countThreadedEmails("inbox")).toBe(2);

		expect(await mailbox.getThreadedEmails({ folder: "snoozed" })).toEqual([]);
		expect(await mailbox.countThreadedEmails("snoozed")).toBe(0);
		expect(await mailbox.countThreadedEmails("draft")).toBe(0);
	});
});
