// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { toolUpdateDraft } from "./tools";

const body = "Hello Bob, this is a long enough draft body to pass the verifier length check.";

function setup(upsertResult: "created" | "updated" | null = "updated") {
	const stub = {
		getEmail: vi.fn(async () => ({
			id: "draft-1",
			folder_id: "draft",
			subject: "Old subject",
			recipient: "bob@example.net",
			body,
			in_reply_to: "orig-1",
			email_references: JSON.stringify(["orig-1"]),
			thread_id: "thread-1",
		})),
		upsertDraft: vi.fn(async (_email: any) => upsertResult),
		deleteEmail: vi.fn(),
		createEmail: vi.fn(),
	};
	const env: any = {
		MAILBOX: { idFromName: (name: string) => name, get: () => stub },
		AI: { run: vi.fn(async () => ({ response: body })) },
	};
	return { env, stub };
}

beforeEach(() => vi.restoreAllMocks());

describe("toolUpdateDraft", () => {
	it("updates the draft in place through upsertDraft, keeping its id and thread fields", async () => {
		const { env, stub } = setup();

		const result = await toolUpdateDraft(env, "alice@example.com", {
			draftId: "draft-1",
			subject: "New subject",
			to: "carol@example.net",
		});

		expect(result).toMatchObject({ status: "draft_updated", newDraftId: "draft-1", oldDraftId: "draft-1" });
		expect(stub.deleteEmail).not.toHaveBeenCalled();
		expect(stub.createEmail).not.toHaveBeenCalled();
		expect(stub.upsertDraft).toHaveBeenCalledTimes(1);
		expect(stub.upsertDraft.mock.calls[0][0]).toMatchObject({
			id: "draft-1",
			subject: "New subject",
			recipient: "carol@example.net",
			sender: "alice@example.com",
			in_reply_to: "orig-1",
			email_references: JSON.stringify(["orig-1"]),
			thread_id: "thread-1",
		});
	});

	it("returns an error and changes nothing when the id is not a draft", async () => {
		const { env, stub } = setup(null);

		const result = await toolUpdateDraft(env, "alice@example.com", { draftId: "draft-1", subject: "New" });

		expect(result).toEqual({ error: "That message is not a draft" });
		expect(stub.deleteEmail).not.toHaveBeenCalled();
		expect(stub.createEmail).not.toHaveBeenCalled();
	});
});
