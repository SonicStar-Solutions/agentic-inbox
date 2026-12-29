// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { TrayIcon } from "@phosphor-icons/react";
import { Link as RouterLink } from "react-router";
import { inboxUnread } from "~/lib/mailbox-groups";
import { useDomainFolders } from "~/queries/domainInbox";

interface AllInboxesRowProps {
	domain: string;
	mailboxCount: number;
}

/**
 * Entry to a domain's merged "All inboxes" view, at the top of its mailbox group on the picker.
 * The unread count is the domain's Inbox unread (same 99+ cap as the sidebar counts).
 */
export default function AllInboxesRow({ domain, mailboxCount }: AllInboxesRowProps) {
	const { data: folders = [] } = useDomainFolders(domain);
	const unread = inboxUnread(folders);

	return (
		<RouterLink
			to={`/domain/${domain}`}
			className="group relative flex items-center gap-4 px-4 py-3 text-kumo-default no-underline transition-colors after:absolute after:bottom-0 after:left-[72px] after:right-0 after:h-px after:bg-kumo-line hover:bg-kumo-tint"
		>
			<span
				aria-hidden="true"
				className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-airmail-secondary-container text-airmail-on-secondary-container"
			>
				<TrayIcon size={20} weight="regular" />
			</span>
			<div className="min-w-0 flex-1">
				{/* Static labels: let them wrap on very narrow screens rather than truncate. */}
				<div className="text-base font-semibold leading-6">All inboxes</div>
				<div className="text-xs text-kumo-subtle">
					{mailboxCount} mailboxes
				</div>
			</div>
			{unread > 0 && (
				<span className="shrink-0 text-xs font-normal text-kumo-subtle">
					{unread > 99 ? "99+" : unread}
					<span className="sr-only"> unread</span>
				</span>
			)}
		</RouterLink>
	);
}
