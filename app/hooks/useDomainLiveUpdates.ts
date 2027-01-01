// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { createScopeBuffer, domainKeysForScope, keysForScope, openMailboxEvents } from "~/lib/live";

/** Most mailboxes a domain listens to live; the rest are covered by polling and manual refresh. */
export const LIVE_SOCKET_CAP = 8;

/**
 * Keep the open All inboxes view current (#52). Opens one event socket per mailbox on the domain,
 * capped at the first [LIVE_SOCKET_CAP] in list order, sharing one pending-scope buffer so a burst
 * across sockets becomes one refetch of the domain queries. Reconnects with backoff; first-page
 * polling and manual refresh stay as the fallback, including for mailboxes beyond the cap.
 */
export function useDomainLiveUpdates(domain: string | undefined, mailboxIds: string[]) {
	const queryClient = useQueryClient();
	// Key the effect on the addresses themselves: callers may pass a fresh array each render, and
	// an unchanged mailbox list must not tear down and reopen its sockets.
	const listenedKey = mailboxIds.slice(0, LIVE_SOCKET_CAP).join("\n");

	useEffect(() => {
		if (!domain || !listenedKey || typeof WebSocket === "undefined") return;

		const listened = listenedKey.split("\n");
		const buffer = createScopeBuffer((scope) => {
			for (const queryKey of domainKeysForScope(scope, domain)) {
				queryClient.invalidateQueries({ queryKey });
			}
			// The reading pane opened from All Inboxes fetches through the per-mailbox email and
			// thread caches, so refresh those for the listened mailboxes too.
			for (const mailboxId of listened) {
				for (const queryKey of keysForScope(scope, mailboxId)) {
					queryClient.invalidateQueries({ queryKey });
				}
			}
		});
		const stops = listened.map((mailboxId) =>
			openMailboxEvents(mailboxId, {
				// Anything that changed while disconnected: the full "emails" set, coalesced with
				// any notifications arriving in the same window.
				onOpen: () => buffer.add("emails"),
				onScope: (scope) => buffer.add(scope),
			}),
		);
		return () => {
			for (const stop of stops) stop();
			buffer.stop();
		};
	}, [domain, listenedKey, queryClient]);
}
