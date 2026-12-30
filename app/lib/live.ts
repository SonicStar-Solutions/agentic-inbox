// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/** Live updates over a WebSocket (#89, #52): message parsing, reconnect timing and socket transport. */

export type ChangeScope = "emails" | "folders" | "scheduled" | "all";

/** How long change notifications are collected before refetching. */
export const LIVE_FLUSH_MS = 250;
/** How often an open socket pings to keep the connection alive. */
const KEEPALIVE_MS = 45_000;
/** WebSocket.OPEN without depending on the WebSocket global (tests inject their own socket). */
const SOCKET_OPEN = 1;

/** Parse a server message; null if it isn't a change notification. */
export function parseChange(data: unknown): ChangeScope | null {
	if (typeof data !== "string") return null;
	try {
		const msg = JSON.parse(data) as { type?: unknown; scope?: unknown };
		if (msg.type !== "changed") return null;
		return msg.scope === "emails" || msg.scope === "folders" || msg.scope === "scheduled" || msg.scope === "all" ? msg.scope : "all";
	} catch {
		return null;
	}
}

/** Query keys to refetch for a change (all keys are prefixes). */
export function keysForScope(scope: ChangeScope, mailboxId: string): (string | undefined)[][] {
	const emails = [["emails", mailboxId], ["folders", mailboxId], ["labels", mailboxId], ["search"]];
	switch (scope) {
		case "emails":
			return emails; // unread counts live with the folders
		case "folders":
			return [["folders", mailboxId], ["labels", mailboxId]];
		case "scheduled":
			return [["scheduled", mailboxId]];
		default:
			return [...emails, ["scheduled", mailboxId], ["contacts", mailboxId]];
	}
}

/** Query keys to refetch for a change inside a domain-scoped view (all keys are prefixes). */
export function domainKeysForScope(scope: ChangeScope, domain: string): string[][] {
	const key = domain.toLowerCase();
	const emails = [
		["domainEmails", key],
		["domainFolders", key],
		["domainSearch", key],
	];
	switch (scope) {
		case "emails":
			return emails; // domain search results and folder counts change with the list
		case "folders":
			return [["domainFolders", key]];
		case "scheduled":
			return []; // nothing scheduled is visible in domain scope
		default:
			return emails;
	}
}

/** Reconnect delay: exponential from 1s, capped at 30s, with jitter. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
	const base = Math.min(1000 * 2 ** Math.max(attempt, 0), 30_000);
	return Math.round(base * (0.75 + random() * 0.5));
}

/** Combine change scopes arriving in a burst into one refetch. */
export interface ScopeBuffer {
	add(scope: ChangeScope): void;
	stop(): void;
}

/**
 * Collect change scopes and pass them to [flush] once, [LIVE_FLUSH_MS] after the first arrives.
 * A single scope is passed through as-is; several collapse to "all". [stop] is final: it clears
 * the pending timer and ignores anything added afterwards.
 */
export function createScopeBuffer(flush: (scope: ChangeScope) => void): ScopeBuffer {
	const pending = new Set<ChangeScope>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;

	const run = () => {
		timer = undefined;
		const scopes = [...pending];
		pending.clear();
		if (scopes.length > 0) flush(scopes.length === 1 ? scopes[0] : "all");
	};

	return {
		add(scope) {
			if (stopped) return;
			pending.add(scope);
			timer ??= setTimeout(run, LIVE_FLUSH_MS);
		},
		stop() {
			stopped = true;
			clearTimeout(timer);
			timer = undefined;
			pending.clear();
		},
	};
}

export interface MailboxEventHandlers {
	/** Called on every (re)connect, so callers can catch up on what they missed. */
	onOpen: () => void;
	/** Called with each parsed change notification; other messages are ignored. */
	onScope: (scope: ChangeScope) => void;
}

export interface OpenMailboxEventsOptions {
	/** Socket factory; tests inject a fake. Defaults to the browser's WebSocket. */
	makeSocket?: (url: string) => WebSocket;
}

/**
 * Keep one mailbox's event socket open: connects, pings every 45s, parses change notifications and
 * reconnects with backoff until the returned [stop] is called. Reused by the per-mailbox and
 * domain-wide live-update hooks (#89, #52).
 */
export function openMailboxEvents(
	mailboxId: string,
	handlers: MailboxEventHandlers,
	opts: OpenMailboxEventsOptions = {},
): () => void {
	const makeSocket = opts.makeSocket ?? ((url: string) => new WebSocket(url));
	let socket: WebSocket | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let keepAlive: ReturnType<typeof setInterval> | undefined;
	let attempt = 0;
	let stopped = false;

	const connect = () => {
		if (stopped) return;
		const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
		const ws = makeSocket(`${proto}//${window.location.host}/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/events`);
		socket = ws;

		ws.onopen = () => {
			attempt = 0;
			keepAlive = setInterval(() => ws.readyState === SOCKET_OPEN && ws.send("ping"), KEEPALIVE_MS);
			handlers.onOpen();
		};
		ws.onmessage = (event) => {
			const scope = parseChange(event.data);
			if (!scope) return;
			handlers.onScope(scope);
		};
		ws.onclose = () => {
			clearInterval(keepAlive);
			if (stopped) return;
			timer = setTimeout(connect, backoffDelay(attempt++));
		};
		ws.onerror = () => ws.close();
	};

	connect();
	return () => {
		stopped = true;
		clearTimeout(timer);
		clearInterval(keepAlive);
		socket?.close();
	};
}
