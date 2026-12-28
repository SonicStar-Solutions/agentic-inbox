// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Button, useKumoToastManager } from "@cloudflare/kumo";
import { SparkleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	applyRewriteIfUnchanged,
	draftTextForRewrite,
	REWRITE_OPTIONS,
	type RewriteTone,
} from "~/lib/ai-rewrite";
import { queryKeys } from "~/queries/keys";
import api from "~/services/api";

interface AiRewriteMenuProps {
	mailboxId: string | undefined;
	body: string;
	disabled?: boolean;
	onApply: (nextBody: string) => void;
}

/**
 * "AI rewrite" picker for the composer. Hidden unless the deployment reports
 * the AI agent feature in GET /api/v1/config; a failed rewrite leaves the
 * draft untouched and shows an error toast.
 */
export default function AiRewriteMenu({ mailboxId, body, disabled, onApply }: AiRewriteMenuProps) {
	const toastManager = useKumoToastManager();
	const { data: config } = useQuery({
		queryKey: queryKeys.config,
		queryFn: () => api.getConfig(),
		staleTime: Infinity,
	});
	const [open, setOpen] = useState(false);
	const [rewriting, setRewriting] = useState<RewriteTone | null>(null);
	const ref = useRef<HTMLDivElement>(null);
	const text = useMemo(() => draftTextForRewrite(body), [body]);
	// Latest draft HTML, updated synchronously on every render so a rewrite that resolves
	// before effects flush (after the user kept typing) still sees the newer edit.
	const latestBodyRef = useRef(body);
	latestBodyRef.current = body;
	const enabled = config?.features?.aiAgent === true;

	useEffect(() => {
		if (!open) return;
		const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	if (!enabled) return null;

	const rewrite = async (tone: RewriteTone) => {
		if (!mailboxId || !text || rewriting) return;
		setOpen(false);
		setRewriting(tone);
		const capturedBody = body;
		const capturedText = text;
		try {
			const { rewritten } = await api.rewriteCompose(mailboxId, capturedText, tone);
			const nextBody = applyRewriteIfUnchanged(latestBodyRef.current, capturedBody, rewritten ?? "");
			if (nextBody === null) {
				toastManager.add({
					title: "The draft changed while it was being rewritten. Nothing was replaced.",
					variant: "error",
				});
				return;
			}
			if (nextBody === capturedBody) throw new Error("The rewrite came back empty.");
			onApply(nextBody);
		} catch (err) {
			toastManager.add({
				title: err instanceof Error && err.message ? err.message : "Could not rewrite the draft.",
				variant: "error",
			});
		} finally {
			setRewriting(null);
		}
	};

	return (
		<div ref={ref} className="relative">
			<Button
				type="button"
				variant="ghost"
				size="sm"
				disabled={disabled || !text || rewriting !== null}
				icon={<SparkleIcon size={14} />}
				onClick={() => setOpen((o) => !o)}
				aria-haspopup="menu"
				aria-expanded={open}
			>
				{rewriting ? "Rewriting..." : "AI rewrite"}
			</Button>
			{open && (
				<div
					role="menu"
					className="absolute bottom-full left-0 z-30 mb-2 w-64 rounded-lg border border-kumo-line bg-kumo-base p-1 shadow-lg"
				>
					{REWRITE_OPTIONS.map((option) => (
						<button
							key={option.tone}
							type="button"
							role="menuitem"
							onClick={() => rewrite(option.tone)}
							className="flex w-full flex-col items-start rounded-md px-3 py-2 text-left hover:bg-kumo-tint"
						>
							<span className="text-sm text-kumo-default">{option.label}</span>
							<span className="text-xs text-kumo-subtle">{option.hint}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}
