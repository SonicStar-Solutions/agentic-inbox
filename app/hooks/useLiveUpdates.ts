// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { createScopeBuffer, keysForScope, openMailboxEvents } from "~/lib/live";

/**
 * Keep the open mailbox current without waiting for the polling interval (#89).
 * Connects to the mailbox's event socket; each change notification refetches the
 * affected queries. Reconnects with backoff, and the existing polling stays as the
 * fallback if the socket can't connect.
 */
export function useLiveUpdates(mailboxId: string | undefined) {
	const queryClient = useQueryClient();

	useEffect(() => {
		if (!mailboxId || typeof WebSocket === "undefined") return;

		// Several notifications in quick succession (a bulk action) become one refetch.
		const buffer = createScopeBuffer((scope) => {
			for (const queryKey of keysForScope(scope, mailboxId)) queryClient.invalidateQueries({ queryKey });
		});
		const stop = openMailboxEvents(mailboxId, {
			// Anything that happened while we were disconnected; folders, labels and stale search
			// caches catch up too.
			onOpen: () => buffer.add("emails"),
			onScope: (scope) => buffer.add(scope),
		});
		return () => {
			stop();
			buffer.stop();
		};
	}, [mailboxId, queryClient]);
}
