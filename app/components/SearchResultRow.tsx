// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Badge } from "@cloudflare/kumo";
import type { ReactNode } from "react";
import { highlightParts } from "~/lib/search-highlight";
import { formatListDate, getSnippetText } from "~/lib/utils";
import type { Email } from "~/types";

export interface SearchResultRowProps {
	email: Email;
	query: string;
	/** Row open in the reading pane. */
	isSelected: boolean;
	/** A pane is open beside the list, so rows use the tighter padding. */
	isPanelOpen: boolean;
	/** Local part of the owning mailbox; shown next to the folder badge in domain scope. */
	mailboxTag?: string;
	onClick: (email: Email) => void;
}

function highlightTerms(text: string, query: string): ReactNode {
	const parts = highlightParts(text, query);
	if (parts.length === 0) return text;
	if (parts.length === 1 && !parts[0].highlight) return text;
	let offset = 0;
	return parts.map((part) => {
		const key = offset;
		offset += part.text.length;
		return part.highlight ? (
			<mark key={key} className="bg-kumo-warning-muted text-kumo-default rounded-sm px-0.5">
				{part.text}
			</mark>
		) : (
			part.text
		);
	});
}

function folderDisplayName(name: string | null | undefined): string {
	if (!name) return "";
	const map: Record<string, string> = {
		inbox: "Inbox",
		sent: "Sent",
		draft: "Drafts",
		archive: "Archive",
		trash: "Trash",
	};
	return map[name.toLowerCase()] || name;
}

/**
 * One search result row, shared by mailbox search (page-based) and domain search
 * (cursor "Load more"). `mailboxTag` adds the owning mailbox's local part next to the
 * folder badge in domain scope.
 */
export default function SearchResultRow({
	email,
	query,
	isSelected,
	isPanelOpen,
	mailboxTag,
	onClick,
}: SearchResultRowProps) {
	const snippet = getSnippetText(email.snippet, 120);
	const folderName = (email as Email & { folder_name?: string }).folder_name;
	const open = () => onClick(email);
	return (
		<div
			role="button"
			tabIndex={0}
			onClick={open}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					open();
				}
			}}
			className={`group flex items-center gap-3 w-full text-left cursor-pointer transition-colors border-b border-kumo-line px-4 py-2.5 md:px-5 md:py-3 ${isPanelOpen ? "md:px-4 md:py-2.5" : ""} ${isSelected ? "bg-kumo-tint" : "hover:bg-kumo-tint"}`}
		>
			<div className="w-2.5 shrink-0 flex justify-center">
				{!email.read && <div className="h-2 w-2 rounded-full bg-kumo-brand" />}
			</div>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className={`truncate text-sm ${!email.read ? "font-semibold text-kumo-default" : "text-kumo-strong"}`}>
						{highlightTerms(email.sender.split("@")[0], query)}
					</span>
					{(email.thread_count ?? 1) > 1 && (
						<Badge variant="secondary">{email.thread_count} matches</Badge>
					)}
					{folderName && <Badge variant="outline">{folderDisplayName(folderName)}</Badge>}
					{mailboxTag && (
						<Badge variant="outline" className="shrink-0 text-xs">
							{mailboxTag}
						</Badge>
					)}
					<span className="text-sm text-kumo-subtle shrink-0 ml-auto">
						{formatListDate(email.date)}
					</span>
				</div>
				<div className={`truncate text-sm mt-0.5 ${!email.read ? "font-medium text-kumo-default" : "text-kumo-subtle"}`}>
					{highlightTerms(email.subject, query)}
				</div>
				{snippet && (
					<div className="truncate text-xs text-kumo-subtle mt-0.5">
						{highlightTerms(snippet, query)}
					</div>
				)}
			</div>
		</div>
	);
}
