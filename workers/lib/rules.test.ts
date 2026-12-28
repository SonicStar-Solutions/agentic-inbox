// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { isBlockedSender, matchesRule, planInboundActions, validateRuleSettings, type MailRule } from "./rules";

const rule = (overrides: Partial<MailRule> = {}): MailRule => ({
	id: "r1",
	enabled: true,
	match: "all",
	conditions: [{ field: "from", contains: "boss@example.com" }],
	actions: [{ type: "star" }],
	...overrides,
});

const input = { from: "Boss@Example.com", to: "alice@example.com", subject: "Quarterly report", hasAttachment: true };

describe("mail rule matching", () => {
	it("matches all/any conditions case-insensitively across from/to/subject", () => {
		expect(matchesRule(rule(), input)).toBe(true);
		expect(matchesRule(rule({ conditions: [{ field: "from", contains: "boss" }, { field: "subject", contains: "invoice" }] }), input)).toBe(false);
		expect(matchesRule(rule({ match: "any", conditions: [{ field: "from", contains: "nobody" }, { field: "subject", contains: "report" }] }), input)).toBe(true);
		expect(matchesRule(rule({ conditions: [{ field: "to", contains: "alice" }] }), input)).toBe(true);
	});

	it("disabled rules never match or act", () => {
		const settings = { rules: [rule({ enabled: false })] };
		expect(matchesRule(rule({ enabled: false }), input)).toBe(false);
		expect(planInboundActions(settings, input)).toEqual([]);
	});
});

describe("planInboundActions", () => {
	it("collects actions in rule order and stops after a stop rule", () => {
		const settings = {
			rules: [
				rule({ id: "a", conditions: [{ field: "from", contains: "boss" }], actions: [{ type: "star" }, { type: "label", label: "Work" }] }),
				rule({ id: "b", stop: true, conditions: [{ field: "subject", contains: "report" }], actions: [{ type: "move", folder: "archive" }] }),
				rule({ id: "c", conditions: [{ field: "to", contains: "alice" }], actions: [{ type: "mark_read" }] }),
			],
		};
		expect(planInboundActions(settings, input)).toEqual([
			{ type: "star" },
			{ type: "label", label: "Work" },
			{ type: "move", folder: "archive" },
		]);
	});

	it("sends blocked senders (exact or *@domain) to Spam and skips rules", () => {
		const settings = {
			blockedSenders: ["spammer@example.net", "*@annoying.example"],
			rules: [rule()],
		};
		expect(isBlockedSender(["spammer@example.net"], "SPAMMER@example.net")).toBe(true);
		expect(isBlockedSender(["*@annoying.example"], "x@annoying.example")).toBe(true);
		expect(isBlockedSender(["*@annoying.example"], "x@foo.annoying.example")).toBe(false);
		expect(isBlockedSender(["*@annoying.example"], "x@example.com")).toBe(false);
		expect(isBlockedSender(["*@annoying.example"], "annoying.example")).toBe(false);
		expect(planInboundActions(settings, { ...input, from: "spammer@example.net" })).toEqual([{ type: "move", folder: "spam" }]);
		expect(planInboundActions(settings, { ...input, from: "a@annoying.example" })).toEqual([{ type: "move", folder: "spam" }]);
	});

	it("ignores malformed rules in settings", () => {
		expect(planInboundActions({ rules: [{ id: "bad" }, null, "nope"] }, input)).toEqual([]);
	});
});

describe("validateRuleSettings", () => {
	it("accepts valid rules and blocked senders", () => {
		expect(validateRuleSettings({})).toBeNull();
		expect(
			validateRuleSettings({
				rules: [
					rule({
						actions: [
							{ type: "move", folder: "archive" },
							{ type: "label", label: "Work" },
							{ type: "forward", to: "me@example.net" },
							{ type: "trash" },
						],
					}),
				],
				blockedSenders: ["a@example.net", "*@spam.example"],
			}),
		).toBeNull();
	});

	it("rejects malformed rules, actions and blocked senders", () => {
		expect(validateRuleSettings({ rules: "x" })).toMatch(/array/);
		expect(validateRuleSettings({ rules: [{ ...rule(), id: "" }] })).toMatch(/id/);
		expect(validateRuleSettings({ rules: [{ ...rule(), conditions: [] }] })).toMatch(/condition/);
		expect(validateRuleSettings({ rules: [{ ...rule(), conditions: [{ field: "body", contains: "x" }] }] })).toMatch(/field/);
		expect(validateRuleSettings({ rules: [{ ...rule(), stop: "false" }] })).toMatch(/stop/);
		expect(validateRuleSettings({ rules: [{ ...rule(), actions: [{ type: "nope" }] }] })).toMatch(/Unknown/);
		expect(validateRuleSettings({ rules: [{ ...rule(), actions: [{ type: "move" }] }] })).toMatch(/folder/);
		expect(validateRuleSettings({ rules: [{ ...rule(), actions: [{ type: "forward", to: "not-an-email" }] }] })).toMatch(/recipient/);
		expect(validateRuleSettings({ blockedSenders: ["not-an-email"] })).toMatch(/blockedSenders/);
	});
});
