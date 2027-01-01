// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { create } from "zustand";
import type { Email } from "~/types";

export type ComposeMode = "new" | "reply" | "reply-all" | "forward";

export interface ComposeOptions {
	mode: ComposeMode;
	originalEmail?: Email | null;
	/** When editing a draft, this holds the draft email to pre-fill the composer */
	draftEmail?: Email | null;
	/** Owning mailbox of the compose; wins over the kept selection (undo/failed-send restore, draft edit) */
	mailboxId?: string;
}

interface UIState {
	// Side panel state
	selectedEmailId: string | null;
	/** Owning mailbox of the selected conversation (== its address) */
	selectedMailboxId: string | null;
	isComposing: boolean;
	_previousEmailId: string | null;
	_previousMailboxId: string | null;
	selectEmail: (id: string | null, mailboxId?: string) => void;
	startCompose: (options?: ComposeOptions) => void;
	closePanel: () => void;
	closeCompose: () => void;

	// Compose options
	composeOptions: ComposeOptions;

	// Mobile sidebar
	isSidebarOpen: boolean;
	openSidebar: () => void;
	closeSidebar: () => void;
	toggleSidebar: () => void;

	// Agent panel
	isAgentPanelOpen: boolean;
	toggleAgentPanel: () => void;

	// Agent as a full-screen sheet on small screens
	isAgentSheetOpen: boolean;
	toggleAgentSheet: () => void;

	// Keyboard shortcut help
	isShortcutsOpen: boolean;
	toggleShortcuts: () => void;
}

export const useUIStore = create<UIState>((set, get) => ({
	selectedEmailId: null,
	selectedMailboxId: null,
	isComposing: false,
	_previousEmailId: null,
	_previousMailboxId: null,
	composeOptions: { mode: "new", originalEmail: null },
	isSidebarOpen: false,
	isAgentPanelOpen: true,
	isShortcutsOpen: false,
	isAgentSheetOpen: false,

	selectEmail: (id, mailboxId) =>
		set({ selectedEmailId: id, selectedMailboxId: mailboxId ?? null, isComposing: false }),

	startCompose: (options) =>
		set((state) => {
			const mode = options?.mode || "new";
			const isReplyOrForward = mode === "reply" || mode === "reply-all" || mode === "forward";
			return {
				isComposing: true,
				// Snapshot the pair together so closeCompose can restore the selection with its mailbox
				_previousEmailId: state.selectedEmailId,
				_previousMailboxId: state.selectedMailboxId,
				// Keep the selection when replying/forwarding so the thread stays visible; an
				// explicit compose mailbox (undo/failed-send restore) wins over the kept one
				selectedEmailId: isReplyOrForward ? state.selectedEmailId : null,
				selectedMailboxId: options?.mailboxId ?? (isReplyOrForward ? state.selectedMailboxId : null),
				composeOptions: options || { mode: "new", originalEmail: null },
				isSidebarOpen: false,
			};
		}),

	closePanel: () => set({ selectedEmailId: null, selectedMailboxId: null, isComposing: false, _previousEmailId: null, _previousMailboxId: null, composeOptions: { mode: "new" as const, originalEmail: null } }),

	closeCompose: () =>
		set((state) => ({
			isComposing: false,
			selectedEmailId: state._previousEmailId,
			selectedMailboxId: state._previousMailboxId,
			_previousEmailId: null,
			_previousMailboxId: null,
			composeOptions: { mode: "new" as const, originalEmail: null },
		})),

	openSidebar: () => set({ isSidebarOpen: true }),
	closeSidebar: () => set({ isSidebarOpen: false }),
	toggleSidebar: () => set({ isSidebarOpen: !get().isSidebarOpen }),

	toggleAgentPanel: () => set({ isAgentPanelOpen: !get().isAgentPanelOpen }),

	toggleAgentSheet: () => set({ isAgentSheetOpen: !get().isAgentSheetOpen }),

	toggleShortcuts: () => set({ isShortcutsOpen: !get().isShortcutsOpen }),
}));
