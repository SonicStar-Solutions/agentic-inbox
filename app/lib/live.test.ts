// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	backoffDelay,
	createScopeBuffer,
	domainKeysForScope,
	keysForScope,
	openMailboxEvents,
	parseChange,
	type ChangeScope,
	type MailboxEventHandlers,
} from "./live";

describe("live updates (#89)", () => {
	it("parses change notifications and ignores everything else", () => {
		expect(parseChange('{"type":"changed","scope":"emails"}')).toBe("emails");
		expect(parseChange('{"type":"changed","scope":"scheduled"}')).toBe("scheduled");
		expect(parseChange('{"type":"changed","scope":"weird"}')).toBe("all");
		expect(parseChange('{"type":"other"}')).toBeNull();
		expect(parseChange("pong")).toBeNull();
		expect(parseChange(42)).toBeNull();
	});
	it("maps a scope to the query keys to refetch", () => {
		expect(keysForScope("folders", "m")).toEqual([["folders", "m"], ["labels", "m"]]);
		expect(keysForScope("emails", "m")).toContainEqual(["emails", "m"]);
		expect(keysForScope("emails", "m")).toContainEqual(["folders", "m"]);
		expect(keysForScope("all", "m")).toContainEqual(["scheduled", "m"]);
	});
	it("backs off exponentially, capped, with jitter", () => {
		const mid = () => 0.5;
		expect(backoffDelay(0, mid)).toBe(1000);
		expect(backoffDelay(1, mid)).toBe(2000);
		expect(backoffDelay(3, mid)).toBe(8000);
		expect(backoffDelay(20, mid)).toBe(30_000);
		expect(backoffDelay(2, () => 0)).toBe(3000);
		expect(backoffDelay(2, () => 1)).toBe(5000);
	});
});

describe("domainKeysForScope", () => {
	const domain = "example.com";
	const emailKeys = [
		["domainEmails", domain],
		["domainFolders", domain],
		["domainSearch", domain],
	];

	it("maps emails and all to the domain email, folder and search keys", () => {
		expect(domainKeysForScope("emails", domain)).toEqual(emailKeys);
		expect(domainKeysForScope("all", domain)).toEqual(emailKeys);
	});

	it("maps folders to the domain folder key only", () => {
		expect(domainKeysForScope("folders", domain)).toEqual([["domainFolders", domain]]);
	});

	it("maps scheduled to no keys", () => {
		expect(domainKeysForScope("scheduled", domain)).toEqual([]);
	});
});

class FakeSocket {
	readyState = 0;
	sent: string[] = [];
	closed = false;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(readonly url: string) {}

	open() {
		this.readyState = 1;
		this.onopen?.();
	}

	message(data: unknown) {
		this.onmessage?.({ data });
	}

	fail() {
		this.onerror?.();
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.readyState = 3;
		this.onclose?.();
	}

	send(data: string) {
		this.sent.push(data);
	}
}

function mountSocket(mailboxId: string, handlers: Partial<MailboxEventHandlers> = {}) {
	const sockets: FakeSocket[] = [];
	const events: string[] = [];
	const stop = openMailboxEvents(
		mailboxId,
		{
			onOpen: () => events.push("open"),
			onScope: (scope) => events.push(`scope:${scope}`),
			...handlers,
		},
		{
			makeSocket: (url) => {
				const socket = new FakeSocket(url);
				sockets.push(socket);
				return socket as unknown as WebSocket;
			},
		},
	);
	return { sockets, events, stop };
}

describe("openMailboxEvents (#52)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal("window", { location: { protocol: "https:", host: "inbox.example.test" } });
		vi.spyOn(Math, "random").mockReturnValue(0.5);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("connects to the mailbox's event socket with an encoded id", () => {
		const { sockets } = mountSocket("support@example.com");
		expect(sockets).toHaveLength(1);
		expect(sockets[0].url).toBe("wss://inbox.example.test/api/v1/mailboxes/support%40example.com/events");
	});

	it("uses ws on an http page and encodes reserved characters", () => {
		vi.stubGlobal("window", { location: { protocol: "http:", host: "localhost:5173" } });
		const { sockets } = mountSocket("a b/c@example.com");
		expect(sockets[0].url).toBe("ws://localhost:5173/api/v1/mailboxes/a%20b%2Fc%40example.com/events");
	});

	it("pings every 45s while the socket is open", () => {
		const { sockets, events } = mountSocket("info@example.com");
		const ws = sockets[0];
		expect(events).toEqual([]);

		ws.open();
		expect(events).toEqual(["open"]);
		vi.advanceTimersByTime(44_999);
		expect(ws.sent).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(ws.sent).toEqual(["ping"]);
		vi.advanceTimersByTime(45_000);
		expect(ws.sent).toEqual(["ping", "ping"]);

		ws.close();
		vi.advanceTimersByTime(45_000);
		expect(ws.sent).toEqual(["ping", "ping"]);
	});

	it("passes parsed change scopes and ignores other messages", () => {
		const { sockets, events } = mountSocket("info@example.com");
		sockets[0].open();
		sockets[0].message('{"type":"changed","scope":"folders"}');
		sockets[0].message("pong");
		sockets[0].message('{"type":"changed","scope":"bogus"}');
		sockets[0].message('{"type":"other","scope":"emails"}');
		expect(events).toEqual(["open", "scope:folders", "scope:all"]);
	});

	it("reconnects with exponential backoff and resets after an open", () => {
		const { sockets, events } = mountSocket("info@example.com");
		sockets[0].open();
		sockets[0].close();

		expect(sockets).toHaveLength(1);
		vi.advanceTimersByTime(999);
		expect(sockets).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(sockets).toHaveLength(2);
		expect(sockets[1].url).toBe(sockets[0].url);

		// Closed without ever opening: the next wait doubles.
		sockets[1].close();
		vi.advanceTimersByTime(1999);
		expect(sockets).toHaveLength(2);
		vi.advanceTimersByTime(1);
		expect(sockets).toHaveLength(3);

		// A successful open resets the wait.
		sockets[2].open();
		sockets[2].close();
		vi.advanceTimersByTime(999);
		expect(sockets).toHaveLength(3);
		vi.advanceTimersByTime(1);
		expect(sockets).toHaveLength(4);
		expect(events).toEqual(["open", "open"]);
	});

	it("treats a socket error as a close and reconnects", () => {
		const { sockets } = mountSocket("info@example.com");
		sockets[0].fail();
		expect(sockets[0].closed).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(sockets).toHaveLength(2);
	});

	it("stop closes the socket and cancels keepalive and pending reconnects", () => {
		const { sockets, events, stop } = mountSocket("info@example.com");
		const ws = sockets[0];
		ws.open();
		vi.advanceTimersByTime(45_000);
		expect(ws.sent).toEqual(["ping"]);

		stop();
		expect(ws.closed).toBe(true);
		vi.advanceTimersByTime(120_000);
		expect(sockets).toHaveLength(1);
		expect(ws.sent).toEqual(["ping"]);
		expect(events).toEqual(["open"]);
	});

	it("stop cancels a reconnect that is already waiting", () => {
		const { sockets, stop } = mountSocket("info@example.com");
		sockets[0].close();
		stop();
		vi.advanceTimersByTime(120_000);
		expect(sockets).toHaveLength(1);
	});
});

describe("createScopeBuffer (#52)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("flushes a single scope once, 250ms after it arrives", () => {
		const flushes: ChangeScope[] = [];
		const buffer = createScopeBuffer((scope) => flushes.push(scope));
		buffer.add("emails");
		expect(flushes).toEqual([]);
		vi.advanceTimersByTime(249);
		expect(flushes).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(flushes).toEqual(["emails"]);
	});

	it("collapses several scopes in one window to all", () => {
		const flushes: ChangeScope[] = [];
		const buffer = createScopeBuffer((scope) => flushes.push(scope));
		buffer.add("emails");
		buffer.add("folders");
		buffer.add("emails");
		vi.advanceTimersByTime(250);
		expect(flushes).toEqual(["all"]);
	});

	it("does not restart the timer for later scopes and flushes a new burst separately", () => {
		const flushes: ChangeScope[] = [];
		const buffer = createScopeBuffer((scope) => flushes.push(scope));
		buffer.add("emails");
		vi.advanceTimersByTime(200);
		buffer.add("scheduled");
		vi.advanceTimersByTime(50);
		expect(flushes).toEqual(["all"]);
		buffer.add("folders");
		vi.advanceTimersByTime(250);
		expect(flushes).toEqual(["all", "folders"]);
	});

	it("stop cancels a pending flush and ignores later scopes", () => {
		const flushes: ChangeScope[] = [];
		const buffer = createScopeBuffer((scope) => flushes.push(scope));
		buffer.add("emails");
		buffer.stop();
		buffer.add("folders");
		vi.advanceTimersByTime(1000);
		expect(flushes).toEqual([]);
	});
});
