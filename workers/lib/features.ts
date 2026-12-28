// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import type { AppFeatures } from "../../shared/features";

/**
 * Deployment feature flags. Both are on unless explicitly disabled, and a
 * missing binding always reports the feature as off.
 */
export interface FeatureEnv {
	ENABLE_AI_AGENT?: string | boolean;
	ENABLE_MCP?: string | boolean;
	APP_VERSION?: string;
	AI?: unknown;
	EMAIL_AGENT?: unknown;
	EMAIL_MCP?: unknown;
}

/** True only for an explicit off value: false, "false" or "0". */
function flagDisabled(value: string | boolean | undefined): boolean {
	if (value === false) return true;
	return typeof value === "string" && ["false", "0"].includes(value.trim().toLowerCase());
}

/** AI agent and auto-draft. Needs the AI and EMAIL_AGENT bindings as well as the flag. */
export function isAgentEnabled(env: FeatureEnv): boolean {
	if (flagDisabled(env.ENABLE_AI_AGENT)) return false;
	return Boolean(env.AI && env.EMAIL_AGENT);
}

/** MCP server at /mcp. Needs the EMAIL_MCP binding as well as the flag. */
export function isMcpEnabled(env: FeatureEnv): boolean {
	if (flagDisabled(env.ENABLE_MCP)) return false;
	return Boolean(env.EMAIL_MCP);
}

export function getAppFeatures(env: FeatureEnv): AppFeatures {
	return { aiAgent: isAgentEnabled(env), mcp: isMcpEnabled(env) };
}

/** Version reported by GET /api/v1/config. Never empty. */
export function getAppVersion(env: Pick<FeatureEnv, "APP_VERSION">): string {
	const raw = typeof env.APP_VERSION === "string" ? env.APP_VERSION.trim() : "";
	return raw || "0.0.0-dev";
}
