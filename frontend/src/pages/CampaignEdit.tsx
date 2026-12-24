import type {
	Campaign,
	CampaignInput,
	Connection,
	Preflight,
	Sender,
	Settings,
	Step,
	StepCondition,
	Template,
	Variant,
} from "@shared/types";
import { A, useNavigate, useParams } from "@solidjs/router";
import { For, Index, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { api } from "../lib/api";
import { count, fromField, timezone, toField } from "../lib/format";
import { STREAM, STREAM_HELP, WEEKDAYS } from "../lib/labels";
import { useQuery } from "../lib/query";
import { Spacing } from "../parts/Spacing";
import { TagInput } from "../parts/TagInput";
import { Icon } from "../ui/icons";
import {
	Button,
	Checkbox,
	Choice,
	Empty,
	Field,
	IconButton,
	Input,
	LinkButton,
	Notice,
	PageHead,
	Section,
	Select,
	Skeleton,
	Switch,
	confirm,
	toast,
	useAction,
} from "../ui/kit";

const CONDITION: Record<StepCondition, string> = {
	always: "답장이 없으면",
	not_opened: "열지 않았으면",
	not_clicked: "클릭하지 않았으면",
};

const blankVariant = (): Variant => ({ id: "", subject: "", body: "", format: "text", weight: 1 });
const blankStep = (first: boolean): Step => ({
	id: "",
	delayMinutes: first ? 0 : 3 * 1440,
	condition: "always",
	sameThread: !first,
	variants: [blankVariant()],
});

function blank(settings: Settings, senders: Sender[]): CampaignInput {
	return {
		name: "",
		stream: "marketing",
		senderIds: senders.slice(0, 1).map((sender) => sender.id),
		audience: { tags: [], excludeTags: [], skipBusy: true, quietDays: 0 },
		window: { timezone: settings.timezone, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" },
		pacing: { dailyLimit: null, gapSeconds: 0, jitterSeconds: 0 },
		tracking: { opens: false, clicks: false },
		guard: settings.guard,
		adLabel: settings.adLabel,
		stopOnReply: true,
		startAt: null,
		steps: [blankStep(true)],
	};
}

function toInput(campaign: Campaign): CampaignInput {
	const {
		name,
		stream,
		senderIds,
		audience,
		window,
		pacing,
		tracking,
		guard,
		adLabel,
		stopOnReply,
		startAt,
		steps,
	} = campaign;
	return structuredClone({
		name,
		stream,
		senderIds,
		audience,
		window,
		pacing,
		tracking,
		guard,
		adLabel,
		stopOnReply,
		startAt,
		steps,
	});
}

function Gap(props: {
	minutes: number;
	condition: StepCondition;
	onMinutes: (minutes: number) => void;
	onCondition: (condition: StepCondition) => void;
}) {
	const unit = () => (props.minutes % 1440 === 0 ? 1440 : props.minutes % 60 === 0 ? 60 : 1);
	const [scale, setScale] = createSignal(unit());
	return (
		<div class="touch-gap">
			<Input
				type="number"
				min="0"
				aria-label="기다릴 시간"
				value={props.minutes / scale()}
				onChange={(e) =>
					props.onMinutes(Math.max(0, Math.round(Number(e.currentTarget.value) || 0)) * scale())
				}
			/>
			<Select
				aria-label="시간 단위"
				value={String(scale())}
				onValue={(value) => {
					const amount = props.minutes / scale();
					setScale(Number(value));
					props.onMinutes(Math.round(amount) * Number(value));
				}}
			>
				<option value="1440">일 뒤</option>
				<option value="60">시간 뒤</option>
				<option value="1">분 뒤</option>
			</Select>
			<Select
				aria-label="조건"
				value={props.condition}
				onValue={(value) => props.onCondition(value as StepCondition)}
			>
				<For each={Object.entries(CONDITION)}>
					{([value, label]) => <option value={value}>{label}</option>}
				</For>
			</Select>
		</div>
	);
}

export function CampaignEdit() {
	const params = useParams();
	const navigate = useNavigate();
	const existing = useQuery<Campaign>(() => (params.id ? `/api/campaigns/${params.id}` : null));
	const settings = useQuery<Settings>(() => "/api/settings");
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const connections = useQuery<Connection[]>(() => "/api/connections");
	const templates = useQuery<Template[]>(() => "/api/templates");
	const meta = useQuery<{ tags: { tag: string; count: number }[]; attrs: string[] }>(
		() => "/api/contacts/meta",
	);
	const [form, setForm] = createStore<{ value: CampaignInput | null }>({ value: null });
	const [id, setId] = createSignal<string | undefined>(params.id);
	const [dirty, setDirty] = createSignal(false);
	const [check, setCheck] = createSignal<Preflight | null>(null);
	const [variant, setVariant] = createSignal<Record<number, number>>({});
	const { busy, run } = useAction();
	const launched = () => !!existing.data()?.launchedAt;

	// Loaded once. Later refreshes must not overwrite what is being typed.
	createEffect(() => {
		if (form.value) return;
		if (params.id) {
			const found = existing.data();
			if (found) setForm({ value: toInput(found) });
		} else if (settings.data() && senders.data())
			setForm({ value: blank(settings.data() as Settings, senders.data() as Sender[]) });
	});
	const edit = (fn: (draft: CampaignInput) => void) => {
		setForm(
			"value",
			produce((draft) => draft && fn(draft as CampaignInput)),
		);
		setDirty(true);
	};
	const body = () => structuredClone(unwrap(form.value)) as CampaignInput;

	let timer: ReturnType<typeof setTimeout> | undefined;
	let ticket = 0;
	createEffect(
		on(
			() => JSON.stringify(form.value),
			(text) => {
				if (text === "null") return;
				clearTimeout(timer);
				timer = setTimeout(async () => {
					const mine = ++ticket;
					const result = await api
						.post<Preflight>("/api/campaigns/preflight", { campaign: body(), id: id() })
						.catch(() => null);
					if (mine === ticket) setCheck(result);
				}, 500);
			},
		),
	);
	const warn = (event: BeforeUnloadEvent) => {
		if (dirty()) event.preventDefault();
	};
	window.addEventListener("beforeunload", warn);
	onCleanup(() => {
		ticket++;
		clearTimeout(timer);
		window.removeEventListener("beforeunload", warn);
	});

	const persist = async (): Promise<Campaign> => {
		const current = id();
		const saved = await (current
			? api.put<Campaign>(`/api/campaigns/${current}`, body())
			: api.post<Campaign>("/api/campaigns", body()));
		// New steps get their ids from the server; keeping them makes the next save an update, not a second copy.
		setForm("value", reconcile(toInput(saved)));
		setId(saved.id);
		setDirty(false);
		if (!current) window.history.replaceState(null, "", `/campaigns/${saved.id}/edit`);
		return saved;
	};
	const save = async () => {
		const saved = await run("save", persist);
		if (saved) {
			toast("저장했습니다");
			if (launched()) navigate(`/campaigns/${saved.id}`);
		}
	};
	const launch = async () => {
		const saved = await run("launch", persist);
		if (!saved) return;
		const verdict = await run("launch", () =>
			api.post<Preflight>("/api/campaigns/preflight", { campaign: body(), id: saved.id }),
		);
		if (!verdict) return;
		setCheck(verdict);
		if (!verdict.ok)
			return toast(
				verdict.items.find((item) => item.level === "error")?.title ?? "보낼 수 없는 상태입니다",
				"bad",
			);
		const later = saved.startAt && saved.startAt > Date.now();
		const ok = await confirm({
			title: `${count(verdict.audience)}명에게 시작할까요?`,
			body: `${later ? "예약한 시각" : "지금"}부터 ${saved.steps.length}단계 메일을 보냅니다. 시작한 뒤에도 일시정지할 수 있지만 이미 나간 메일은 되돌릴 수 없습니다.`,
			action: later ? "예약" : "시작",
		});
		if (!ok) return;
		const started = await run("launch", () =>
			api.post<Campaign>(`/api/campaigns/${saved.id}/launch`),
		);
		if (started) navigate(`/campaigns/${started.id}`);
	};
	const remove = async () => {
		const current = id();
		if (!current) return navigate("/campaigns");
		if (
			!(await confirm({
				title: "이 캠페인을 삭제할까요?",
				body: "작성한 내용이 사라지고 되돌릴 수 없습니다.",
				action: "삭제",
				danger: true,
			}))
		)
			return;
		if (await run("remove", () => api.del(`/api/campaigns/${current}`))) {
			setDirty(false);
			navigate("/campaigns");
		}
	};

	const allowed = createMemo(
		() =>
			new Set(
				(connections.data() ?? []).filter((item) => item.enabled).flatMap((item) => item.streams),
			),
	);
	const variables = () => [
		"{이름}",
		"{회사}",
		"{이메일}",
		...(meta.data()?.attrs.map((key) => `{${key}}`) ?? []),
	];
	const boxes = new Map<string, HTMLTextAreaElement>();
	const insert = (step: number, index: number, text: string) => {
		const box = boxes.get(`${step}:${index}`);
		const start = box?.selectionStart ?? form.value?.steps[step].variants[index].body.length ?? 0;
		const end = box?.selectionEnd ?? start;
		edit((draft) => {
			const target = draft.steps[step].variants[index];
			target.body = target.body.slice(0, start) + text + target.body.slice(end);
		});
		queueMicrotask(() => {
			box?.focus();
			box?.setSelectionRange(start + text.length, start + text.length);
		});
	};

	return (
		<Show
			when={form.value}
			fallback={
				existing.error() ? <Notice tone="bad">{existing.error()}</Notice> : <Skeleton rows={6} />
			}
		>
			{(value) => (
				<div class="wide">
					<PageHead
						title={value().name || (params.id ? "캠페인 수정" : "시퀀스 만들기")}
						back={{
							href: launched() ? `/campaigns/${params.id}` : "/campaigns",
							label: launched() ? "캠페인으로" : "캠페인",
						}}
						sub={
							dirty()
								? "저장하지 않은 변경이 있습니다."
								: launched()
									? "저장하면 아직 보내지 않은 메일부터 새 내용과 간격이 적용됩니다."
									: undefined
						}
					>
						<Show when={!launched()}>
							<Button variant="ghost" onClick={remove}>
								{id() ? "삭제" : "취소"}
							</Button>
						</Show>
						<Button busy={busy() === "save"} onClick={save}>
							저장
						</Button>
						<Show when={!launched()}>
							<Button variant="primary" icon="play" busy={busy() === "launch"} onClick={launch}>
								{value().startAt ? "예약" : "시작"}
							</Button>
						</Show>
					</PageHead>

					<div class="aside-layout">
						<div>
							<Section title="기본">
								<div class="stack">
									<Field label="이름" help="받는 사람에게는 보이지 않습니다.">
										{(field) => (
											<Input
												id={field}
												value={value().name}
												onValue={(name) =>
													edit((draft) => {
														draft.name = name;
													})
												}
												placeholder="1월 파트너 제안"
											/>
										)}
									</Field>
									<Choice
										name="메일 종류"
										value={value().stream}
										onChange={(stream) =>
											edit((draft) => {
												draft.stream = stream;
											})
										}
										options={(["marketing", "cold"] as const).map((stream) => ({
											value: stream,
											label: STREAM[stream],
											help: STREAM_HELP[stream],
										}))}
									/>
									<Show when={connections.data() && !allowed().has(value().stream)}>
										<Notice
											tone="warn"
											action={
												<LinkButton href="/connections" size="s">
													발송 서비스
												</LinkButton>
											}
										>
											{STREAM[value().stream]} 메일을 허용한 발송 서비스가 없습니다. 서비스 설정의
											‘보낼 수 있는 메일’에서 켜세요.
										</Notice>
									</Show>
								</div>
							</Section>

							<Section
								title="받는 사람"
								sub="연락처의 태그로 고릅니다. 시작할 때 조건에 맞는 사람이 들어갑니다."
							>
								<div class="stack">
									<Show
										when={meta.data()?.tags.length}
										fallback={
											<Notice
												tone="neutral"
												action={
													<LinkButton href="/contacts" size="s">
														연락처로
													</LinkButton>
												}
											>
												태그가 붙은 연락처가 없습니다. CSV를 가져오면서 태그를 붙이세요.
											</Notice>
										}
									>
										<div class="grid-2">
											<Field label="포함할 태그">
												{(field) => (
													<TagInput
														id={field}
														value={value().audience.tags}
														options={meta.data()?.tags.map((item) => item.tag) ?? []}
														onChange={(tags) =>
															edit((draft) => {
																draft.audience.tags = tags;
															})
														}
													/>
												)}
											</Field>
											<Field label="제외할 태그" optional>
												{(field) => (
													<TagInput
														id={field}
														value={value().audience.excludeTags}
														options={meta.data()?.tags.map((item) => item.tag) ?? []}
														onChange={(tags) =>
															edit((draft) => {
																draft.audience.excludeTags = tags;
															})
														}
													/>
												)}
											</Field>
										</div>
									</Show>
									<Switch
										label="다른 캠페인을 받는 중인 사람은 빼기"
										checked={value().audience.skipBusy}
										onChange={(on) =>
											edit((draft) => {
												draft.audience.skipBusy = on;
											})
										}
									/>
									<div style={{ "max-width": "320px" }}>
										<Field
											label="최근에 연락한 사람 빼기 (일)"
											optional
											help="0이면 따지지 않습니다."
										>
											{(field) => (
												<Input
													id={field}
													type="number"
													min="0"
													value={value().audience.quietDays}
													onChange={(e) =>
														edit((draft) => {
															draft.audience.quietDays = Math.max(
																0,
																Math.round(Number(e.currentTarget.value) || 0),
															);
														})
													}
												/>
											)}
										</Field>
									</div>
								</div>
							</Section>

							<Section
								title="보내는 주소"
								sub="여러 개를 고르면 사람마다 하나를 정해 끝까지 같은 주소로 보냅니다."
							>
								<Show
									when={senders.data()?.length}
									fallback={
										<Empty
											title="발신 주소가 없습니다"
											action={<LinkButton href="/connections">발송 서비스로</LinkButton>}
										/>
									}
								>
									<div class="stack-s">
										<For each={senders.data()}>
											{(sender) => (
												<Checkbox
													checked={value().senderIds.includes(sender.id)}
													onChange={(on) =>
														edit((draft) => {
															draft.senderIds = on
																? [...draft.senderIds, sender.id]
																: draft.senderIds.filter((item) => item !== sender.id);
														})
													}
												>
													{sender.name} <span class="muted mono">{sender.email}</span>
												</Checkbox>
											)}
										</For>
									</div>
								</Show>
							</Section>

							<Section title="시퀀스" sub="답장이 오거나 수신거부하면 다음 단계는 보내지 않습니다.">
								<div>
									<Index each={value().steps}>
										{(step, i) => {
											const active = () => Math.min(variant()[i] ?? 0, step().variants.length - 1);
											const current = () => step().variants[active()];
											const change = (patch: Partial<Variant>) =>
												edit((draft) => {
													Object.assign(draft.steps[i].variants[active()], patch);
												});
											const fixed = () => launched() && !!step().id;
											return (
												<>
													<Show when={i > 0}>
														<Gap
															minutes={step().delayMinutes}
															condition={step().condition}
															onMinutes={(minutes) =>
																edit((draft) => {
																	draft.steps[i].delayMinutes = minutes;
																})
															}
															onCondition={(condition) =>
																edit((draft) => {
																	draft.steps[i].condition = condition;
																})
															}
														/>
													</Show>
													<div class="panel touch">
														<div class="row between">
															<h3>{i + 1}단계</h3>
															<div class="row">
																<Show when={step().variants.length > 1}>
																	<Index each={step().variants}>
																		{(_, v) => (
																			<Button
																				size="s"
																				variant={active() === v ? "primary" : "secondary"}
																				aria-pressed={active() === v}
																				onClick={() => setVariant((map) => ({ ...map, [i]: v }))}
																			>
																				{String.fromCharCode(65 + v)}안
																			</Button>
																		)}
																	</Index>
																</Show>
																<Show when={step().variants.length < 4}>
																	<Button
																		size="s"
																		variant="ghost"
																		icon="plus"
																		onClick={() => {
																			edit((draft) => {
																				draft.steps[i].variants.push({
																					...blankVariant(),
																					subject: current().subject,
																					body: current().body,
																					format: current().format,
																				});
																			});
																			setVariant((map) => ({
																				...map,
																				[i]: step().variants.length - 1,
																			}));
																		}}
																	>
																		비교안
																	</Button>
																</Show>
																<Show when={step().variants.length > 1}>
																	<IconButton
																		icon="x"
																		label="이 안 삭제"
																		onClick={() =>
																			edit((draft) => {
																				draft.steps[i].variants.splice(active(), 1);
																			})
																		}
																	/>
																</Show>
																<Show when={value().steps.length > 1 && !fixed()}>
																	<IconButton
																		icon="trash"
																		label={`${i + 1}단계 삭제`}
																		onClick={() =>
																			edit((draft) => {
																				draft.steps.splice(i, 1);
																				draft.steps[0].delayMinutes = 0;
																			})
																		}
																	/>
																</Show>
															</div>
														</div>
														<Show when={i > 0}>
															<Switch
																label="앞 메일에 이어서 보내기"
																help="같은 대화로 묶이고 제목은 Re:로 시작합니다."
																checked={step().sameThread}
																onChange={(on) =>
																	edit((draft) => {
																		draft.steps[i].sameThread = on;
																	})
																}
															/>
														</Show>
														<Field label="제목">
															{(field) => (
																<Input
																	id={field}
																	value={current().subject}
																	onValue={(subject) => change({ subject })}
																	placeholder={
																		i > 0 && step().sameThread
																			? "앞 메일 제목을 이어 씁니다"
																			: "{이름}님께 드리는 제안"
																	}
																/>
															)}
														</Field>
														<Field label="본문">
															{(field) => (
																<textarea
																	id={field}
																	class="textarea"
																	classList={{ mono: current().format === "html" }}
																	ref={(el) => boxes.set(`${i}:${active()}`, el)}
																	value={current().body}
																	onInput={(e) => change({ body: e.currentTarget.value })}
																/>
															)}
														</Field>
														<div class="row">
															<For each={variables()}>
																{(text) => (
																	<button
																		type="button"
																		class="var"
																		onMouseDown={(e) => e.preventDefault()}
																		onClick={() => insert(i, active(), text)}
																	>
																		{text}
																	</button>
																)}
															</For>
															<Show when={templates.data()?.length}>
																<Select
																	aria-label="템플릿 불러오기"
																	value=""
																	onValue={(templateId) => {
																		const found = templates
																			.data()
																			?.find((item) => item.id === templateId);
																		if (found)
																			change({
																				subject: found.subject,
																				body: found.body,
																				format: found.format,
																			});
																	}}
																>
																	<option value="">템플릿…</option>
																	<For each={templates.data()}>
																		{(item) => <option value={item.id}>{item.name}</option>}
																	</For>
																</Select>
															</Show>
														</div>
													</div>
												</>
											);
										}}
									</Index>
									<div class="touch-gap" style={{ "border-left-style": "dashed" }}>
										<Button
											icon="plus"
											disabled={value().steps.length >= 20}
											onClick={() =>
												edit((draft) => {
													draft.steps.push(blankStep(false));
												})
											}
										>
											후속 메일 추가
										</Button>
									</div>
								</div>
							</Section>

							<Section title="발송 시간과 속도">
								<div class="stack">
									<div class="days" role="group" aria-label="요일">
										<For each={[1, 2, 3, 4, 5, 6, 0]}>
											{(day) => (
												<button
													type="button"
													aria-pressed={value().window.days.includes(day)}
													aria-label={`${WEEKDAYS[day]}요일`}
													onClick={() =>
														edit((draft) => {
															draft.window.days = draft.window.days.includes(day)
																? draft.window.days.filter((item) => item !== day)
																: [...draft.window.days, day].sort();
														})
													}
												>
													{WEEKDAYS[day]}
												</button>
											)}
										</For>
									</div>
									<Show
										when={value().window.days.length > 0}
										fallback={<p class="help">요일을 고르지 않으면 시간을 가리지 않고 보냅니다.</p>}
									>
										<div class="row">
											<Input
												type="time"
												aria-label="시작 시각"
												value={value().window.start}
												onValue={(start) =>
													edit((draft) => {
														draft.window.start = start;
													})
												}
												style={{ width: "auto" }}
											/>
											<span>부터</span>
											<Input
												type="time"
												aria-label="끝 시각"
												value={value().window.end}
												onValue={(end) =>
													edit((draft) => {
														draft.window.end = end;
													})
												}
												style={{ width: "auto" }}
											/>
											<span>까지 ({value().window.timezone})</span>
										</div>
									</Show>
									<Spacing
										gap={value().pacing.gapSeconds}
										jitter={value().pacing.jitterSeconds}
										onChange={(gap, jitter) =>
											edit((draft) => {
												draft.pacing.gapSeconds = gap;
												draft.pacing.jitterSeconds = jitter;
											})
										}
									/>
									<div class="grid-2">
										<Field label="하루 최대" optional>
											{(field) => (
												<Input
													id={field}
													type="number"
													min="1"
													placeholder="제한 없음"
													value={value().pacing.dailyLimit ?? ""}
													onChange={(e) =>
														edit((draft) => {
															draft.pacing.dailyLimit =
																Number(e.currentTarget.value) > 0
																	? Math.round(Number(e.currentTarget.value))
																	: null;
														})
													}
												/>
											)}
										</Field>
									</div>
									<Field
										label="시작 시각"
										optional
										help={`비우면 시작을 누른 때부터 보냅니다. ${timezone()} 기준입니다.`}
									>
										{(field) => (
											<Input
												id={field}
												type="datetime-local"
												style={{ "max-width": "260px" }}
												value={value().startAt ? toField(value().startAt ?? 0) : ""}
												onChange={(e) =>
													edit((draft) => {
														draft.startAt = fromField(e.currentTarget.value);
													})
												}
											/>
										)}
									</Field>
								</div>
							</Section>

							<Section title="그 밖의 설정">
								<div class="stack">
									<Switch
										label="답장이 오면 멈추기"
										checked={value().stopOnReply}
										onChange={(on) =>
											edit((draft) => {
												draft.stopOnReply = on;
											})
										}
									/>
									<Switch
										label="제목 앞에 (광고) 붙이기"
										checked={value().adLabel}
										onChange={(on) =>
											edit((draft) => {
												draft.adLabel = on;
											})
										}
									/>
									<Switch
										label="열람 추적"
										help="보이지 않는 이미지를 넣습니다. 메일 앱이 이미지를 미리 불러와 실제보다 높게 나올 수 있습니다."
										checked={value().tracking.opens}
										onChange={(on) =>
											edit((draft) => {
												draft.tracking.opens = on;
											})
										}
									/>
									<Switch
										label="클릭 추적"
										help="본문의 링크를 이 서버를 거치는 주소로 바꿉니다."
										checked={value().tracking.clicks}
										onChange={(on) =>
											edit((draft) => {
												draft.tracking.clicks = on;
											})
										}
									/>
									<Switch
										label="자동 정지"
										help={`반송률 ${value().guard.maxBounceRate}%나 신고율 ${value().guard.maxComplaintRate}%를 넘으면 멈춥니다.`}
										checked={value().guard.enabled}
										onChange={(on) =>
											edit((draft) => {
												draft.guard = { ...draft.guard, enabled: on };
											})
										}
									/>
								</div>
							</Section>
						</div>

						<aside class="panel pad stack sticky">
							<h2>시작 전 점검</h2>
							<Show when={check()} fallback={<Skeleton rows={3} />}>
								{(verdict) => (
									<>
										<div class="tally">
											<strong>{count(verdict().audience)}명</strong>
											<Show when={verdict().estimatedDays}>
												{(days) => (
													<span class="help">
														{days() > 1
															? `첫 메일을 모두 보내는 데 약 ${count(days())}일`
															: "첫 메일은 하루 안에 모두 나갑니다"}
													</span>
												)}
											</Show>
										</div>
										<Show when={verdict().excluded.length > 0}>
											<ul class="help">
												<For each={verdict().excluded}>
													{(item) => (
														<li>
															{item.reason} {count(item.count)}명 제외
														</li>
													)}
												</For>
											</ul>
										</Show>
										<ul class="checks">
											<For each={verdict().items}>
												{(item) => (
													<li class={item.level}>
														<Icon name={item.level === "ok" ? "check" : "alert"} size={18} />
														<div>
															<strong>{item.title}</strong>
															<span class="help">{item.detail}</span>
														</div>
														<Show when={item.href && item.level !== "ok"}>
															<A href={item.href ?? ""} class="help">
																열기
															</A>
														</Show>
													</li>
												)}
											</For>
										</ul>
									</>
								)}
							</Show>
						</aside>
					</div>
				</div>
			)}
		</Show>
	);
}
