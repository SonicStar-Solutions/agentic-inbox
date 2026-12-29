// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useSearchParams } from "react-router";

/** Placeholder for domain-wide search; Phase 6 replaces it with the merged search results. */
export default function DomainSearchRoute() {
	const [searchParams] = useSearchParams();
	const query = searchParams.get("q")?.trim() ?? "";

	return (
		<div className="flex h-full items-center justify-center p-8 text-center">
			<div>
				<h1 className="text-lg font-semibold text-kumo-default">
					{query ? `Search “${query}”` : "Search"}
				</h1>
				<p className="mt-1 text-sm text-kumo-subtle">
					Searching every mailbox on this domain arrives in Phase 6.
				</p>
			</div>
		</div>
	);
}
