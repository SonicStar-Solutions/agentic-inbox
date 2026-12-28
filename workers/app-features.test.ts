// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { registerAgentRoutes, registerMcpRoutes } from "./lib/feature-routes";
import { fakeExecutionCtx, makeFakeEnv } from "./test-utils";

function mcpApp(fetchMcp: any) {
	const app = new Hono<{ Bindings: any }>();
	registerMcpRoutes(app as any, fetchMcp);
	return app;
}

function agentsApp(routeAgent: any) {
	const app = new Hono<{ Bindings: any }>();
	registerAgentRoutes(app as any, routeAgent);
	return app;
}

describe("feature-gated routes", () => {
	it("returns 404 for /mcp and /mcp/* when ENABLE_MCP is false", async () => {
		const { env } = makeFakeEnv();
		env.ENABLE_MCP = "false";
		const fetchMcp = vi.fn();
		const app = mcpApp(fetchMcp);

		for (const path of ["/mcp", "/mcp/messages"]) {
			const res = await app.request(path, {}, env, fakeExecutionCtx().ctx);
			expect(res.status).toBe(404);
		}
		expect(fetchMcp).not.toHaveBeenCalled();
	});

	it("returns 404 for /mcp when the EMAIL_MCP binding is missing", async () => {
		const { env } = makeFakeEnv();
		env.EMAIL_MCP = undefined;
		const app = mcpApp(vi.fn());

		const res = await app.request("/mcp", {}, env, fakeExecutionCtx().ctx);
		expect(res.status).toBe(404);
	});

	it("forwards enabled /mcp requests to the MCP handler", async () => {
		const { env } = makeFakeEnv();
		const fetchMcp = vi.fn(async () => new Response("mcp-ok", { status: 200 }));
		const app = mcpApp(fetchMcp);

		const res = await app.request("/mcp/messages", {}, env, fakeExecutionCtx().ctx);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("mcp-ok");
		expect(fetchMcp).toHaveBeenCalledTimes(1);
	});

	it("returns 404 for /agents/* when ENABLE_AI_AGENT is false", async () => {
		const { env } = makeFakeEnv();
		env.ENABLE_AI_AGENT = "false";
		const routeAgent = vi.fn();
		const app = agentsApp(routeAgent);

		const res = await app.request("/agents/email-agent/alice@example.com", {}, env, fakeExecutionCtx().ctx);
		expect(res.status).toBe(404);
		expect(routeAgent).not.toHaveBeenCalled();
	});

	it("still routes /agents/* when the agent is enabled", async () => {
		const { env } = makeFakeEnv();
		const routeAgent = vi.fn(async () => null);
		const app = agentsApp(routeAgent);

		const res = await app.request("/agents/email-agent/alice@example.com", {}, env, fakeExecutionCtx().ctx);
		expect(res.status).toBe(404);
		expect(await res.text()).toBe("Agent not found");
		expect(routeAgent).toHaveBeenCalledTimes(1);
	});

	it("returns the agent router response when it handles the request", async () => {
		const { env } = makeFakeEnv();
		const routeAgent = vi.fn(async () => new Response("agent-response", { status: 200 }));
		const app = agentsApp(routeAgent);

		const res = await app.request("/agents/email-agent/alice@example.com", {}, env, fakeExecutionCtx().ctx);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("agent-response");
	});
});
