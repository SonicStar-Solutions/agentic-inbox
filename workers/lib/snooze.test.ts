// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { resolveSnoozeFolder, SNOOZE_FOLDER, validateSnoozeUntil } from "./snooze";

const now = new Date("2026-12-28T10:00:00Z");

describe("validateSnoozeUntil", () => {
	it("accepts future times and normalises them to ISO", () => {
		expect(validateSnoozeUntil("2026-12-29T09:00:00Z", now)).toEqual({ ok: true, iso: "2026-12-29T09:00:00.000Z" });
	});

	it("rejects past, current and invalid times", () => {
		expect(validateSnoozeUntil("2026-12-28T09:59:59Z", now).ok).toBe(false);
		expect(validateSnoozeUntil("2026-12-28T10:00:00Z", now).ok).toBe(false);
		expect(validateSnoozeUntil("later", now).ok).toBe(false);
	});

	it("uses a hidden folder id that cannot collide with a user folder", () => {
		expect(SNOOZE_FOLDER).toBe("snoozed");
	});
});

describe("resolveSnoozeFolder", () => {
	const existing = (id: string) => id === "inbox" || id === "archive" || id === "projects";

	it("returns to the original folder when it still exists", () => {
		expect(resolveSnoozeFolder("archive", existing)).toBe("archive");
		expect(resolveSnoozeFolder("projects", existing)).toBe("projects");
	});

	it("falls back to Archive when the original folder was deleted, and Inbox when no folder was stored", () => {
		expect(resolveSnoozeFolder("deleted-folder", existing)).toBe("archive");
		expect(resolveSnoozeFolder(null, existing)).toBe("inbox");
		expect(resolveSnoozeFolder("", existing)).toBe("inbox");
	});

	it("never sends an email back to the hidden snooze folder", () => {
		expect(resolveSnoozeFolder(SNOOZE_FOLDER, () => true)).toBe("inbox");
	});
});
