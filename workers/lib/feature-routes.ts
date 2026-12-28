// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import type { Context, Hono } from "hono";
import type { Env } from "../types";
import { isAgentEnabled, isMcpEnabled } from "./features";

type App = Hono<{ Bindings: Env }>;
type AppContext = Context<{ Bindings: Env }>;

export type McpFetch = (req: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>;
export type AgentRouter = (req: Request, env: Env) => Promise<Response | null | undefined>;

/** /mcp and /mcp/*, returning 404 when the deployment disables MCP. */
export function registerMcpRoutes(app: App, fetchMcp: McpFetch): void {
	const handle = (c: AppContext) => {
		if (!isMcpEnabled(c.env)) return c.text("Not found", 404);
		return fetchMcp(c.req.raw, c.env, c.executionCtx as ExecutionContext);
	};
	app.all("/mcp", handle);
	app.all("/mcp/*", handle);
}

/** /agents/*, returning 404 when the deployment disables the AI agent. */
export function registerAgentRoutes(app: App, routeAgent: AgentRouter): void {
	app.all("/agents/*", async (c) => {
		if (!isAgentEnabled(c.env)) return c.text("Not found", 404);
		const response = await routeAgent(c.req.raw, c.env);
		if (response) return response;
		return c.text("Agent not found", 404);
	});
}
