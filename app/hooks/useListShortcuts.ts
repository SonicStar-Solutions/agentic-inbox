// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useEffect, useRef } from "react";
import { moveSelection, shouldHandleKey } from "~/lib/shortcuts";

export interface ListShortcutsOptions<T> {
	/** Rows currently loaded, in display order. */
	items: T[];
	/** Stable identity of a row within the list (email id, or owning mailbox + id). */
	keyOf: (item: T) => string;
	/** Identity of the open conversation, or null. */
	currentKey: string | null;
	/** Ticked rows; shortcuts act on these when present, else on the open row. */
	selected: T[];
	isComposing: boolean;
	/** False in folders where archiving makes no sense. */
	canArchive: boolean;
	/** Row identity used as the row's `data-email-id`, for scroll-into-view. */
	rowElementId: (item: T) => string;
	onOpen: (item: T) => void;
	onToggleSelected: (item: T) => void;
	onArchive: (items: T[]) => void;
	onDelete: (items: T[]) => void;
	onStar: (item: T) => void;
	onMarkUnread: (item: T) => void;
}

/**
 * List shortcuts (#89): j/k move through conversations, x selects, e archives, # deletes,
 * s stars, u marks unread. Shared by the mailbox list and the merged All inboxes list;
 * callers supply the row identity (so domain rows key by mailbox + id) and the actions.
 */
export function useListShortcuts<T>(options: ListShortcutsOptions<T>) {
	// Latest options for the keydown listener; the listener is attached once on mount, not
	// torn down and re-attached on every render of the list. Updated after commit (not during
	// render) so an interrupted transition render cannot leave uncommitted options in the ref.
	const latest = useRef(options);
	useEffect(() => {
		latest.current = options;
	});

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const {
				items,
				keyOf,
				currentKey,
				selected,
				isComposing,
				canArchive,
				rowElementId,
				onOpen,
				onToggleSelected,
				onArchive,
				onDelete,
				onStar,
				onMarkUnread,
			} = latest.current;
			if (!shouldHandleKey(e) || isComposing) return;
			const current = currentKey ? items.find((item) => keyOf(item) === currentKey) ?? null : null;
			const target = (): T[] => (selected.length > 0 ? selected : current ? [current] : []);

			switch (e.key) {
				case "j":
				case "k": {
					const next = moveSelection(items.map(keyOf), current ? keyOf(current) : null, e.key === "j" ? 1 : -1);
					const row = next ? items.find((item) => keyOf(item) === next) : undefined;
					if (row) {
						e.preventDefault();
						onOpen(row);
						const rowKeyToFind = rowElementId(row);
						const rowElement = Array.from(document.querySelectorAll("[data-email-id]")).find(
							(el) => el.getAttribute("data-email-id") === rowKeyToFind,
						);
						rowElement?.scrollIntoView({ block: "nearest" });
					}
					break;
				}
				case "x":
					if (current) {
						e.preventDefault();
						onToggleSelected(current);
					}
					break;
				case "e":
					if (canArchive && target().length > 0) {
						e.preventDefault();
						onArchive(target());
					}
					break;
				case "#":
					if (target().length > 0) {
						e.preventDefault();
						onDelete(target());
					}
					break;
				case "s":
					if (current) {
						e.preventDefault();
						onStar(current);
					}
					break;
				case "u":
					if (current) {
						e.preventDefault();
						onMarkUnread(current);
					}
					break;
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, []);
}
