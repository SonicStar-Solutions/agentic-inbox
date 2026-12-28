// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/** Snooze folder id (hidden system folder) and validation helpers. */
export const SNOOZE_FOLDER = "snoozed";

export interface SnoozeSummary {
	email_id: string;
	thread_id: string | null;
	subject: string | null;
	sender: string | null;
	snooze_until: string;
}

/** Returns the normalised ISO time, or an error message. */
export function validateSnoozeUntil(until: string, now: Date = new Date()): { ok: true; iso: string } | { ok: false; error: string } {
	const t = new Date(until).getTime();
	if (Number.isNaN(t)) return { ok: false, error: "until is not a valid date" };
	if (t <= now.getTime()) return { ok: false, error: "until must be in the future" };
	return { ok: true, iso: new Date(t).toISOString() };
}
