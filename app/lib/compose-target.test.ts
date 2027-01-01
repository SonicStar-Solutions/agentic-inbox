// @vitest-environment jsdom
// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { beforeEach, describe, expect, it } from "vitest";
import {
	composeFromGroups,
	defaultComposeMailbox,
	domainCanCompose,
	domainComposeError,
	explicitDomainMailbox,
	isDomainComposePicker,
	lastUsedMailbox,
	mailboxForFrom,
	pendingSignatureBody,
	rememberMailbox,
	shouldHoldDomainComposeInit,
} from "./compose-target";

const boxes = [
	{ email: "ada@example.com", name: "Ada", settings: { fromName: "Ada L", aliases: ["hello@example.com", "hi@example.com"] } },
	{ email: "grace@example.com", name: "grace@example.com", fromName: "Grace" },
	{ email: "other@elsewhere.test" },
];

describe("compose-target storage", () => {
	beforeEach(() => localStorage.clear());

	it("round-trips the last-used mailbox under a lowercased domain key", () => {
		expect(lastUsedMailbox("Example.COM")).toBeNull();
		rememberMailbox("Example.COM", "ada@example.com");
		expect(lastUsedMailbox("example.com")).toBe("ada@example.com");
		expect(localStorage.getItem("agentic-inbox:compose-from:example.com")).toBe("ada@example.com");
	});

	it("returns null for a blank domain and ignores blank writes", () => {
		rememberMailbox("   ", "ada@example.com");
		rememberMailbox("example.com", "   ");
		expect(lastUsedMailbox("")).toBeNull();
		expect(lastUsedMailbox("example.com")).toBeNull();
	});
});

describe("defaultComposeMailbox", () => {
	beforeEach(() => localStorage.clear());

	it("falls back to the first mailbox in the domain in list order", () => {
		expect(defaultComposeMailbox(boxes, "example.com")).toBe("ada@example.com");
		expect(defaultComposeMailbox([], "example.com")).toBeUndefined();
		expect(defaultComposeMailbox(boxes, "nowhere.test")).toBeUndefined();
	});

	it("uses the remembered mailbox when it still exists, comparing case-insensitively", () => {
		rememberMailbox("example.com", "GRACE@example.com");
		expect(defaultComposeMailbox(boxes, "EXAMPLE.com")).toBe("grace@example.com");
	});

	it("falls back to the first mailbox when the remembered one is stale or outside the domain", () => {
		rememberMailbox("example.com", "deleted@example.com");
		expect(defaultComposeMailbox(boxes, "example.com")).toBe("ada@example.com");
		rememberMailbox("example.com", "other@elsewhere.test");
		expect(defaultComposeMailbox(boxes, "example.com")).toBe("ada@example.com");
	});
});

describe("mailboxForFrom", () => {
	it("resolves an exact mailbox address before any alias", () => {
		expect(mailboxForFrom(boxes, "GRACE@example.com")?.email).toBe("grace@example.com");
	});

	it("resolves an alias to its owning mailbox", () => {
		expect(mailboxForFrom(boxes, "HELLO@example.com")?.email).toBe("ada@example.com");
	});

	it("returns undefined for unknown or blank input", () => {
		expect(mailboxForFrom(boxes, "nobody@example.com")).toBeUndefined();
		expect(mailboxForFrom(boxes, "")).toBeUndefined();
	});
});

describe("composeFromGroups", () => {
	it("groups each mailbox with its primary address and unique aliases", () => {
		const groups = composeFromGroups([
			{ email: "ada@example.com", name: "Ada", settings: { aliases: ["hello@example.com", "HELLO@example.com", "ADA@example.com"] } },
			{ email: "grace@example.com", name: "Grace", fromName: "Grace Hopper" },
		]);
		expect(groups).toEqual([
			{ mailbox: "ada@example.com", label: "Ada (ada@example.com)", options: ["ada@example.com", "hello@example.com"] },
			{ mailbox: "grace@example.com", label: "Grace Hopper (grace@example.com)", options: ["grace@example.com"] },
		]);
	});
});

describe("isDomainComposePicker", () => {
	it("is active for a new message in domain scope, including a synthetic restore draft", () => {
		expect(isDomainComposePicker({ mode: "new" }, "example.com", undefined)).toBe(true);
		expect(isDomainComposePicker({ mode: "new", draftEmail: { id: "" } }, "example.com", "")).toBe(true);
	});

	it("is off outside domain scope, for replies/forwards/drafts, and once a draft is saved", () => {
		expect(isDomainComposePicker({ mode: "new" }, undefined, undefined)).toBe(false);
		expect(isDomainComposePicker({ mode: "reply" }, "example.com", undefined)).toBe(false);
		expect(isDomainComposePicker({ mode: "forward" }, "example.com", undefined)).toBe(false);
		expect(isDomainComposePicker({ mode: "new", draftEmail: { id: "draft-1" } }, "example.com", undefined)).toBe(false);
		expect(isDomainComposePicker({ mode: "new" }, "example.com", "draft-1")).toBe(false);
	});
});

describe("domainCanCompose", () => {
	it("stays enabled while the mailbox list is unknown (loading or failed)", () => {
		expect(domainCanCompose(undefined, "example.com")).toBe(true);
	});

	it("is enabled when the domain has a mailbox and disabled only for a loaded, empty domain", () => {
		expect(domainCanCompose(boxes, "Example.com")).toBe(true);
		expect(domainCanCompose(boxes, "nowhere.test")).toBe(false);
		expect(domainCanCompose([], "example.com")).toBe(false);
	});
});

describe("shouldHoldDomainComposeInit", () => {
	it("holds only while the domain list is loading and no target mailbox is known", () => {
		expect(shouldHoldDomainComposeInit({ isDomainNewCompose: true, hasTargetMailbox: false, listLoading: true })).toBe(true);
		expect(shouldHoldDomainComposeInit({ isDomainNewCompose: true, hasTargetMailbox: true, listLoading: true })).toBe(false);
		expect(shouldHoldDomainComposeInit({ isDomainNewCompose: true, hasTargetMailbox: false, listLoading: false })).toBe(false);
		expect(shouldHoldDomainComposeInit({ isDomainNewCompose: false, hasTargetMailbox: false, listLoading: true })).toBe(false);
	});
});

describe("domainComposeError", () => {
	it("is silent while loading, when a target mailbox exists, or outside domain new compose", () => {
		expect(domainComposeError({ isDomainNewCompose: true, hasTargetMailbox: false, listLoading: true, listFailed: false })).toBeNull();
		expect(domainComposeError({ isDomainNewCompose: true, hasTargetMailbox: true, listLoading: false, listFailed: true })).toBeNull();
		expect(domainComposeError({ isDomainNewCompose: false, hasTargetMailbox: false, listLoading: false, listFailed: true })).toBeNull();
	});

	it("reports a load failure or an empty domain once the list has settled", () => {
		expect(domainComposeError({ isDomainNewCompose: true, hasTargetMailbox: false, listLoading: false, listFailed: true })).toMatch(/could not load/i);
		expect(domainComposeError({ isDomainNewCompose: true, hasTargetMailbox: false, listLoading: false, listFailed: false })).toMatch(/no mailboxes/i);
	});
});

describe("pendingSignatureBody", () => {
	it("inserts the signature when the body is still the untouched initial body", () => {
		expect(pendingSignatureBody("", "", "<p><br></p>sig")).toBe("<p><br></p>sig");
	});

	it("returns null when the user edited the body or there is no signature", () => {
		expect(pendingSignatureBody("my text", "", "<p><br></p>sig")).toBeNull();
		expect(pendingSignatureBody("", "", "")).toBeNull();
	});
});

describe("explicitDomainMailbox", () => {
	it("finds the restored/queued mailbox case-insensitively and ignores a missing id", () => {
		expect(explicitDomainMailbox(boxes, "GRACE@example.com")?.email).toBe("grace@example.com");
		expect(explicitDomainMailbox(boxes, undefined)).toBeUndefined();
		expect(explicitDomainMailbox(boxes, "nobody@example.com")).toBeUndefined();
	});
});
