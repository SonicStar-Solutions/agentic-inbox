// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { app } from "../index";
import { fakeExecutionCtx, makeFakeEnv } from "../test-utils";

async function getConfig(env: any): Promise<any> {
	const res = await app.request("/api/v1/config", {}, env, fakeExecutionCtx().ctx);
	expect(res.status).toBe(200);
	return res.json();
}

describe("GET /api/v1/config", () => {
	it("returns domains, email addresses, features and version", async () => {
		const { env } = makeFakeEnv();
		env.EMAIL_ADDRESSES = ["alice@example.com"];

		expect(await getConfig(env)).toEqual({
			domains: ["example.com"],
			emailAddresses: ["alice@example.com"],
			features: { aiAgent: true, mcp: true },
			version: "0.0.0-dev",
		});
	});

	it("reports features disabled by ENABLE_AI_AGENT / ENABLE_MCP", async () => {
		const { env } = makeFakeEnv();
		env.ENABLE_AI_AGENT = "false";
		env.ENABLE_MCP = "0";

		const body = await getConfig(env);
		expect(body.features).toEqual({ aiAgent: false, mcp: false });
	});

	it("reports a feature disabled when its binding is missing", async () => {
		const { env } = makeFakeEnv();
		env.AI = undefined;
		env.EMAIL_MCP = undefined;

		const body = await getConfig(env);
		expect(body.features).toEqual({ aiAgent: false, mcp: false });
	});

	it("reports APP_VERSION when set", async () => {
		const { env } = makeFakeEnv();
		env.APP_VERSION = " 1.4.0 ";

		expect((await getConfig(env)).version).toBe("1.4.0");
	});
});
