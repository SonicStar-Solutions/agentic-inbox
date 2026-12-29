// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useParams } from "react-router";
import { getFolderDisplayName } from "shared/folders";

/** Placeholder for the domain-wide list; Phase 4 replaces it with the merged list. */
export default function DomainEmailListRoute() {
	const { folder = "inbox" } = useParams<{ folder: string }>();

	return (
		<div className="flex h-full items-center justify-center p-8 text-center">
			<div>
				<h1 className="text-lg font-semibold text-kumo-default">
					{getFolderDisplayName(folder)}
				</h1>
				<p className="mt-1 text-sm text-kumo-subtle">
					The merged All inboxes list for this folder arrives in Phase 4.
				</p>
			</div>
		</div>
	);
}
