// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { MODEL_DEFAULTS } from "../lib/models";
import { fakeExecutionCtx, jsonPost, makeFakeEnv } from "../test-utils";

const PATH = "/api/v1/mailboxes/alice@example.com/ai/compose-rewrite";

function fakeAi(impl: () => unknown = () => ({ response: "Polished draft." })) {
	const run = vi.fn(async (_model: string, _input: any) => impl());
	return { run };
}

function post(env: any, body: unknown) {
	return app.request(PATH, jsonPost(body), env, fakeExecutionCtx().ctx);
}

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("POST /ai/compose-rewrite", () => {
	it("rewrites the text and returns { rewritten }", async () => {
		const { env } = makeFakeEnv();
		const ai = fakeAi(() => ({ response: "  Please find the invoice attached.  " }));
		env.AI = ai;

		const res = await post(env, { text: "pls find invoice attached", tone: "formal" });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ rewritten: "Please find the invoice attached." });
		expect(ai.run).toHaveBeenCalledTimes(1);
		expect(ai.run.mock.calls[0][0]).toBe(MODEL_DEFAULTS.composeRewrite);
		expect(ai.run.mock.calls[0][1].messages[0].content).toContain("formal");
	});

	it("defaults the tone to fix", async () => {
		const { env } = makeFakeEnv();
		const ai = fakeAi();
		env.AI = ai;

		const res = await post(env, { text: "helo wrld" });

		expect(res.status).toBe(200);
		expect(ai.run.mock.calls[0][1].messages[0].content).toContain("grammar");
	});

	it("honours the AI_MODEL_COMPOSE_REWRITE override", async () => {
		const { env } = makeFakeEnv();
		const ai = fakeAi();
		env.AI = ai;
		env.AI_MODEL_COMPOSE_REWRITE = "@cf/example/rewriter";

		await post(env, { text: "hello" });

		expect(ai.run.mock.calls[0][0]).toBe("@cf/example/rewriter");
	});

	it("rejects invalid bodies with 400 and does not call the model", async () => {
		const { env } = makeFakeEnv();
		const ai = fakeAi();
		env.AI = ai;

		for (const body of [{}, { text: "" }, { text: "   " }, { text: "hi", tone: "angry" }, { text: 42 }]) {
			const res = await post(env, body);
			expect(res.status).toBe(400);
		}
		const malformed = await app.request(PATH, jsonPost("{not json"), env, fakeExecutionCtx().ctx);
		expect(malformed.status).toBe(400);
		expect(ai.run).not.toHaveBeenCalled();
	});

	it("returns 404 without calling the model when ENABLE_AI_AGENT disables AI", async () => {
		const { env } = makeFakeEnv();
		const ai = fakeAi();
		env.AI = ai;
		env.ENABLE_AI_AGENT = "false";

		const res = await post(env, { text: "hello" });

		expect(res.status).toBe(404);
		expect(ai.run).not.toHaveBeenCalled();
	});

	it("returns 404 without calling the model when the AI binding is missing", async () => {
		const { env } = makeFakeEnv();
		env.AI = undefined;

		const res = await post(env, { text: "hello" });

		expect(res.status).toBe(404);
	});

	it("returns 502 when the model throws or returns nothing usable", async () => {
		const { env } = makeFakeEnv();
		env.AI = fakeAi(() => {
			throw new Error("model down");
		});
		expect((await post(env, { text: "hello" })).status).toBe(502);

		env.AI = fakeAi(() => ({ response: "  " }));
		expect((await post(env, { text: "hello" })).status).toBe(502);
	});
});
