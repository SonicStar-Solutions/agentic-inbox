// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { domainOf, groupByDomain, inboxUnread, mailboxDisplayName, mailboxesInDomain } from "./mailbox-groups";

describe("groupByDomain", () => {
	const boxes = [
		{ email: "hello@b.example" },
		{ email: "billing@A.example" },
		{ email: "ops@a.example" },
		{ email: "hi@c.example" },
	];

	it("groups by lower-cased domain, keeping item order", () => {
		const groups = groupByDomain(boxes);
		expect(groups.map((g) => g.domain)).toEqual(["a.example", "b.example", "c.example"]);
		expect(groups[0].items.map((i) => i.email)).toEqual(["billing@A.example", "ops@a.example"]);
	});

	it("puts configured domains first, in the configured order", () => {
		const groups = groupByDomain(boxes, ["c.example", "B.example"]);
		expect(groups.map((g) => g.domain)).toEqual(["c.example", "b.example", "a.example"]);
	});

	it("returns nothing for no mailboxes", () => {
		expect(groupByDomain([])).toEqual([]);
	});
});

describe("domainOf", () => {
	it("reads the part after the last @", () => {
		expect(domainOf("A@Example.com")).toBe("example.com");
		expect(domainOf("nope")).toBe("");
	});
});

describe("mailboxesInDomain", () => {
	const boxes = [
		{ email: "hello@A.example", id: "hello" },
		{ email: "billing@a.example", id: "billing" },
		{ email: "hi@b.example", id: "hi" },
		{ email: "nope", id: "nope" },
	];

	it("filters by domain case-insensitively, keeping item order", () => {
		expect(mailboxesInDomain(boxes, "a.example").map((m) => m.id)).toEqual(["hello", "billing"]);
		expect(mailboxesInDomain(boxes, "A.EXAMPLE").map((m) => m.id)).toEqual(["hello", "billing"]);
	});

	it("excludes addresses without a domain and never matches an empty domain", () => {
		expect(mailboxesInDomain(boxes, "b.example").map((m) => m.id)).toEqual(["hi"]);
		expect(mailboxesInDomain(boxes, "")).toEqual([]);
	});
});

describe("inboxUnread", () => {
	it("returns the inbox unread count, ignoring other folders", () => {
		expect(inboxUnread([
			{ id: "sent", name: "Sent", unreadCount: 4 },
			{ id: "inbox", name: "Inbox", unreadCount: 7 },
			{ id: "archive", name: "Archive", unreadCount: 2 },
		])).toBe(7);
	});

	it("falls back to 0 when there is no inbox folder", () => {
		expect(inboxUnread([{ id: "archive", name: "Archive", unreadCount: 3 }])).toBe(0);
		expect(inboxUnread([])).toBe(0);
	});
});

describe("mailboxDisplayName", () => {
	it("prefers the From name, then a distinct name, then the local part", () => {
		expect(mailboxDisplayName({ email: "a@x.com", name: "a@x.com", fromName: "Ada" })).toBe("Ada");
		expect(mailboxDisplayName({ email: "a@x.com", name: "Studio", settings: {} })).toBe("Studio");
		expect(mailboxDisplayName({ email: "a@x.com", name: "A@X.com" })).toBe("a");
	});
});
