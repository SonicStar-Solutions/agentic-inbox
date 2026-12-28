// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/** Server-side mail rules: pure matching + action planning, plus settings validation. */

export type RuleField = "from" | "to" | "subject";
export type RuleAction =
	| { type: "move"; folder: string }
	| { type: "label"; label: string }
	| { type: "star" }
	| { type: "mark_read" }
	| { type: "trash" }
	| { type: "forward"; to: string };

export interface MailRule {
	id: string;
	enabled: boolean;
	match: "all" | "any";
	conditions: { field: RuleField; contains: string }[];
	actions: RuleAction[];
	stop?: boolean;
}

export interface InboundRuleInput {
	from: string;
	to: string;
	subject: string;
	hasAttachment?: boolean;
}

const FIELDS: RuleField[] = ["from", "to", "subject"];
const MAX_RULES = 50;
const MAX_ACTIONS = 10;
const MAX_CONDITIONS = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Returns an error message when the rules/blockedSenders part of a settings blob is invalid. */
export function validateRuleSettings(settings: Record<string, unknown>): string | null {
	if (settings.rules !== undefined) {
		const rules = settings.rules;
		if (!Array.isArray(rules)) return "rules must be an array";
		if (rules.length > MAX_RULES) return `A mailbox can have at most ${MAX_RULES} rules`;
		for (const rule of rules) {
			if (!isRecord(rule)) return "Each rule must be an object";
			if (typeof rule.id !== "string" || !rule.id.trim()) return "Each rule needs a non-empty id";
			if (rule.enabled !== undefined && typeof rule.enabled !== "boolean") return "Rule enabled must be a boolean";
			if (rule.stop !== undefined && typeof rule.stop !== "boolean") return "Rule stop must be a boolean";
			if (rule.match !== "all" && rule.match !== "any") return 'Rule match must be "all" or "any"';
			if (!Array.isArray(rule.conditions) || rule.conditions.length === 0) return "Each rule needs at least one condition";
			if (rule.conditions.length > MAX_CONDITIONS) return `A rule can have at most ${MAX_CONDITIONS} conditions`;
			for (const condition of rule.conditions) {
				if (!isRecord(condition)) return "Each condition must be an object";
				if (!FIELDS.includes(condition.field as RuleField)) return 'Condition field must be "from", "to" or "subject"';
				if (typeof condition.contains !== "string" || !condition.contains.trim()) return "Condition contains must be a non-empty string";
				if (condition.contains.length > 200) return "Condition contains must be 200 characters or fewer";
			}
			if (!Array.isArray(rule.actions) || rule.actions.length === 0) return "Each rule needs at least one action";
			if (rule.actions.length > MAX_ACTIONS) return `A rule can have at most ${MAX_ACTIONS} actions`;
			for (const action of rule.actions) {
				const problem = validateAction(action);
				if (problem) return problem;
			}
		}
	}
	if (settings.blockedSenders !== undefined) {
		if (!Array.isArray(settings.blockedSenders)) return "blockedSenders must be an array";
		for (const entry of settings.blockedSenders) {
			if (typeof entry !== "string") return "blockedSenders entries must be strings";
			const value = entry.trim().toLowerCase();
			const valid = EMAIL_RE.test(value) || /^\*@[^\s@]+\.[^\s@]+$/.test(value);
			if (!valid) return `blockedSenders entry "${entry}" must be an email address or *@domain`;
		}
	}
	return null;
}

function validateAction(action: unknown): string | null {
	if (!isRecord(action) || typeof action.type !== "string") return "Each action must be an object with a type";
	switch (action.type) {
		case "move":
			return typeof action.folder === "string" && action.folder.trim() ? null : "move action needs a folder";
		case "label":
			return typeof action.label === "string" && action.label.trim() ? null : "label action needs a label";
		case "star":
		case "mark_read":
		case "trash":
			return null;
		case "forward":
			return typeof action.to === "string" && EMAIL_RE.test(action.to.trim()) ? null : "forward action needs a valid recipient email";
		default:
			return `Unknown rule action "${action.type}"`;
	}
}

/** Read the enabled rules from a settings blob, ignoring malformed entries. */
export function rulesFromSettings(settings: Record<string, unknown> | undefined): MailRule[] {
	if (!settings || !Array.isArray(settings.rules)) return [];
	return (settings.rules as MailRule[]).filter(
		(rule) =>
			isRecord(rule) &&
			rule.enabled !== false &&
			(rule.match === "all" || rule.match === "any") &&
			Array.isArray(rule.conditions) &&
			rule.conditions.length > 0 &&
			Array.isArray(rule.actions) &&
			rule.actions.length > 0,
	);
}

/** Blocked senders from a settings blob, lowercase. Supports exact addresses and `*@domain`. */
export function blockedSendersFromSettings(settings: Record<string, unknown> | undefined): string[] {
	if (!settings || !Array.isArray(settings.blockedSenders)) return [];
	return (settings.blockedSenders as unknown[]).filter((s): s is string => typeof s === "string").map((s) => s.trim().toLowerCase());
}

export function isBlockedSender(blocked: string[], from: string): boolean {
	const sender = from.trim().toLowerCase();
	if (!sender) return false;
	return blocked.some((entry) => {
		if (entry === sender) return true;
		if (entry.startsWith("*@")) {
			const domain = sender.slice(sender.lastIndexOf("@") + 1);
			return sender.includes("@") && domain === entry.slice(2);
		}
		return false;
	});
}

export function matchesRule(rule: MailRule, input: InboundRuleInput): boolean {
	if (rule.enabled === false) return false;
	const values: Record<RuleField, string> = {
		from: input.from.toLowerCase(),
		to: input.to.toLowerCase(),
		subject: input.subject.toLowerCase(),
	};
	const checks = rule.conditions.map((condition) => values[condition.field].includes(condition.contains.trim().toLowerCase()));
	return rule.match === "any" ? checks.some(Boolean) : checks.every(Boolean);
}

/**
 * Deterministic plan for an inbound message: blocked senders go to Spam;
 * otherwise every enabled matching rule contributes its actions in order until
 * a rule with `stop: true` matches.
 */
export function planInboundActions(
	settings: Record<string, unknown> | undefined,
	input: InboundRuleInput,
): RuleAction[] {
	if (isBlockedSender(blockedSendersFromSettings(settings), input.from)) {
		return [{ type: "move", folder: "spam" }];
	}
	const actions: RuleAction[] = [];
	for (const rule of rulesFromSettings(settings)) {
		if (!matchesRule(rule, input)) continue;
		actions.push(...rule.actions);
		if (rule.stop) break;
	}
	return actions;
}
