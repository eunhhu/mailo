import type { Contact } from "@shared/types";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { api, query } from "../lib/api";
import { count } from "../lib/format";
import { useQuery } from "../lib/query";
import {
	Button,
	Checkbox,
	Dialog,
	Empty,
	Input,
	Notice,
	Pager,
	Select,
	Skeleton,
	useAction,
} from "../ui/kit";

const SIZE = 30;

/** Picks people from the address book: one by one, or everyone who matches the filter. */
export function ContactPicker(props: {
	open: boolean;
	onClose: () => void;
	onPicked: (csv: string, name: string) => void;
}) {
	const [search, setSearch] = createSignal("");
	const [tag, setTag] = createSignal("");
	const [offset, setOffset] = createSignal(0);
	const [picked, setPicked] = createSignal<string[]>([]);
	const [everyone, setEveryone] = createSignal(false);
	const { busy, run } = useAction();
	const meta = useQuery<{ tags: { tag: string; count: number }[] }>(() =>
		props.open ? "/api/contacts/meta" : null,
	);
	const people = useQuery<{ items: Contact[]; total: number }>(() =>
		props.open
			? `/api/contacts${query({ q: search(), tag: tag(), status: "active", limit: SIZE, offset: offset() })}`
			: null,
	);
	createEffect(
		on(
			() => props.open,
			(open) => {
				if (!open) return;
				setSearch("");
				setTag("");
				setOffset(0);
				setPicked([]);
				setEveryone(false);
			},
		),
	);
	const refine = (fn: () => void) => {
		fn();
		setOffset(0);
		setEveryone(false);
	};
	const total = () => (everyone() ? (people.data()?.total ?? 0) : picked().length);
	const confirm = async () => {
		const body = everyone()
			? { query: search(), tag: tag() || undefined, status: "active" }
			: { ids: picked() };
		const result = await run("pick", () =>
			api.post<{ csv: string; count: number }>("/api/contacts/csv", body),
		);
		if (result) props.onPicked(result.csv, tag() || `연락처 ${count(result.count)}명`);
	};

	return (
		<Dialog
			open={props.open}
			onClose={props.onClose}
			title="연락처에서 고르기"
			wide
			footer={
				<>
					<Button onClick={props.onClose}>취소</Button>
					<Button variant="primary" disabled={!total()} busy={busy() !== null} onClick={confirm}>
						{total() ? `${count(total())}명 고르기` : "고르기"}
					</Button>
				</>
			}
		>
			<div class="stack">
				<div class="row" style={{ "flex-wrap": "nowrap" }}>
					<Input
						type="search"
						aria-label="연락처 검색"
						placeholder="이름, 이메일, 회사"
						value={search()}
						onValue={(value) => refine(() => setSearch(value))}
					/>
					<Select aria-label="태그" value={tag()} onValue={(value) => refine(() => setTag(value))}>
						<option value="">모든 태그</option>
						<For each={meta.data()?.tags}>
							{(item) => (
								<option value={item.tag}>
									{item.tag} ({count(item.count)})
								</option>
							)}
						</For>
					</Select>
				</div>
				<Show when={people.error()}>
					<Notice tone="bad">{people.error()}</Notice>
				</Show>
				<Show when={people.data()} fallback={<Skeleton />}>
					{(list) => (
						<Show
							when={list().total > 0}
							fallback={
								<Empty title="고를 수 있는 연락처가 없습니다">
									수신거부하거나 반송된 사람은 여기에 나오지 않습니다.
								</Empty>
							}
						>
							<Checkbox checked={everyone()} onChange={setEveryone}>
								{search() || tag() ? "조건에 맞는" : "발송할 수 있는"} {count(list().total)}명 모두
							</Checkbox>
							<div class="panel">
								<table class="table">
									<tbody>
										<For each={list().items}>
											{(contact) => (
												<tr>
													<td class="fit">
														<Checkbox
															label={`${contact.email} 고르기`}
															disabled={everyone()}
															checked={everyone() || picked().includes(contact.id)}
															onChange={(on) =>
																setPicked((ids) =>
																	on ? [...ids, contact.id] : ids.filter((id) => id !== contact.id),
																)
															}
														/>
													</td>
													<td class="clip">
														<strong>{contact.firstName || contact.email}</strong>
														<span class="second">
															{contact.firstName ? contact.email : ""}
															{contact.company ? ` · ${contact.company}` : ""}
														</span>
													</td>
												</tr>
											)}
										</For>
									</tbody>
								</table>
								<Pager total={list().total} offset={offset()} size={SIZE} onChange={setOffset} />
							</div>
						</Show>
					)}
				</Show>
			</div>
		</Dialog>
	);
}
