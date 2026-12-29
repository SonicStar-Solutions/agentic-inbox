#!/usr/bin/env node
// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

// Seed local development mailboxes with generated RFC 822 messages for the All Inboxes
// verification checklist. Local dev has no inbound mail path, so this posts each message
// to the dev-only `POST /api/v1/dev/inbound` route, which calls receiveEmail.
//
// Usage:
//   node scripts/seed-dev-mail.mjs --domain example.com [--count 36] [--base-url http://localhost:5173]
//   node scripts/seed-dev-mail.mjs --domain example.com --mailboxes alice@example.com,bob@example.com
//   node scripts/seed-dev-mail.mjs --help

const SEED_PREFIX = "[seed]";
const PNG_1X1_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const SENDERS = [
	"Maya Chen <maya.chen@example.net>",
	"Acme Billing <billing@acme.test>",
	"Priya Nair <priya.nair@example.org>",
	"Jordan Blake <jordan.blake@example.net>",
	"Northwind Updates <updates@northwind.test>",
	"Sam Rivera <sam.rivera@example.org>",
];

const SUBJECTS = [
	"Quarterly launch notes",
	"Invoice ready for review",
	"Weekend hiking plan",
	"Design review follow-up",
	"Server maintenance window",
	"New release notes",
	"Lunch next week?",
	"Contract redlines attached",
];

function usage() {
	console.log(`Seed local dev mail for the All Inboxes checklist.

Options:
  --base-url <url>     Dev server URL (default: $BASE_URL or http://localhost:5173)
  --domain <domain>    Domain whose mailboxes to seed (default: the only domain present)
  --mailboxes <a,b>    Comma-separated mailbox addresses to seed (default: every mailbox on the domain)
  --count <n>          Number of messages to generate (default: 36)
  --help               Show this help

Mailboxes must already exist. The dev server must be running with this branch's
dev-only /api/v1/dev/inbound route (registered only when import.meta.env.DEV).`);
}

function parseArgs(argv) {
	const opts = { baseUrl: process.env.BASE_URL || "http://localhost:5173", domain: undefined, mailboxes: undefined, count: 36 };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = () => {
			const value = argv[++i];
			if (!value) throw new Error(`Missing value for ${arg}`);
			return value;
		};
		if (arg === "--help" || arg === "-h") opts.help = true;
		else if (arg === "--base-url") opts.baseUrl = next();
		else if (arg === "--domain") opts.domain = next().toLowerCase();
		else if (arg === "--mailboxes") opts.mailboxes = next().split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
		else if (arg === "--count") {
			opts.count = Number(next());
			if (!Number.isInteger(opts.count) || opts.count < 1) throw new Error("--count must be a positive integer");
		} else throw new Error(`Unknown option: ${arg}`);
	}
	opts.baseUrl = opts.baseUrl.replace(/\/+$/, "");
	return opts;
}

async function requestJson(url, init) {
	const res = await fetch(url, init);
	const text = await res.text();
	let body;
	try {
		body = text ? JSON.parse(text) : null;
	} catch {
		body = text;
	}
	if (!res.ok) {
		const detail = body && typeof body === "object" && "error" in body ? body.error : text;
		throw new Error(`${init?.method || "GET"} ${url} -> HTTP ${res.status}${detail ? `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
	}
	return body;
}

function wrapBase64(base64) {
	return base64.replace(/(.{76})/g, "$1\r\n");
}

function buildRaw({ from, to, subject, date, messageId, body, inReplyTo, references, attachmentName }) {
	const headers = [
		`From: ${from}`,
		`To: ${to}`,
		`Subject: ${subject}`,
		`Date: ${date.toUTCString()}`,
		`Message-ID: <${messageId}>`,
	];
	if (inReplyTo) headers.push(`In-Reply-To: <${inReplyTo}>`);
	if (references) headers.push(`References: ${references.map((id) => `<${id}>`).join(" ")}`);
	headers.push("MIME-Version: 1.0");

	if (!attachmentName) {
		return [
			...headers,
			'Content-Type: text/plain; charset="utf-8"',
			"",
			body,
		].join("\r\n");
	}

	const boundary = `seed-boundary-${messageId.replace(/[^a-zA-Z0-9-]/g, "")}`;
	return [
		...headers,
		`Content-Type: multipart/mixed; boundary="${boundary}"`,
		"",
		`--${boundary}`,
		'Content-Type: text/plain; charset="utf-8"',
		"",
		body,
		`--${boundary}`,
		`Content-Type: image/png; name="${attachmentName}"`,
		"Content-Transfer-Encoding: base64",
		`Content-Disposition: attachment; filename="${attachmentName}"`,
		"",
		wrapBase64(PNG_1X1_BASE64),
		`--${boundary}--`,
		"",
	].join("\r\n");
}

async function main() {
	let opts;
	try {
		opts = parseArgs(process.argv.slice(2));
	} catch (e) {
		console.error(e.message);
		usage();
		process.exit(1);
	}
	if (opts.help) {
		usage();
		return;
	}

	const allMailboxes = await requestJson(`${opts.baseUrl}/api/v1/mailboxes`);
	let mailboxes = (allMailboxes || []).map((m) => ({ id: m.id || m.email, email: m.email || m.id }));

	let domain = opts.domain;
	if (!domain) {
		const domains = [...new Set(mailboxes.map((m) => m.email.split("@")[1]).filter(Boolean))];
		if (domains.length === 1) domain = domains[0];
	}
	if (!domain) {
		throw new Error(`Specify --domain (known domains: ${[...new Set(mailboxes.map((m) => m.email.split("@")[1]))].join(", ") || "none"})`);
	}
	if (opts.mailboxes) {
		const wanted = new Set(opts.mailboxes);
		mailboxes = mailboxes.filter((m) => wanted.has(m.email));
		const missing = opts.mailboxes.filter((e) => !mailboxes.some((m) => m.email === e));
		if (missing.length) throw new Error(`Mailbox(es) not found: ${missing.join(", ")}`);
	} else {
		mailboxes = mailboxes.filter((m) => m.email.endsWith(`@${domain}`));
	}
	if (mailboxes.length === 0) {
		throw new Error(`No mailboxes on ${domain}. Create 2–3 mailboxes in the app first, then rerun.`);
	}

	const seedId = `seed-${Date.now()}`;
	const now = Date.now();
	const spanMs = 9 * 24 * 60 * 60 * 1000;
	const intervalMs = spanMs / Math.max(opts.count - 1, 1);
	const jobs = [];
	const localIndex = new Map(mailboxes.map((m) => [m.email, 0]));
	const lastRoot = new Map();

	for (let i = 0; i < opts.count; i++) {
		const primary = mailboxes[i % mailboxes.length];
		const local = localIndex.get(primary.email) || 0;
		localIndex.set(primary.email, local + 1);

		const date = new Date(now - i * intervalMs - (i % 5) * 7 * 60 * 1000);
		const isReply = local % 6 === 3 && lastRoot.has(primary.email);
		const root = isReply ? lastRoot.get(primary.email) : null;
		const subject = root ? `Re: ${root.subject}` : `${SEED_PREFIX} ${SUBJECTS[i % SUBJECTS.length]} #${i + 1}`;
		const messageId = `${seedId}-${i}-${local}@${primary.email.split("@")[1] || "seed.local"}`;
		const from = SENDERS[i % SENDERS.length];
		const body = [
			`Seeded message ${i + 1} of ${opts.count} for envelope recipient ${primary.email}.`,
			"",
			isReply ? "This is a threaded reply for verifying conversation grouping." : "This is a stand-alone conversation for merged-inbox checks.",
			`Date header: ${date.toISOString()}`,
		].join("\r\n");

		// Mirror one stand-alone message into a second mailbox so the merged list shows the
		// same thread/subject as two rows (v1 keeps threads per mailbox).
		const mirrorSecondary = !isReply && i === 2 && mailboxes.length > 1 ? mailboxes[1] : null;
		const toHeader = mirrorSecondary ? `${primary.email}, ${mirrorSecondary.email}` : primary.email;
		const attachmentName = !isReply && i % 7 === 2 ? `seed-attachment-${i + 1}.png` : undefined;
		const raw = buildRaw({
			from,
			to: toHeader,
			subject,
			date,
			messageId,
			body,
			inReplyTo: root?.messageId,
			references: root ? [root.messageId] : undefined,
			attachmentName,
		});

		if (!isReply) lastRoot.set(primary.email, { messageId, subject });
		jobs.push({ to: primary.email, from: senderAddress(from), raw, subject, mirrored: false });
		if (mirrorSecondary) jobs.push({ to: mirrorSecondary.email, from: senderAddress(from), raw, subject, mirrored: true });
	}

	console.log(`Seeding ${jobs.length} message${jobs.length === 1 ? "" : "s"} across ${mailboxes.length} mailbox${mailboxes.length === 1 ? "" : "es"} on ${domain} via ${opts.baseUrl}`);

	let posted = 0;
	const failures = [];
	for (const [index, job] of jobs.entries()) {
		try {
			await requestJson(`${opts.baseUrl}/api/v1/dev/inbound`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ to: job.to, from: job.from, raw: job.raw }),
			});
			posted++;
			if ((index + 1) % 10 === 0 || index + 1 === jobs.length) console.log(`  posted ${index + 1}/${jobs.length}`);
		} catch (e) {
			failures.push(`${job.to}: ${e.message}`);
		}
	}

	if (failures.length) {
		console.error(`Failed to post ${failures.length} message(s):`);
		for (const f of failures.slice(0, 10)) console.error(`  ${f}`);
		if (failures.length > 10) console.error(`  ... and ${failures.length - 10} more`);
		console.error("If the dev route returned 404, make sure the dev server is running this branch (npm run dev), not a production build.");
	}

	// Vary read/starred state on single-message rows so merged counts have some weight to show.
	let updated = 0;
	for (const mailbox of mailboxes) {
		try {
			const result = await requestJson(`${opts.baseUrl}/api/v1/mailboxes/${encodeURIComponent(mailbox.email)}/emails?folder=inbox&threaded=true&limit=100`);
			const rows = (Array.isArray(result) ? result : result?.emails || []).filter(
				(row) => typeof row.subject === "string" && row.subject.includes(SEED_PREFIX) && (row.thread_count ?? 1) === 1,
			);
			for (const [n, row] of rows.entries()) {
				const markRead = n % 4 === 2;
				const markStarred = n % 7 === 3;
				if (!markRead && !markStarred) continue;
				await requestJson(`${opts.baseUrl}/api/v1/mailboxes/${encodeURIComponent(mailbox.email)}/emails/${encodeURIComponent(row.id)}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ ...(markRead ? { read: true } : {}), ...(markStarred ? { starred: true } : {}) }),
				});
				updated++;
			}
		} catch (e) {
			console.warn(`  could not vary read/starred state for ${mailbox.email}: ${e.message}`);
		}
	}

	console.log(`Done: posted ${posted}/${jobs.length} messages; marked ${updated} seeded row(s) read and/or starred.`);
	console.log(`Open ${opts.baseUrl}/domain/${domain}/emails/inbox to inspect the merged list.`);
	if (failures.length) process.exitCode = 1;
}

function senderAddress(fromHeader) {
	const match = fromHeader.match(/<([^>]+)>/);
	return (match ? match[1] : fromHeader).trim().toLowerCase();
}

main().catch((e) => {
	console.error(`seed-dev-mail: ${e.message}`);
	process.exit(1);
});
