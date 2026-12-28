// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { getAppFeatures, getAppVersion, isAgentEnabled, isMcpEnabled } from "./features";

const bindings = { AI: {}, EMAIL_AGENT: {}, EMAIL_MCP: {} };

describe("feature flags", () => {
	it("defaults both flags to enabled when unset and the bindings exist", () => {
		expect(getAppFeatures(bindings)).toEqual({ aiAgent: true, mcp: true });
	});

	it("disables on false, \"false\" or \"0\", ignoring case and whitespace", () => {
		for (const value of [false, "false", "FALSE", " false ", "0"]) {
			expect(isAgentEnabled({ ...bindings, ENABLE_AI_AGENT: value })).toBe(false);
			expect(isMcpEnabled({ ...bindings, ENABLE_MCP: value })).toBe(false);
		}
	});

	it("keeps an unset or truthy flag enabled", () => {
		for (const value of [true, "true", "1", "", "yes"]) {
			expect(isAgentEnabled({ ...bindings, ENABLE_AI_AGENT: value })).toBe(true);
			expect(isMcpEnabled({ ...bindings, ENABLE_MCP: value })).toBe(true);
		}
	});

	it("reports disabled when the required binding is missing", () => {
		expect(isAgentEnabled({ EMAIL_AGENT: {}, EMAIL_MCP: {} })).toBe(false);
		expect(isAgentEnabled({ AI: {}, EMAIL_MCP: {} })).toBe(false);
		expect(isMcpEnabled({ AI: {}, EMAIL_AGENT: {} })).toBe(false);
	});

	it("keeps the flags independent", () => {
		expect(getAppFeatures({ ...bindings, ENABLE_AI_AGENT: "false" })).toEqual({ aiAgent: false, mcp: true });
		expect(getAppFeatures({ ...bindings, ENABLE_MCP: "0" })).toEqual({ aiAgent: true, mcp: false });
	});
});

describe("app version", () => {
	it("returns the trimmed APP_VERSION", () => {
		expect(getAppVersion({ APP_VERSION: "  1.2.3 " })).toBe("1.2.3");
	});

	it("falls back to a non-empty version when unset or blank", () => {
		expect(getAppVersion({})).toBe("0.0.0-dev");
		expect(getAppVersion({ APP_VERSION: "   " })).toBe("0.0.0-dev");
	});
});
