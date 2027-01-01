// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { beforeEach, describe, expect, it } from "vitest";
import type { Email } from "~/types";
import { useUIStore } from "./useUIStore";

const initialState = useUIStore.getInitialState();

const draft: Email = {
	id: "d1",
	sender: "alice@example.com",
	recipient: "bob@example.com",
	subject: "Draft",
	date: "2026-01-01T00:00:00.000Z",
	read: true,
	starred: false,
};

function store() {
	return useUIStore.getState();
}

beforeEach(() => {
	useUIStore.setState(initialState, true);
});

describe("useUIStore selection + compose snapshots (Phase 2)", () => {
	describe("selectEmail", () => {
		it("records the email together with its owning mailbox", () => {
			store().selectEmail("e1", "alice@example.com");
			expect(store()).toMatchObject({
				selectedEmailId: "e1",
				selectedMailboxId: "alice@example.com",
				isComposing: false,
			});
		});

		it("clears selectedMailboxId when no mailbox is given", () => {
			store().selectEmail("e1", "alice@example.com");
			store().selectEmail("e2");
			expect(store()).toMatchObject({ selectedEmailId: "e2", selectedMailboxId: null });
		});

		it("clears both fields for a null id", () => {
			store().selectEmail("e1", "alice@example.com");
			store().selectEmail(null);
			expect(store()).toMatchObject({ selectedEmailId: null, selectedMailboxId: null });
		});

		it("still closes an open compose", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "reply" });
			store().selectEmail("e2", "bob@example.com");
			expect(store()).toMatchObject({
				isComposing: false,
				selectedEmailId: "e2",
				selectedMailboxId: "bob@example.com",
			});
		});
	});

	describe("startCompose", () => {
		for (const mode of ["reply", "reply-all", "forward"] as const) {
			it(`${mode} keeps the selected email and its mailbox`, () => {
				store().selectEmail("e1", "alice@example.com");
				store().startCompose({ mode });
				expect(store()).toMatchObject({
					isComposing: true,
					selectedEmailId: "e1",
					selectedMailboxId: "alice@example.com",
				});
			});
		}

		it("new clears the selection pair and snapshots it", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "new" });
			expect(store()).toMatchObject({
				isComposing: true,
				selectedEmailId: null,
				selectedMailboxId: null,
				_previousEmailId: "e1",
				_previousMailboxId: "alice@example.com",
			});
		});

		it("with no options behaves like a new compose", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose();
			expect(store()).toMatchObject({
				isComposing: true,
				selectedEmailId: null,
				selectedMailboxId: null,
				_previousEmailId: "e1",
				_previousMailboxId: "alice@example.com",
				composeOptions: { mode: "new", originalEmail: null },
			});
		});

		it("an explicit mailboxId wins over the kept selection in reply mode", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "reply", mailboxId: "bob@example.com" });
			expect(store()).toMatchObject({
				selectedEmailId: "e1",
				selectedMailboxId: "bob@example.com",
			});
		});

		it("an explicit mailboxId sets the mailbox for a draft edit (new mode)", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "new", mailboxId: "bob@example.com", draftEmail: draft });
			expect(store()).toMatchObject({
				selectedEmailId: null,
				selectedMailboxId: "bob@example.com",
				_previousEmailId: "e1",
				_previousMailboxId: "alice@example.com",
			});
		});

		it("reopens a reply with its mailbox after closePanel (undo / failed send)", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "reply" });
			// handleSend closes the panel before the send settles
			store().closePanel();
			expect(store()).toMatchObject({
				selectedEmailId: null,
				selectedMailboxId: null,
				_previousEmailId: null,
				_previousMailboxId: null,
			});
			// restore() reopens the composer carrying the mailbox explicitly
			store().startCompose({ mode: "reply", mailboxId: "alice@example.com", draftEmail: draft });
			expect(store()).toMatchObject({
				isComposing: true,
				selectedEmailId: null,
				selectedMailboxId: "alice@example.com",
				composeOptions: { mode: "reply", mailboxId: "alice@example.com" },
			});
		});
	});

	describe("closeCompose", () => {
		it("restores the selected email together with its mailbox after cancelling a reply", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "reply" });
			store().closeCompose();
			expect(store()).toMatchObject({
				isComposing: false,
				selectedEmailId: "e1",
				selectedMailboxId: "alice@example.com",
				_previousEmailId: null,
				_previousMailboxId: null,
			});
		});

		it("restores the pair snapshotted by a new compose", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "new" });
			store().closeCompose();
			expect(store()).toMatchObject({
				isComposing: false,
				selectedEmailId: "e1",
				selectedMailboxId: "alice@example.com",
			});
		});

		it("clears both when nothing was selected before composing", () => {
			store().startCompose({ mode: "new" });
			store().closeCompose();
			expect(store()).toMatchObject({
				isComposing: false,
				selectedEmailId: null,
				selectedMailboxId: null,
				_previousEmailId: null,
				_previousMailboxId: null,
			});
		});
	});

	describe("closePanel", () => {
		it("clears the selection, mailbox and both snapshots", () => {
			store().selectEmail("e1", "alice@example.com");
			store().startCompose({ mode: "reply" });
			store().closePanel();
			expect(store()).toMatchObject({
				selectedEmailId: null,
				selectedMailboxId: null,
				isComposing: false,
				_previousEmailId: null,
				_previousMailboxId: null,
				composeOptions: { mode: "new", originalEmail: null },
			});
		});
	});
});
