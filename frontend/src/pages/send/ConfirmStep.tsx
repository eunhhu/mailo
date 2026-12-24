import type {
	BulkRow,
	Campaign,
	MessageDetail,
	Preflight,
	ProviderInfo,
	Sender,
	Settings,
} from "@shared/types";
import { A, useNavigate } from "@solidjs/router";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { ApiError, api } from "../../lib/api";
import { count, spacing } from "../../lib/format";
import { MESSAGE_STATUS } from "../../lib/labels";
import { useQuery } from "../../lib/query";
import { Letter } from "../../parts/Letter";
import { Icon } from "../../ui/icons";
import {
	Badge,
	Button,
	Checkbox,
	Field,
	IconButton,
	Input,
	Notice,
	Section,
	Skeleton,
	Switch,
	useAction,
} from "../../ui/kit";
import {
	type StepNo,
	content,
	delivery,
	draft,
	excludedCount,
	resetDraft,
	setDraft,
	source,
} from "./state";
import { useAnalysis } from "./useAnalysis";

const PAGE = 50;
const FIELD_LABEL: Record<string, string> = {
	email: "받는 사람",
	first_name: "이름",
	last_name: "성",
	company: "회사",
	_subject: "메일 제목",
	_body: "메일 본문",
	"": "쓰지 않음",
};
const PROBLEM: Record<BulkRow["status"], string> = {
	ready: "",
	invalid: "형식 오류",
	duplicate: "중복",
	blocked: "차단",
	incomplete: "빈칸",
};

function TestSend(props: {
	settings: Settings;
	row: BulkRow | undefined;
	sender: Sender | undefined;
	provider: ProviderInfo | undefined;
}) {
	const [to, setTo] = createSignal("");
	const [id, setId] = createSignal<string | null>(null);
	const { busy, run } = useAction();
	const message = useQuery<MessageDetail>(
		() => (id() ? `/api/messages/${id()}` : null),
		["messages"],
	);
	const send = async () => {
		const mail = content(props.settings.adLabel);
		const sent = await run("test", () =>
			api.post<{ id: string }[]>("/api/messages", {
				from: props.sender?.id,
				to: [to().trim()],
				stream: mail.stream,
				// A per-row template is itself the copy; the reserved slots only exist inside a CSV send.
				subject: mail.subject === "{{_subject}}" ? props.row?.variables._subject : mail.subject,
				body: mail.body === "{{_body}}" ? props.row?.variables._body : mail.body,
				format: mail.format,
				adLabel: mail.adLabel,
				variables: props.row?.variables,
			}),
		);
		if (sent?.[0]) setId(sent[0].id);
	};
	return (
		<form
			class="stack-s"
			onSubmit={(e) => {
				e.preventDefault();
				void send();
			}}
		>
			<label class="legend" for="test-to">
				이 메일을 나에게 먼저 보내기
			</label>
			<div class="row" style={{ "flex-wrap": "nowrap" }}>
				<Input
					id="test-to"
					mono
					type="email"
					placeholder="me@company.com"
					value={to()}
					onValue={setTo}
					required
				/>
				<Button type="submit" busy={busy() !== null} disabled={!props.row}>
					시험 발송
				</Button>
			</div>
			<Show when={props.provider?.testRecipients}>
				{(list) => (
					<div class="row">
						<For each={list()}>
							{(item) => (
								<button type="button" class="var" onClick={() => setTo(item.email)}>
									{item.label}
								</button>
							)}
						</For>
					</div>
				)}
			</Show>
			<Show when={message.data()}>
				{(item) => (
					<div class="row" role="status">
						<Badge tone={MESSAGE_STATUS[item().status].tone}>
							{MESSAGE_STATUS[item().status].label}
						</Badge>
						<span class="help">{item().error ?? item().holdReason ?? item().to}</span>
					</div>
				)}
			</Show>
		</form>
	);
}

export function ConfirmStep(props: {
	settings: Settings;
	onBack: () => void;
	onStep: (step: StepNo) => void;
}) {
	const navigate = useNavigate();
	const [at, setAt] = createSignal(0);
	const [checked, setChecked] = createSignal(false);
	const [preflight, setPreflight] = createSignal<Preflight>();
	const [error, setError] = createSignal<string | null>(null);
	const [launching, setLaunching] = createSignal(false);
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const connections = useQuery<{ id: string; provider: string }[]>(() => "/api/connections");
	const providers = useQuery<ProviderInfo[]>(() => "/api/providers");
	const sender = () => senders.data()?.find((item) => item.id === draft.senderId);
	const provider = () =>
		providers
			.data()
			?.find(
				(item) =>
					item.id === connections.data()?.find((c) => c.id === draft.connectionId)?.provider,
			);

	const mail = () => content(props.settings.adLabel);
	const page = () => Math.floor(at() / PAGE) * PAGE;
	const analysis = useAnalysis(() => ({ ...source(true), content: mail(), offset: page() }), 0);
	const row = () => analysis.data()?.rows[at() - page()];
	const example = () => row()?.variables ?? {};

	const check = async () => {
		try {
			setPreflight(
				await api.post<Preflight>("/api/bulk/preflight", {
					...mail(),
					...delivery(props.settings.timezone),
				}),
			);
		} catch (cause) {
			setError((cause as Error).message);
		}
	};
	createEffect(on(() => props.settings, check));

	const launch = async () => {
		const total = analysis.data()?.ready;
		if (!total || launching()) return;
		setLaunching(true);
		setError(null);
		try {
			const campaign = await api.post<Campaign>("/api/bulk/launch", {
				...source(true),
				...mail(),
				...delivery(props.settings.timezone),
				name: draft.name,
				confirmed: total,
				checkMx: draft.checkMx,
			});
			resetDraft();
			navigate(`/campaigns/${campaign.id}`);
		} catch (cause) {
			setError((cause as Error).message);
			// The list changed under us, so what was confirmed no longer stands.
			if (cause instanceof ApiError && cause.status === 409) setChecked(false);
			setLaunching(false);
		}
	};
	const cell = (index: number) => {
		const field = draft.mapping[index];
		if (!field) return "";
		const values = example();
		return values[field] ?? values[field.toLowerCase()] ?? "";
	};

	return (
		<Show
			when={analysis.data()}
			fallback={
				analysis.error() ? <Notice tone="bad">{analysis.error()}</Notice> : <Skeleton rows={6} />
			}
		>
			{(result) => (
				<div>
					<div class="split">
						<div>
							<div class="section">
								<div class="tally">
									<strong>{count(result().ready)}명</strong>
									<div class="tally-parts">
										<span>전체 {count(result().total)}행 중</span>
										<Show when={excludedCount(result())} fallback={<span>제외되는 행 없음</span>}>
											<span>제외 {count(excludedCount(result()))}행</span>
										</Show>
									</div>
								</div>
								<p class="sub" style={{ "margin-top": "6px" }}>
									{sender()?.name} &lt;{sender()?.email}&gt;에서 보냅니다.
								</p>
								<p class="sub">
									{draft.gap > 0
										? `한 통씩 ${spacing(draft.gap, draft.jitter)}으로 나갑니다.`
										: (provider()?.batchSize ?? 1) > 1
											? `${provider()?.batchSize}통씩 묶어 이어서 나갑니다.`
											: "이어서 한 통씩 나갑니다."}
									{draft.timing === "window" ? ` ${draft.start}~${draft.end}에만 보냅니다.` : ""}
								</p>
								<Show when={preflight()?.items.find((item) => item.code === "queue")}>
									{(item) => (
										<div style={{ "margin-top": "12px" }}>
											<Notice tone="accent" title={item().title}>
												{item().detail}
											</Notice>
										</div>
									)}
								</Show>
							</div>

							<Section
								title="열이 맞게 들어갔나요?"
								sub={`${row()?.line ?? "–"}행의 값이 메일에 이렇게 들어갑니다. 오른쪽에서 다른 사람도 넘겨 보세요.`}
								aside={
									<Button size="s" variant="ghost" onClick={() => props.onStep(1)}>
										열 바꾸기
									</Button>
								}
							>
								<ul class="match">
									<For each={draft.headers}>
										{(header, i) => (
											<li>
												<strong class="ellipsis">{header}</strong>
												<Icon name="right" size={14} />
												<span class="ellipsis">
													{FIELD_LABEL[draft.mapping[i()]] ?? `변수 {${header}}`}
												</span>
												<span class="ellipsis muted">
													{cell(i()) || (draft.mapping[i()] ? "빈칸" : "")}
												</span>
											</li>
										)}
									</For>
								</ul>
							</Section>

							<Show when={result().problems.length > 0}>
								<Section
									title={`제외되는 행 ${count(excludedCount(result()))}개`}
									sub="이 행에는 보내지 않습니다. 고쳐서 보내려면 CSV를 수정해 다시 올리세요."
								>
									<div
										class="panel table-wrap"
										style={{ "max-height": "300px", "overflow-y": "auto" }}
									>
										<table class="table">
											<thead>
												<tr>
													<th class="fit">행</th>
													<th>주소</th>
													<th>이유</th>
												</tr>
											</thead>
											<tbody>
												<For each={result().problems}>
													{(problem) => (
														<tr>
															<td class="fit">{problem.line}</td>
															<td class="mono">{problem.email || "(빈칸)"}</td>
															<td>
																<strong>{PROBLEM[problem.status]}</strong>{" "}
																<span class="muted">{problem.reason}</span>
															</td>
														</tr>
													)}
												</For>
											</tbody>
										</table>
									</div>
								</Section>
							</Show>

							<Section title="보내기 전 점검">
								<Show when={preflight()} fallback={<Skeleton rows={3} />}>
									{(check) => (
										<ul class="checks">
											<Show when={result().role > 0}>
												<li class="warn">
													<Icon name="alert" size={18} />
													<div>
														<strong>공용 메일함 {count(result().role)}개</strong>
														<span class="help">
															info@, sales@ 같은 주소는 반송과 신고가 많은 편입니다.
														</span>
													</div>
												</li>
											</Show>
											<For each={check().items.filter((item) => item.code !== "queue")}>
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
									)}
								</Show>
							</Section>

							<Section title="발송 이름">
								<div class="stack">
									<Field label="기록에 남길 이름" help="받는 사람에게는 보이지 않습니다.">
										{(id) => (
											<Input
												id={id}
												value={draft.name}
												onValue={(value) => setDraft("name", value)}
												placeholder="CSV 발송"
												maxlength={200}
											/>
										)}
									</Field>
									<Switch
										label="없는 도메인 걸러내기"
										help="보내기 전에 받는 도메인마다 메일 서버가 있는지 확인합니다. 명단이 크면 조금 더 걸립니다."
										checked={draft.checkMx}
										onChange={(on) => setDraft("checkMx", on)}
									/>
								</div>
							</Section>
						</div>

						<div class="stack sticky">
							<Show
								when={row()?.preview}
								fallback={
									<Show
										when={analysis.loading()}
										fallback={<Notice tone="bad">보낼 수 있는 행이 없습니다.</Notice>}
									>
										<Skeleton rows={6} />
									</Show>
								}
							>
								{(preview) => (
									<Letter
										from={`${sender()?.name ?? ""} <${sender()?.email ?? ""}>`}
										to={row()?.email ?? ""}
										subject={preview().subject}
										html={preview().html}
										footer={
											<>
												<span>
													{count(at() + 1)} / {count(result().ready)}명
												</span>
												<span>
													<IconButton
														icon="left"
														label="이전 사람"
														disabled={at() === 0}
														onClick={() => setAt(at() - 1)}
													/>
													<IconButton
														icon="right"
														label="다음 사람"
														disabled={at() + 1 >= result().ready}
														onClick={() => setAt(at() + 1)}
													/>
												</span>
											</>
										}
									/>
								)}
							</Show>
							<TestSend
								settings={props.settings}
								row={row()}
								sender={sender()}
								provider={provider()}
							/>
						</div>
					</div>

					<div
						class="stack"
						style={{
							"margin-top": "8px",
							"padding-top": "22px",
							"border-top": "1px solid var(--line)",
						}}
					>
						<Checkbox
							checked={checked()}
							onChange={setChecked}
							disabled={!preflight()?.ok || result().ready === 0}
						>
							열 연결과 미리보기를 확인했습니다. {count(result().ready)}명에게 보내는 것이 맞습니다.
						</Checkbox>
						<Show when={error()}>
							<Notice tone="bad">{error()}</Notice>
						</Show>
						<div class="row between">
							<Button variant="ghost" size="l" icon="left" onClick={props.onBack}>
								발신
							</Button>
							<Button
								variant="primary"
								size="l"
								icon="send"
								disabled={!checked() || !preflight()?.ok}
								busy={launching()}
								onClick={launch}
							>
								{count(result().ready)}명에게 발송
							</Button>
						</div>
					</div>
				</div>
			)}
		</Show>
	);
}
