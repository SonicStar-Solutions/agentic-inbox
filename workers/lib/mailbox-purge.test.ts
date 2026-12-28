// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it, vi } from "vitest";
import { collectMailboxPurgeTargets, purgeMailbox } from "./mailbox-purge";

const attachmentRows = [{ email_id: "e1", id: "a1", filename: "a.pdf" }];
const scheduledRows = [
	{
		payload: JSON.stringify({
			attachments: [
				{ key: "attachments/scheduled/s1/x/report.pdf", filename: "report.pdf", type: "application/pdf", disposition: "attachment" },
			],
		}),
	},
	{ payload: "{not json" },
];

function fakeSql() {
	return {
		exec: (query: string) => {
			if (/FROM attachments/i.test(query)) return attachmentRows;
			if (/FROM scheduled_emails/i.test(query)) return scheduledRows;
			return [];
		},
	};
}

describe("mailbox purge", () => {
	it("collects normal and scheduled attachment keys together", () => {
		expect(collectMailboxPurgeTargets(fakeSql())).toEqual({
			attachments: attachmentRows,
			scheduledAttachmentKeys: ["attachments/scheduled/s1/x/report.pdf"],
			r2Keys: ["attachments/e1/a1/a.pdf", "attachments/scheduled/s1/x/report.pdf"],
		});
	});

	it("deletes R2 blobs before wiping DO storage, and stays retryable when R2 deletion fails", async () => {
		const deletedBatches: string[][] = [];
		let failNext = true;
		const bucket = {
			delete: async (keys: string | string[]) => {
				if (failNext) throw new Error("R2 unavailable");
				deletedBatches.push([keys].flat());
			},
		} as any;
		const deleteAll = vi.fn(async () => {});
		const reset = vi.fn();
		const deps = { sql: fakeSql(), bucket, deleteAll, reset };

		await expect(purgeMailbox(deps)).rejects.toThrow("R2 unavailable");
		expect(deleteAll).not.toHaveBeenCalled();
		expect(reset).not.toHaveBeenCalled();

		failNext = false;
		const result = await purgeMailbox(deps);
		expect(deletedBatches).toEqual([["attachments/e1/a1/a.pdf", "attachments/scheduled/s1/x/report.pdf"]]);
		expect(deleteAll).toHaveBeenCalledTimes(1);
		expect(reset).toHaveBeenCalledTimes(1);
		expect(result.scheduledAttachmentKeys).toEqual(["attachments/scheduled/s1/x/report.pdf"]);
	});
});
