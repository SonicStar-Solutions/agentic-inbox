// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import type { Email } from "~/types";

/** A row that belongs to a mailbox: ids are only unique within one mailbox Durable Object. */
export type RowIdentity = Pick<Email, "id" | "mailboxId">;

/**
 * Composite key for a row: mailboxes are separate Durable Objects, so an id is only
 * unique within its owning mailbox. Used for bulk selection, open-row identity,
 * React keys and deduping merged domain pages.
 */
export function rowKey(email: RowIdentity): string {
	return `${email.mailboxId ?? ""}\0${email.id}`;
}

/**
 * Whether a row is the one open in the reading pane. Matches by id and, when the
 * selection carries a mailbox, by that mailbox as well (composite identity). A
 * selection with no mailbox still matches by id alone, so rows with an absent
 * mailboxId keep the pane open and bulk move/delete can still close it.
 */
export function isRowSelected(
	email: RowIdentity,
	selectedEmailId: string | null | undefined,
	selectedMailboxId: string | null | undefined,
): boolean {
	if (!selectedEmailId || email.id !== selectedEmailId) return false;
	if (!selectedMailboxId) return true;
	return email.mailboxId === selectedMailboxId;
}

/**
 * Flatten rows (typically `pages.flatMap((page) => page.emails)`) and drop any later
 * row whose composite key was already emitted, preserving order.
 *
 * Keyset cursors never duplicate rows over a stable result set, but TanStack refetches
 * every loaded infinite-query page with its old cursor: if the result set shifts while
 * two or more pages are loaded, a boundary row can appear on two pages. Rendering
 * through this helper keeps the list free of duplicate rows and React keys.
 */
export function dedupeRows<T extends RowIdentity>(rows: readonly T[]): T[] {
	const seen = new Set<string>();
	const unique: T[] = [];
	for (const row of rows) {
		const key = rowKey(row);
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(row);
	}
	return unique;
}
