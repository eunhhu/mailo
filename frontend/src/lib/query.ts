import {
	type Accessor,
	batch,
	createEffect,
	createMemo,
	createSignal,
	on,
	onCleanup,
} from "solid-js";
import { api } from "./api";

type Topic = "messages" | "campaigns" | "connections" | "contacts" | "replies";

const listeners = new Map<Topic, Set<() => void>>();
let source: EventSource | null = null;

function emit(topics: Topic[]): void {
	const run = new Set<() => void>();
	for (const topic of topics) for (const listener of listeners.get(topic) ?? []) run.add(listener);
	for (const listener of run) listener();
}

export function connectLive(): void {
	source?.close();
	source = new EventSource("/api/stream");
	source.onmessage = (event) => emit(JSON.parse(event.data) as Topic[]);
}

export function disconnectLive(): void {
	source?.close();
	source = null;
}

export interface Query<T> {
	data: Accessor<T | undefined>;
	error: Accessor<string | null>;
	loading: Accessor<boolean>;
	refetch: () => Promise<void>;
	mutate: (value: T) => void;
}

/**
 * Loads a path, keeps showing the last result while a newer one is on its way,
 * and reloads when the server reports a change in one of the topics.
 */
export function useQuery<T>(source: Accessor<string | null>, topics: Topic[] = []): Query<T> {
	// Compared by value: a parent handing down a fresh object must not repeat an identical request.
	const path = createMemo(source);
	const [data, setData] = createSignal<T | undefined>();
	const [error, setError] = createSignal<string | null>(null);
	const [loading, setLoading] = createSignal(true);
	let latest = 0;

	const load = async () => {
		const target = path();
		if (!target) return;
		const ticket = ++latest;
		let result: T;
		try {
			result = await api.get<T>(target);
		} catch (cause) {
			if (ticket !== latest) return;
			setError((cause as Error).message);
			setLoading(false);
			return;
		}
		if (ticket !== latest) return;
		// Outside the try: setting a signal renders, and a rendering bug must not pass for a failed request.
		batch(() => {
			setData(() => result);
			setError(null);
			setLoading(false);
		});
	};
	createEffect(
		on(path, () => {
			setLoading(true);
			void load();
		}),
	);

	let timer: ReturnType<typeof setTimeout> | undefined;
	const refresh = () => {
		clearTimeout(timer);
		timer = setTimeout(load, 60);
	};
	for (const topic of topics) {
		if (!listeners.has(topic)) listeners.set(topic, new Set());
		listeners.get(topic)?.add(refresh);
	}
	onCleanup(() => {
		latest++;
		clearTimeout(timer);
		for (const topic of topics) listeners.get(topic)?.delete(refresh);
	});
	return { data, error, loading, refetch: load, mutate: (value) => setData(() => value) };
}
