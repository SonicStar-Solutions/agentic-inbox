// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useIsFetching, useIsMutating } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { Outlet, useParams } from "react-router";
import AirmailBand from "~/components/airmail/AirmailBand";
import DomainSidebar from "~/components/DomainSidebar";
import Header from "~/components/Header";
import ShortcutsDialog from "~/components/ShortcutsDialog";
import UndoSendBar from "~/components/UndoSendBar";
import { useDomainLiveUpdates } from "~/hooks/useDomainLiveUpdates";
import { useGlobalShortcuts } from "~/hooks/useGlobalShortcuts";
import { useUIStore } from "~/hooks/useUIStore";
import { mailboxesInDomain } from "~/lib/mailbox-groups";
import { useDomainFolders } from "~/queries/domainInbox";
import { useMailboxes } from "~/queries/mailboxes";

export default function DomainRoute() {
	const { domain } = useParams<{ domain: string }>();
	// Prefetch the domain's folder counts for the sidebar and the mailbox list (labels on rows,
	// live updates, compose picker in Phase 8).
	useDomainFolders(domain);
	const { data: mailboxes = [] } = useMailboxes();
	const mailboxIds = useMemo(
		() => mailboxesInDomain(mailboxes, domain ?? "").map((m) => m.id),
		[mailboxes, domain],
	);
	useDomainLiveUpdates(domain, mailboxIds);
	const prevDomainRef = useRef<string | undefined>(undefined);
	const { isSidebarOpen, closeSidebar, closePanel } = useUIStore();

	useGlobalShortcuts({ canCompose: mailboxIds.length > 0 });

	const isBusy = useIsFetching() + useIsMutating() > 0;

	useEffect(() => {
		if (
			prevDomainRef.current &&
			domain &&
			prevDomainRef.current !== domain
		) {
			closePanel();
			closeSidebar();
		}

		prevDomainRef.current = domain;
	}, [domain, closePanel, closeSidebar]);

	return (
		<div className="flex h-screen overflow-hidden">
			{/* Mobile sidebar overlay backdrop */}
			{isSidebarOpen && (
				<div
					className="fixed inset-0 z-30 bg-black/30 md:hidden"
					onClick={closeSidebar}
					onKeyDown={(e) => e.key === "Escape" && closeSidebar()}
					role="button"
					tabIndex={-1}
					aria-label="Close sidebar"
				/>
			)}

			{/* Sidebar: hidden on mobile by default, shown as overlay when open */}
			<div
				className={`fixed inset-y-0 left-0 z-40 w-64 transform transition-transform duration-200 ease-in-out md:relative md:translate-x-0 md:z-0 ${
					isSidebarOpen ? "translate-x-0" : "-translate-x-full"
				}`}
			>
				{domain && <DomainSidebar domain={domain} />}
			</div>

			{/* Main content */}
			<div className="flex-1 flex flex-col min-w-0 bg-kumo-base">
				<Header />
				{/* The band is the app's progress line: it slides while anything is in flight. Always shown in scope. */}
				<AirmailBand active={isBusy} />
				<main className="flex-1 overflow-hidden">
					<Outlet />
				</main>
			</div>

			{/* No agent panel or agent sheet in All inboxes (v1 limit, same as mobile). */}
			<UndoSendBar />
			<ShortcutsDialog />
		</div>
	);
}
