import type { Reply, Sender } from "@shared/types";
import { A } from "@solidjs/router";
import { For, Show, createSignal } from "solid-js";
import { api, query } from "../lib/api";
import { ago, count, exactly } from "../lib/format";
import { useQuery } from "../lib/query";
import { MessageDrawer } from "../parts/MessageDrawer";
import {
	Button,
	Empty,
	LinkButton,
	Notice,
	PageHead,
	Pager,
	Skeleton,
	confirm,
	toast,
	useAction,
} from "../ui/kit";

const TABS = [
	["", "받은 답장"],
	["unread", "읽지 않음"],
	["auto", "자동 응답"],
] as const;
const SIZE = 30;

export function Replies() {
	const [filter, setFilter] = createSignal("");
	const [offset, setOffset] = createSignal(0);
	const [open, setOpen] = createSignal<string | null>(null);
	const replies = useQuery<{ items: Reply[]; total: number }>(
		() => `/api/replies${query({ filter: filter(), limit: SIZE, offset: offset() })}`,
		["replies"],
	);
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const { busy, run } = useAction();
	const watched = () => senders.data()?.filter((sender) => sender.mailbox) ?? [];
	const broken = () => watched().filter((sender) => sender.mailbox?.error);

	const poll = async () => {
		const result = await run("poll", () =>
			api.post<{ checked: number; found: number; errors: string[] }>("/api/replies/poll"),
		);
		if (!result) return;
		if (result.errors.length) toast(result.errors[0], "bad");
		else
			toast(result.found ? `답장 ${count(result.found)}통을 가져왔습니다` : "새 답장이 없습니다");
	};
	const mark = async (reply: Reply) => {
		await run(reply.id, () => api.patch(`/api/replies/${reply.id}`, { read: !reply.read }));
		await replies.refetch();
	};
	const block = async (reply: Reply) => {
		const ok = await confirm({
			title: `${reply.from}을 수신거부 처리할까요?`,
			body: "앞으로 이 주소에는 어떤 메일도 보내지 않습니다. 수신거부 메뉴에서 풀 수 있습니다.",
			action: "수신거부 처리",
		});
		if (ok)
			await run(
				reply.id,
				() => api.post("/api/suppressions", { values: [reply.from] }),
				"수신거부 목록에 추가했습니다",
			);
	};
	const answer = (reply: Reply) =>
		`mailto:${encodeURIComponent(reply.from)}?subject=${encodeURIComponent(/^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`)}`;

	return (
		<div>
			<PageHead
				title="답장"
				sub="보낸 메일에 온 답장입니다. 답장이 오면 그 사람의 시퀀스가 멈춥니다."
			>
				<Show when={watched().length > 0}>
					<Button icon="refresh" busy={busy() === "poll"} onClick={poll}>
						지금 확인
					</Button>
				</Show>
			</PageHead>
			<div class="stack">
				<Show when={senders.data() && watched().length === 0}>
					<Notice
						tone="neutral"
						title="받은편지함이 연결되지 않았습니다"
						action={
							<LinkButton href="/senders" size="s">
								발신 주소에서 연결
							</LinkButton>
						}
					>
						발신 주소에 IMAP 메일함을 연결하면 답장과 수신거부 요청을 자동으로 읽어 옵니다.
					</Notice>
				</Show>
				<For each={broken()}>
					{(sender) => (
						<Notice tone="bad" title={`${sender.email} 받은편지함을 읽지 못했습니다`}>
							{sender.mailbox?.error}
						</Notice>
					)}
				</For>
				<div>
					<div class="tabs" role="tablist">
						<For each={TABS}>
							{([value, label]) => (
								<button
									type="button"
									role="tab"
									aria-selected={filter() === value}
									onClick={() => {
										setFilter(value);
										setOffset(0);
									}}
								>
									{label}
								</button>
							)}
						</For>
					</div>
					<Show when={replies.error()}>
						<Notice tone="bad">{replies.error()}</Notice>
					</Show>
					<Show when={replies.data()} fallback={<Skeleton />}>
						{(list) => (
							<div class="panel">
								<Show
									when={list().items.length > 0}
									fallback={
										<Empty
											title={
												filter() === "unread"
													? "모두 읽었습니다"
													: filter() === "auto"
														? "자동 응답이 없습니다"
														: "아직 답장이 없습니다"
											}
										/>
									}
								>
									<For each={list().items}>
										{(reply) => (
											<article class="reply" classList={{ unread: !reply.read && !reply.auto }}>
												<div class="row between">
													<strong>{reply.fromName || reply.from}</strong>
													<time class="help" title={exactly(reply.receivedAt)}>
														{ago(reply.receivedAt)}
													</time>
												</div>
												<span class="help">
													{reply.fromName ? `${reply.from} · ` : ""}
													{reply.subject}
													<Show when={reply.campaignId}>
														{" · "}
														<A href={`/campaigns/${reply.campaignId}`}>{reply.campaignName}</A>
													</Show>
												</span>
												<pre>{reply.text}</pre>
												<div class="row" style={{ "margin-top": "8px" }}>
													<a class="btn btn-secondary btn-s" href={answer(reply)}>
														메일 앱에서 답장
													</a>
													<Show when={reply.messageId}>
														<Button
															size="s"
															variant="ghost"
															onClick={() => setOpen(reply.messageId)}
														>
															보낸 메일 보기
														</Button>
													</Show>
													<Show when={!reply.auto}>
														<Button
															size="s"
															variant="ghost"
															busy={busy() === reply.id}
															onClick={() => mark(reply)}
														>
															{reply.read ? "안 읽음으로" : "읽음"}
														</Button>
													</Show>
													<Button size="s" variant="ghost" onClick={() => block(reply)}>
														수신거부 처리
													</Button>
												</div>
											</article>
										)}
									</For>
									<Pager total={list().total} offset={offset()} size={SIZE} onChange={setOffset} />
								</Show>
							</div>
						)}
					</Show>
				</div>
			</div>
			<MessageDrawer id={open()} onClose={() => setOpen(null)} />
		</div>
	);
}
