// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { describe, expect, it } from "vitest";
import { app } from "./index";

describe("dev-only inbound seeding route", () => {
	it("is not registered in test runs (only the Vite dev server may expose it)", async () => {
		const res = await app.request("/api/v1/dev/inbound", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(res.status).toBe(404);
	});
});
