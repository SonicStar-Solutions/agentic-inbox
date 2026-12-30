// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useEffect } from "react";
import { useNavigate, useParams } from "react-router";
import { useUIStore } from "~/hooks/useUIStore";
import { ChordTracker, GO_TO_CHORDS, goToPath, shouldHandleKey } from "~/lib/shortcuts";
import { useHasDomainMailboxes } from "~/queries/mailboxes";

/** Shortcuts that work anywhere in a mailbox or All inboxes: compose, search, help, close, go-to (#89). */
export function useGlobalShortcuts() {
	const { mailboxId, domain } = useParams<{ mailboxId: string; domain: string }>();
	const canCompose = useHasDomainMailboxes(domain);
	const navigate = useNavigate();
	const startCompose = useUIStore((s) => s.startCompose);
	const closePanel = useUIStore((s) => s.closePanel);
	const toggleShortcuts = useUIStore((s) => s.toggleShortcuts);

	useEffect(() => {
		const chords = new ChordTracker();
		const onKey = (e: KeyboardEvent) => {
			if (!shouldHandleKey(e)) return;

			const chord = chords.feed(e.key, Date.now());
			if (chord) {
				const dest = GO_TO_CHORDS[chord];
				const path = dest ? goToPath(dest, { mailboxId, domain }) : null;
				if (path) {
					e.preventDefault();
					navigate(path);
				}
				return;
			}
			if (chords.pending) return; // waiting for the second key of "g _"

			switch (e.key) {
				case "c":
					// Domain scope: disabled when the domain has no mailboxes to send from.
					if (!canCompose) break;
					e.preventDefault();
					startCompose();
					break;
				case "/": {
					const search = document.querySelector<HTMLInputElement>('input[aria-label="Search emails"]');
					if (search) {
						e.preventDefault();
						search.focus();
						search.select();
					}
					break;
				}
				case "?":
					e.preventDefault();
					toggleShortcuts();
					break;
				case "Escape": {
					const { selectedEmailId, isComposing } = useUIStore.getState();
					if (selectedEmailId && !isComposing) closePanel();
					break;
				}
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [mailboxId, domain, navigate, startCompose, closePanel, toggleShortcuts, canCompose]);
}
