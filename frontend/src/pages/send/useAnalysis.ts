import type { BulkAnalysis } from "@shared/types";
import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { api } from "../../lib/api";
import type { content, source } from "./state";

type Body = ReturnType<typeof source> & {
	content: ReturnType<typeof content> | null;
	offset?: number;
};

/** Server-side dry run of the list, repeated as the inputs settle. Older answers never replace newer ones. */
export function useAnalysis(body: () => Body | null, wait = 300) {
	const [data, setData] = createSignal<BulkAnalysis>();
	const [error, setError] = createSignal<string | null>(null);
	const [loading, setLoading] = createSignal(true);
	let ticket = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	createEffect(
		on(body, (input) => {
			clearTimeout(timer);
			const mine = ++ticket;
			if (!input) {
				setData(undefined);
				setLoading(false);
				return;
			}
			setLoading(true);
			timer = setTimeout(
				async () => {
					try {
						const result = await api.post<BulkAnalysis>("/api/bulk/analyze", input);
						if (mine !== ticket) return;
						setData(result);
						setError(null);
					} catch (cause) {
						if (mine !== ticket) return;
						setData(undefined);
						setError((cause as Error).message);
					}
					setLoading(false);
				},
				data() ? wait : 0,
			);
		}),
	);
	onCleanup(() => {
		ticket++;
		clearTimeout(timer);
	});
	return { data, error, loading };
}
