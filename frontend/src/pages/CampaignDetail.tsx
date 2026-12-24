import type { Campaign, Enrollment, MessageSummary, Sender } from "@shared/types";
import { A, useNavigate, useParams } from "@solidjs/router";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { api, query } from "../lib/api";
import { ago, at, count, delay, percent, spacing, until } from "../lib/format";
import { CAMPAIGN_STATUS, MESSAGE_STATUS, PERSON_STATUS, STREAM } from "../lib/labels";
import { useQuery } from "../lib/query";
import { MessageDrawer } from "../parts/MessageDrawer";
import { Spacing } from "../parts/Spacing";
import {
	Badge,
	Button,
	Dialog,
	Empty,
	Menu,
	Notice,
	PageHead,
	Pager,
	Section,
	Skeleton,
	confirm,
	toast,
	useAction,
} from "../ui/kit";
import { CampaignBadge } from "./Campaigns";
import { reuse } from "./send/state";

interface StepReport {
	stepId: string;
	variantId: string;
	sent: number;
	delivered: number;
	opened: number;
	clicked: number;
	replied: number;
	bounced: number;
}

const SIZE = 25;
const MESSAGE_FILTERS = [
	["", "모든 메일"],
	["queued", "대기"],
	["failed", "실패"],
	["bounced", "반송"],
	["uncertain", "확인 필요"],
] as const;

function SpacingDialog(props: {
	open: boolean;
	campaign: Campaign;
	onClose: () => void;
	onSaved: (campaign: Campaign) => void;
}) {
	const [gap, setGap] = createSignal(0);
	const [jitter, setJitter] = createSignal(0);
	const { busy, run } = useAction();
	createEffect(
		on(
			() => props.open,
			(open) => {
				if (!open) return;
				setGap(props.campaign.pacing.gapSeconds);
				setJitter(props.campaign.pacing.jitterSeconds);
			},
		),
	);
	const save = async () => {
		const updated = await run("spacing", () =>
			api.post<Campaign>(`/api/campaigns/${props.campaign.id}/spacing`, {
				gapSeconds: gap(),
				jitterSeconds: jitter(),
			}),
		);
		if (!updated) return;
		props.onSaved(updated);
		props.onClose();
		toast("발송 간격을 바꿨습니다");
	};
	return (
		<Dialog
			open={props.open}
			onClose={props.onClose}
			title="발송 간격 바꾸기"
			footer={
				<>
					<Button onClick={props.onClose}>취소</Button>
					<Button variant="primary" busy={busy() !== null} onClick={save}>
						바꾸기
					</Button>
				</>
			}
		>
			<div class="stack">
				<p class="sub">멈추지 않고 바로 적용합니다. 이미 서비스에 넘긴 메일은 그대로 나갑니다.</p>
				<Spacing
					gap={gap()}
					jitter={jitter()}
					onChange={(nextGap, nextJitter) => {
						setGap(nextGap);
						setJitter(nextJitter);
					}}
				/>
			</div>
		</Dialog>
	);
}

export function CampaignDetail() {
	const params = useParams();
	const navigate = useNavigate();
	const campaign = useQuery<Campaign>(
		() => `/api/campaigns/${params.id}`,
		["campaigns", "messages"],
	);
	const report = useQuery<StepReport[]>(() => `/api/campaigns/${params.id}/report`, ["messages"]);
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const [view, setView] = createSignal<"mail" | "people">("mail");
	const [status, setStatus] = createSignal("");
	const [offset, setOffset] = createSignal(0);
	const [open, setOpen] = createSignal<string | null>(null);
	const messages = useQuery<{ items: MessageSummary[]; total: number }>(
		() =>
			view() === "mail"
				? `/api/messages${query({ campaign: params.id, status: status(), limit: SIZE, offset: offset() })}`
				: null,
		["messages"],
	);
	const people = useQuery<{ items: Enrollment[]; total: number }>(
		() =>
			view() === "people"
				? `/api/campaigns/${params.id}/people${query({ limit: SIZE, offset: offset() })}`
				: null,
		["campaigns"],
	);
	const { busy, run } = useAction();

	const act = async (key: string, done: string) => {
		const updated = await run(
			key,
			() => api.post<Campaign>(`/api/campaigns/${params.id}/${key}`),
			done,
		);
		if (updated) campaign.mutate(updated);
	};
	const duplicate = async () => {
		const copy = await run("duplicate", () =>
			api.post<Campaign>(`/api/campaigns/${params.id}/duplicate`),
		);
		if (copy) navigate(`/campaigns/${copy.id}/edit`);
	};
	const stop = async () => {
		const ok = await confirm({
			title: "캠페인을 끝낼까요?",
			body: "대기 중인 메일을 취소하고 다시 시작할 수 없게 합니다. 이미 보낸 기록은 남습니다.",
			action: "끝내기",
			danger: true,
		});
		if (ok) await act("archive", "캠페인을 끝냈습니다");
	};
	const sendFirst = async () => {
		const ok = await confirm({
			title: "이 발송을 먼저 보낼까요?",
			body: "앞에서 나가고 있던 발송은 잠시 멈추고, 이 발송이 끝나면 이어서 나갑니다.",
			action: "먼저 보내기",
		});
		if (ok) await act("first", "맨 앞으로 옮겼습니다");
	};
	const enroll = async () => {
		const result = await run("enroll", () =>
			api.post<{ added: number }>(`/api/campaigns/${params.id}/enroll`),
		);
		if (result)
			toast(
				result.added ? `${count(result.added)}명을 추가했습니다` : "새로 추가할 사람이 없습니다",
			);
	};
	const [pacing, setPacing] = createSignal(false);
	const pick = (next: "mail" | "people") => {
		setView(next);
		setOffset(0);
	};

	return (
		<Show
			when={campaign.data()}
			fallback={
				campaign.error() ? <Notice tone="bad">{campaign.error()}</Notice> : <Skeleton rows={6} />
			}
		>
			{(item) => {
				const stats = () => item().stats;
				const live = () => item().status === "running" || item().status === "scheduled";
				const moving = () => item().status === "running" && !item().waitingFor?.length;
				// For a single mail the bar counts people served; a sequence counts people who reached the end.
				const done = () =>
					item().steps.length === 1
						? stats().enrolled - Math.max(stats().queued, stats().active)
						: stats().finished;
				// Without a webhook nothing is ever reported, and "0% delivered" would read as a failure.
				const heard = () =>
					stats().sent === 0 || stats().delivered + stats().bounced + stats().complained > 0;
				const from = () =>
					senders
						.data()
						?.filter((sender) => item().senderIds.includes(sender.id))
						.map((sender) => sender.email)
						.join(", ");
				const menu = () => [
					...(item().status === "paused"
						? [
								{
									label: "내용 수정",
									icon: "pen" as const,
									onSelect: () => navigate(`/campaigns/${item().id}/edit`),
								},
							]
						: []),
					...(live() || item().status === "paused"
						? [
								{
									label: "발송 간격 바꾸기",
									icon: "clock" as const,
									onSelect: () => setPacing(true),
								},
							]
						: []),
					{
						label: "다른 명단으로 발송",
						icon: "upload" as const,
						onSelect: () => {
							reuse(item());
							navigate("/send");
						},
					},
					{ label: "복제", icon: "copy" as const, onSelect: () => void duplicate() },
					...(live() || item().status === "paused"
						? [
								{
									label: "조건에 맞는 새 사람 추가",
									icon: "people" as const,
									onSelect: () => void enroll(),
								},
							]
						: []),
					...(item().status === "paused"
						? [
								{
									label: "캠페인 끝내기",
									icon: "block" as const,
									danger: true,
									onSelect: () => void stop(),
								},
							]
						: []),
				];
				return (
					<div>
						<PageHead
							title={item().name}
							back={{ href: "/campaigns", label: "캠페인" }}
							sub={
								<>
									{STREAM[item().stream]}
									<Show when={from()}>{(address) => <> · {address()}</>}</Show>
									<Show when={item().launchedAt}>{(time) => <> · {at(time())} 시작</>}</Show>
									<Show when={live() || item().status === "paused"}>
										{" · "}
										<button type="button" class="link-btn" onClick={() => setPacing(true)}>
											{spacing(item().pacing.gapSeconds, item().pacing.jitterSeconds)}
										</button>
									</Show>
								</>
							}
						>
							<CampaignBadge campaign={item()} />
							<Show when={live()}>
								<Button
									icon="pause"
									busy={busy() === "pause"}
									onClick={() => act("pause", "일시정지했습니다. 이미 넘긴 메일은 나갑니다")}
								>
									일시정지
								</Button>
							</Show>
							<Show when={item().status === "paused"}>
								<Button
									icon="play"
									variant="primary"
									busy={busy() === "resume"}
									onClick={() => act("resume", "이어서 보냅니다")}
								>
									이어서 보내기
								</Button>
							</Show>
							<Menu label="더 보기" items={menu()} />
						</PageHead>

						<SpacingDialog
							open={pacing()}
							campaign={item()}
							onClose={() => setPacing(false)}
							onSaved={campaign.mutate}
						/>

						<div class="stack-l">
							<Show when={item().status === "paused" && item().pauseReason}>
								<Notice tone="warn" title="자동으로 멈췄습니다">
									{item().pauseReason}
								</Notice>
							</Show>
							<Show when={item().waitingFor?.length}>
								<Notice
									tone="accent"
									title={`앞에 ${count(item().waitingFor?.length ?? 0)}건이 먼저 나갑니다`}
									action={
										<Button size="s" busy={busy() === "first"} onClick={sendFirst}>
											먼저 보내기
										</Button>
									}
								>
									<For each={item().waitingFor}>
										{(ahead) => (
											<div>
												<A href={`/campaigns/${ahead.id}`}>{ahead.name}</A> · 남은 메일{" "}
												{count(ahead.remaining)}통
											</div>
										)}
									</For>
									모두 끝나면 이 발송이 자동으로 이어집니다.
								</Notice>
							</Show>
							<section class="panel pad stack">
								<div class="row between">
									<strong>
										{count(done())} / {count(stats().enrolled)}명
										{item().steps.length > 1 ? " 끝까지 마침" : ""}
									</strong>
									<span class="help" role="status">
										<Show
											when={live()}
											fallback={item().completedAt ? `${ago(item().completedAt ?? 0)} 완료` : ""}
										>
											<Show
												when={item().startAt && (item().startAt ?? 0) > Date.now()}
												fallback={
													stats().queued
														? `대기 ${count(stats().queued)}통`
														: item().waitingFor?.length
															? "순서를 기다리는 중"
															: "다음 발송을 기다리는 중"
												}
											>
												{until(item().startAt ?? 0)} 시작
											</Show>
										</Show>
									</span>
								</div>
								<div
									class="progress"
									classList={{ live: moving() }}
									role="img"
									aria-label={`발송 진행률 ${percent(done(), stats().enrolled, 0)}`}
								>
									<div
										classList={{ airmail: moving() }}
										style={{
											width: `${stats().enrolled ? (done() / stats().enrolled) * 100 : 0}%`,
											"min-width": done() ? undefined : "0",
										}}
									/>
								</div>
								<dl class="figures">
									<div>
										<dt>발송</dt>
										<dd>{count(stats().sent)}</dd>
									</div>
									<div>
										<dt>전달</dt>
										<dd>
											{count(stats().delivered)}{" "}
											<small>
												{heard() ? percent(stats().delivered, stats().sent) : "알림 없음"}
											</small>
										</dd>
									</div>
									<Show when={item().tracking.opens}>
										<div>
											<dt>열람</dt>
											<dd>
												{count(stats().opened)}{" "}
												<small>{percent(stats().opened, stats().sent)}</small>
											</dd>
										</div>
									</Show>
									<Show when={item().tracking.clicks}>
										<div>
											<dt>클릭</dt>
											<dd>
												{count(stats().clicked)}{" "}
												<small>{percent(stats().clicked, stats().sent)}</small>
											</dd>
										</div>
									</Show>
									<div>
										<dt>답장</dt>
										<dd>
											{count(stats().replied)}{" "}
											<small>{percent(stats().replied, stats().sent)}</small>
										</dd>
									</div>
									<div>
										<dt>반송</dt>
										<dd>
											{count(stats().bounced)}{" "}
											<small>
												{heard() ? percent(stats().bounced, stats().sent) : "알림 없음"}
											</small>
										</dd>
									</div>
									<div>
										<dt>수신거부·신고</dt>
										<dd>{count(stats().unsubscribed + stats().complained)}</dd>
									</div>
									<div>
										<dt>실패</dt>
										<dd classList={{ "error-text": stats().failed > 0 }}>
											{count(stats().failed)}
										</dd>
									</div>
								</dl>
							</section>

							<Show
								when={
									item().steps.length > 1 || item().steps.some((step) => step.variants.length > 1)
								}
							>
								<Section title="단계별 결과">
									<div class="panel table-wrap">
										<table class="table">
											<thead>
												<tr>
													<th>단계</th>
													<th class="num">발송</th>
													<th class="num">전달</th>
													<th class="num">답장</th>
												</tr>
											</thead>
											<tbody>
												<For each={item().steps}>
													{(step, i) => (
														<For each={step.variants}>
															{(variant, v) => {
																const row = () =>
																	report
																		.data()
																		?.find(
																			(entry) =>
																				entry.stepId === step.id && entry.variantId === variant.id,
																		);
																return (
																	<tr>
																		<td>
																			{i() + 1}단계
																			{step.variants.length > 1
																				? ` ${String.fromCharCode(65 + v())}안`
																				: ""}
																			<span class="second">
																				{i() > 0 ? `${delay(step.delayMinutes)} · ` : ""}
																				{variant.subject || "앞 메일에 이어서"}
																			</span>
																		</td>
																		<td class="num">{count(row()?.sent ?? 0)}</td>
																		<td class="num">
																			{heard()
																				? percent(row()?.delivered ?? 0, row()?.sent ?? 0)
																				: "–"}
																		</td>
																		<td class="num">
																			{percent(row()?.replied ?? 0, row()?.sent ?? 0)}
																		</td>
																	</tr>
																);
															}}
														</For>
													)}
												</For>
											</tbody>
										</table>
									</div>
								</Section>
							</Show>

							<section>
								<div class="tabs" role="tablist">
									<button
										type="button"
										role="tab"
										aria-selected={view() === "mail"}
										onClick={() => pick("mail")}
									>
										메일
									</button>
									<button
										type="button"
										role="tab"
										aria-selected={view() === "people"}
										onClick={() => pick("people")}
									>
										받는 사람
									</button>
								</div>
								<Show when={view() === "mail"}>
									<div class="filters">
										<For each={MESSAGE_FILTERS}>
											{([value, label]) => (
												<Button
													size="s"
													variant={status() === value ? "primary" : "secondary"}
													aria-pressed={status() === value}
													onClick={() => {
														setStatus(value);
														setOffset(0);
													}}
												>
													{label}
												</Button>
											)}
										</For>
									</div>
									<div class="panel">
										<Show when={messages.data()} fallback={<Skeleton />}>
											{(list) => (
												<Show
													when={list().items.length > 0}
													fallback={
														<Empty
															title={
																status() ? "해당하는 메일이 없습니다" : "아직 만든 메일이 없습니다"
															}
														/>
													}
												>
													<div class="table-wrap">
														<table class="table">
															<tbody>
																<For each={list().items}>
																	{(message) => (
																		<tr class="click" onClick={() => setOpen(message.id)}>
																			<td class="fit">
																				<Badge tone={MESSAGE_STATUS[message.status].tone}>
																					{MESSAGE_STATUS[message.status].label}
																				</Badge>
																			</td>
																			<td class="clip">
																				<button
																					type="button"
																					class="link-btn"
																					onClick={() => setOpen(message.id)}
																				>
																					{message.to}
																				</button>
																				<span class="second">
																					{message.error ?? message.holdReason ?? message.subject}
																				</span>
																			</td>
																			<td class="fit muted">
																				{message.sentAt
																					? ago(message.sentAt)
																					: until(message.sendAt)}
																			</td>
																		</tr>
																	)}
																</For>
															</tbody>
														</table>
													</div>
													<Pager
														total={list().total}
														offset={offset()}
														size={SIZE}
														onChange={setOffset}
													/>
												</Show>
											)}
										</Show>
									</div>
								</Show>
								<Show when={view() === "people"}>
									<div class="panel">
										<Show when={people.data()} fallback={<Skeleton />}>
											{(list) => (
												<Show
													when={list().items.length > 0}
													fallback={<Empty title="대상이 없습니다" />}
												>
													<div class="table-wrap">
														<table class="table">
															<tbody>
																<For each={list().items}>
																	{(person) => (
																		<tr>
																			<td class="fit">
																				<Badge tone={PERSON_STATUS[person.status]?.tone}>
																					{PERSON_STATUS[person.status]?.label ?? person.status}
																				</Badge>
																			</td>
																			<td class="clip">
																				<A
																					class="cell-link"
																					href={`/contacts${query({ q: person.email })}`}
																				>
																					{person.name || person.email}
																				</A>
																				<span class="second">{person.note ?? person.email}</span>
																			</td>
																			<td class="fit muted">
																				{person.nextRunAt
																					? `다음 ${until(person.nextRunAt)}`
																					: ago(person.updatedAt)}
																			</td>
																		</tr>
																	)}
																</For>
															</tbody>
														</table>
													</div>
													<Pager
														total={list().total}
														offset={offset()}
														size={SIZE}
														onChange={setOffset}
													/>
												</Show>
											)}
										</Show>
									</div>
								</Show>
							</section>
						</div>
						<MessageDrawer id={open()} onClose={() => setOpen(null)} />
					</div>
				);
			}}
		</Show>
	);
}
