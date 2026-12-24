import type { Suppression } from "@shared/types";
import { For, Show, createSignal } from "solid-js";
import { api, query } from "../lib/api";
import { ago, count } from "../lib/format";
import { useQuery } from "../lib/query";
import { Icon } from "../ui/icons";
import {
	Button,
	Dialog,
	Empty,
	Field,
	IconButton,
	Input,
	Notice,
	PageHead,
	Pager,
	Skeleton,
	confirm,
	toast,
	useAction,
} from "../ui/kit";

const REASON: Record<Suppression["reason"], string> = {
	unsubscribe: "수신거부",
	hard_bounce: "없는 주소",
	complaint: "스팸 신고",
	manual: "직접 추가",
};
const SIZE = 50;

export function Suppressions() {
	const [search, setSearch] = createSignal("");
	const [offset, setOffset] = createSignal(0);
	const [adding, setAdding] = createSignal(false);
	const [text, setText] = createSignal("");
	const list = useQuery<{ items: Suppression[]; total: number }>(
		() => `/api/suppressions${query({ q: search(), limit: SIZE, offset: offset() })}`,
		["contacts"],
	);
	const { busy, run } = useAction();

	const add = async () => {
		const result = await run("add", () =>
			api.post<{ added: number; invalid: string[] }>("/api/suppressions", {
				values: text()
					.split(/[\s,;]+/)
					.filter(Boolean),
			}),
		);
		if (!result) return;
		if (result.invalid.length) {
			setText(result.invalid.join("\n"));
			toast(
				`${count(result.added)}개를 추가했고, ${count(result.invalid.length)}개는 형식이 맞지 않습니다`,
				"bad",
			);
			return;
		}
		toast(`${count(result.added)}개를 추가했습니다`);
		setText("");
		setAdding(false);
	};
	const remove = async (item: Suppression) => {
		const ok = await confirm({
			title: `${item.value} 차단을 풀까요?`,
			body:
				item.reason === "manual"
					? "다시 이 주소로 메일을 보낼 수 있게 됩니다."
					: `${REASON[item.reason]} 때문에 막힌 주소입니다. 본인이 다시 받겠다고 한 경우에만 푸세요.`,
			action: "차단 풀기",
			danger: item.reason !== "manual",
		});
		if (ok) {
			await run("remove", () => api.del(`/api/suppressions/${item.id}`), "차단을 풀었습니다");
			await list.refetch();
		}
	};

	return (
		<div>
			<PageHead
				title="수신거부"
				sub="여기 있는 주소와 도메인에는 보내지 않습니다. 수신거부한 사람도 비밀번호 재설정 같은 트랜잭션 메일은 받습니다."
			>
				<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
					주소 추가
				</Button>
			</PageHead>
			<div class="filters">
				<div class="searchbox">
					<Icon name="search" size={16} />
					<Input
						type="search"
						aria-label="차단 목록 검색"
						placeholder="주소나 도메인"
						value={search()}
						onValue={(value) => {
							setSearch(value);
							setOffset(0);
						}}
					/>
				</div>
			</div>
			<Show when={list.error()}>
				<Notice tone="bad">{list.error()}</Notice>
			</Show>
			<Show when={list.data()} fallback={<Skeleton />}>
				{(data) => (
					<div class="panel">
						<Show
							when={data().items.length > 0}
							fallback={
								<Empty title={search() ? "찾는 주소가 없습니다" : "막힌 주소가 없습니다"}>
									반송되거나 수신거부한 주소가 자동으로 쌓입니다.
								</Empty>
							}
						>
							<div class="table-wrap">
								<table class="table">
									<thead>
										<tr>
											<th>주소</th>
											<th>이유</th>
											<th class="hide-s">날짜</th>
											<th>
												<span class="visually-hidden">차단 풀기</span>
											</th>
										</tr>
									</thead>
									<tbody>
										<For each={data().items}>
											{(item) => (
												<tr>
													<td class="mono">
														{item.kind === "domain" ? "@" : ""}
														{item.value}
													</td>
													<td class="nowrap">{REASON[item.reason]}</td>
													<td class="fit hide-s muted">{ago(item.createdAt)}</td>
													<td class="fit">
														<IconButton
															icon="trash"
															label={`${item.value} 차단 풀기`}
															onClick={() => remove(item)}
														/>
													</td>
												</tr>
											)}
										</For>
									</tbody>
								</table>
							</div>
							<Pager total={data().total} offset={offset()} size={SIZE} onChange={setOffset} />
						</Show>
					</div>
				)}
			</Show>
			<Dialog
				open={adding()}
				onClose={() => setAdding(false)}
				title="보내지 않을 주소"
				footer={
					<>
						<Button onClick={() => setAdding(false)}>취소</Button>
						<Button
							variant="primary"
							busy={busy() === "add"}
							disabled={!text().trim()}
							onClick={add}
						>
							추가
						</Button>
					</>
				}
			>
				<Field
					label="주소나 도메인"
					help="한 줄에 하나씩 적으세요. company.com처럼 적으면 그 도메인 전체를 막습니다."
				>
					{(id) => (
						<textarea
							id={id}
							class="textarea mono"
							style={{ "min-height": "160px" }}
							value={text()}
							onInput={(e) => setText(e.currentTarget.value)}
						/>
					)}
				</Field>
			</Dialog>
		</div>
	);
}
