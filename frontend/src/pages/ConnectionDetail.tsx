import {
	type Connection,
	type MessageDetail,
	type ProviderDomain,
	type ProviderInfo,
	STREAMS,
	type Sender,
	type Settings,
	type Stream,
} from "@shared/types";
import { useNavigate, useParams } from "@solidjs/router";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { api } from "../lib/api";
import { ago, count, until } from "../lib/format";
import { HEALTH, MESSAGE_STATUS, STREAM, STREAM_HELP } from "../lib/labels";
import { useQuery } from "../lib/query";
import { PolicyDialog } from "../parts/PolicyDialog";
import { type FieldValues, ProviderFields, defaults } from "../parts/ProviderFields";
import { SenderForm } from "../parts/SenderForm";
import { ProviderMark } from "../ui/icons";
import {
	Badge,
	Button,
	Copy,
	Dialog,
	Field,
	Input,
	LinkButton,
	Notice,
	PageHead,
	Section,
	Select,
	Skeleton,
	Switch,
	confirm,
	useAction,
} from "../ui/kit";

const DOMAIN_STATUS: Record<string, string> = {
	not_started: "확인 전",
	pending: "확인 중",
	verified: "인증됨",
	partially_verified: "일부 인증됨",
	failed: "실패",
	failure: "실패",
	temporary_failure: "일시 실패",
	partially_failed: "일부 실패",
};

interface PartProps {
	connection: Connection;
	provider: ProviderInfo;
	reload: () => Promise<void>;
}

function Domains(props: PartProps) {
	const domains = useQuery<ProviderDomain[]>(
		() => `/api/connections/${props.connection.id}/domains`,
	);
	const [name, setName] = createSignal("");
	const { busy, run } = useAction();
	const add = async () => {
		const added = await run(
			"add",
			() =>
				api.post<ProviderDomain>(`/api/connections/${props.connection.id}/domains`, {
					name: name().trim(),
				}),
			"도메인을 추가했습니다. DNS 레코드를 등록하세요",
		);
		if (added) {
			setName("");
			await domains.refetch();
		}
	};
	const verify = async (id: string) => {
		await run(
			id,
			() => api.post(`/api/connections/${props.connection.id}/domains/${id}/verify`),
			"확인을 요청했습니다. DNS가 퍼지는 데 몇 분에서 몇 시간이 걸릴 수 있습니다",
		);
		await domains.refetch();
		await api.post(`/api/connections/${props.connection.id}/verify`).catch(() => {});
	};
	return (
		<Section
			title="도메인"
			sub={`${props.provider.label}에서 인증된 도메인으로만 보낼 수 있습니다.`}
			aside={
				<Button size="s" icon="refresh" busy={domains.loading()} onClick={() => domains.refetch()}>
					새로고침
				</Button>
			}
		>
			<Show when={domains.error()}>
				<Notice tone="warn">{domains.error()}</Notice>
			</Show>
			<Show when={!domains.error()}>
				<Show when={domains.data()} fallback={<Skeleton rows={2} />}>
					{(list) => (
						<div class="stack">
							<div>
								<For
									each={list()}
									fallback={
										<p class="sub">등록된 도메인이 없습니다. 메일을 보낼 도메인을 추가하세요.</p>
									}
								>
									{(domain) => (
										<div class="domain">
											<div class="row between">
												<strong class="mono">{domain.name}</strong>
												<div class="row">
													<Badge
														tone={
															domain.verified ? "good" : /fail/.test(domain.status) ? "bad" : "warn"
														}
													>
														{DOMAIN_STATUS[domain.status] ?? domain.status}
													</Badge>
													<Show when={!domain.verified}>
														<Button
															size="s"
															busy={busy() === domain.id}
															onClick={() => verify(domain.id)}
														>
															인증 확인
														</Button>
													</Show>
												</div>
											</div>
											<Show when={!domain.verified && domain.records.length > 0}>
												<p class="help" style={{ "margin-top": "10px" }}>
													도메인을 산 곳의 DNS 설정에 아래 레코드를 그대로 추가한 뒤 ‘인증 확인’을
													누르세요.
												</p>
												<ol class="dns">
													<For each={domain.records}>
														{(record) => (
															<li>
																<div class="row between">
																	<strong>
																		{record.purpose} · {record.type}
																		<Show when={record.priority !== null}>
																			{" "}
																			· 우선순위 {record.priority}
																		</Show>
																	</strong>
																	<Badge
																		tone={
																			record.status === "verified"
																				? "good"
																				: /fail/.test(record.status)
																					? "bad"
																					: "neutral"
																		}
																	>
																		{DOMAIN_STATUS[record.status] ?? record.status}
																	</Badge>
																</div>
																<div class="dns-line">
																	<span>이름</span>
																	<Copy value={record.name} label="이름 복사" />
																</div>
																<div class="dns-line">
																	<span>값</span>
																	<Copy value={record.value} label="값 복사" />
																</div>
															</li>
														)}
													</For>
												</ol>
											</Show>
										</div>
									)}
								</For>
							</div>
							<form
								class="row"
								onSubmit={(e) => {
									e.preventDefault();
									void add();
								}}
							>
								<div style={{ flex: "1 1 240px", "max-width": "340px" }}>
									<Input
										mono
										aria-label="추가할 도메인"
										placeholder="mail.company.com"
										value={name()}
										onValue={setName}
										required
									/>
								</div>
								<Button type="submit" icon="plus" busy={busy() === "add"}>
									도메인 추가
								</Button>
							</form>
						</div>
					)}
				</Show>
			</Show>
		</Section>
	);
}

function SenderList(props: PartProps & { senders: Sender[]; reloadSenders: () => Promise<void> }) {
	const [editing, setEditing] = createSignal<Sender | "new" | null>(null);
	const saved = async () => {
		setEditing(null);
		await props.reloadSenders();
	};
	return (
		<Section
			title="보내는 주소"
			sub="받는 사람에게 보이는 이름과 주소입니다."
			aside={
				<Show when={editing() === null && props.senders.length > 0}>
					<Button size="s" icon="plus" onClick={() => setEditing("new")}>
						주소 추가
					</Button>
				</Show>
			}
		>
			<div class="stack">
				<Show when={props.senders.length > 0}>
					<div class="panel">
						<For each={props.senders}>
							{(sender) => (
								<Show
									when={editing() === sender}
									fallback={
										<div class="conn" style={{ "grid-template-columns": "minmax(0, 1fr) auto" }}>
											<div>
												<strong>{sender.name || sender.email}</strong>
												<p class="help mono">{sender.email}</p>
											</div>
											<Button
												size="s"
												variant="ghost"
												icon="pen"
												onClick={() => setEditing(sender)}
											>
												수정
											</Button>
										</div>
									}
								>
									<div class="pad">
										<SenderForm
											connection={props.connection}
											provider={props.provider}
											sender={sender}
											onSaved={saved}
											onCancel={() => setEditing(null)}
										/>
									</div>
								</Show>
							)}
						</For>
					</div>
				</Show>
				<Show when={editing() === "new" || props.senders.length === 0}>
					<div class="panel pad">
						<SenderForm
							connection={props.connection}
							provider={props.provider}
							submitLabel="주소 추가"
							onSaved={saved}
							onCancel={props.senders.length > 0 ? () => setEditing(null) : undefined}
						/>
					</div>
				</Show>
			</div>
		</Section>
	);
}

function TestMail(props: PartProps & { senders: Sender[] }) {
	const [senderId, setSenderId] = createSignal("");
	const [to, setTo] = createSignal("");
	const [messageId, setMessageId] = createSignal<string | null>(null);
	const { busy, run } = useAction();
	const message = useQuery<MessageDetail>(
		() => (messageId() ? `/api/messages/${messageId()}` : null),
		["messages"],
	);
	const chosen = () => senderId() || props.senders[0]?.id || "";
	const send = async () => {
		const sent = await run("test", () =>
			api.post<MessageDetail>(`/api/connections/${props.connection.id}/test-mail`, {
				senderId: chosen(),
				to: to().trim(),
			}),
		);
		if (sent) {
			message.mutate(sent);
			setMessageId(sent.id);
		}
	};
	return (
		<Section title="시험 메일" sub="이 연결로 한 통을 실제로 보내 봅니다.">
			<Show
				when={props.senders.length > 0}
				fallback={<p class="sub">보내는 주소를 먼저 추가하세요.</p>}
			>
				<form
					class="stack"
					onSubmit={(e) => {
						e.preventDefault();
						void send();
					}}
				>
					<div class="grid-2">
						<Field label="보내는 주소">
							{(id) => (
								<Select id={id} value={chosen()} onValue={setSenderId}>
									<For each={props.senders}>
										{(sender) => <option value={sender.id}>{sender.email}</option>}
									</For>
								</Select>
							)}
						</Field>
						<Field label="받는 주소">
							{(id) => (
								<Input
									id={id}
									mono
									type="email"
									value={to()}
									onValue={setTo}
									placeholder="me@company.com"
									required
								/>
							)}
						</Field>
					</div>
					<Show when={props.provider.testRecipients}>
						{(list) => (
							<div class="row">
								<span class="help">{props.provider.label} 시험용 주소</span>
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
					<div class="row">
						<Button type="submit" icon="send" busy={busy() !== null}>
							시험 메일 보내기
						</Button>
						<Show when={message.data()}>
							{(item) => (
								<span class="row" role="status">
									<Badge tone={MESSAGE_STATUS[item().status].tone}>
										{MESSAGE_STATUS[item().status].label}
									</Badge>
									<span class="help">{item().error ?? item().holdReason ?? item().to}</span>
								</span>
							)}
						</Show>
					</div>
				</form>
			</Show>
		</Section>
	);
}

function Webhook(props: PartProps) {
	const settings = useQuery<Settings>(() => "/api/settings");
	const reachable = () => settings.data()?.publicUrl.startsWith("https://") ?? false;
	const hook = () => props.provider.webhook;
	const field = () => hook().field;
	const stored = () => {
		const key = field()?.key;
		return key ? props.connection.secretsSet.includes(key) : true;
	};
	const [secret, setSecret] = createSignal("");
	const [token, setToken] = createSignal<string | null>(null);
	const { busy, run } = useAction();
	const install = async () => {
		await run(
			"install",
			() => api.post(`/api/connections/${props.connection.id}/webhook`),
			"웹훅을 등록했습니다",
		);
		await props.reload();
	};
	const saveSecret = async () => {
		const key = field()?.key;
		if (!key) return;
		await run(
			"secret",
			() =>
				api.patch(`/api/connections/${props.connection.id}`, {
					values: { [key]: secret().trim() },
				}),
			"저장했습니다",
		);
		setSecret("");
		await props.reload();
	};
	const reveal = async () => {
		const result = await run("token", () =>
			api.get<{ token: string }>(`/api/connections/${props.connection.id}/hook-token`),
		);
		if (result) setToken(result.token);
	};
	return (
		<Section
			title="전달·반송 알림"
			sub={`${hook().events.join(", ")} 결과를 받아 기록하고, 반송된 주소에는 다시 보내지 않습니다.`}
			aside={
				<Badge tone={props.connection.lastEventAt ? "good" : "neutral"}>
					{props.connection.lastEventAt
						? `마지막 알림 ${ago(props.connection.lastEventAt)}`
						: "받은 알림 없음"}
				</Badge>
			}
		>
			<div class="stack">
				<Show when={settings.data() && !reachable()}>
					<Notice
						tone="neutral"
						title="공개 주소가 필요합니다"
						action={
							<LinkButton href="/settings" size="s">
								설정에서 등록
							</LinkButton>
						}
					>
						발송은 지금도 됩니다. 다만 알림을 받으려면 {props.provider.label}가 이 서버에 접속할 수
						있는 https 주소가 있어야 합니다.
					</Notice>
				</Show>
				<Show when={reachable()}>
					<Show when={hook().auto}>
						<div class="row">
							<Button
								variant={stored() ? "secondary" : "primary"}
								busy={busy() === "install"}
								onClick={install}
							>
								{stored() ? "웹훅 다시 등록" : "웹훅 자동 등록"}
							</Button>
							<span class="help">
								{stored()
									? "서명 키가 저장되어 있습니다."
									: `${props.provider.label}에 주소를 등록하고 서명 키까지 저장합니다.`}
							</span>
						</div>
					</Show>
					<details open={!hook().auto && !stored()}>
						<summary class="help">직접 등록하기</summary>
						<div class="stack" style={{ "margin-top": "14px" }}>
							<ol class="guide">
								<For each={hook().steps}>{(step) => <li>{step}</li>}</For>
							</ol>
							<Copy value={props.connection.hookUrl} label="웹훅 주소 복사" />
							<Show when={props.connection.hookUser}>
								<div class="stack-s">
									<span class="help">아이디</span>
									<Copy value={props.connection.hookUser ?? ""} label="아이디 복사" />
								</div>
							</Show>
							<Show when={hook().mode === "basic" || hook().mode === "bearer"}>
								<Show
									when={token()}
									fallback={
										<div>
											<Button size="s" busy={busy() === "token"} onClick={reveal}>
												{hook().mode === "basic" ? "비밀번호 보기" : "토큰 보기"}
											</Button>
										</div>
									}
								>
									{(value) => <Copy value={value()} label="복사" />}
								</Show>
							</Show>
							<Show when={hook().snippet}>
								{(snippet) => <pre class="snippet">{snippet()}</pre>}
							</Show>
							<Show when={field()}>
								{(item) => (
									<form
										class="row"
										style={{ "align-items": "flex-end" }}
										onSubmit={(e) => {
											e.preventDefault();
											void saveSecret();
										}}
									>
										<div style={{ flex: "1 1 260px" }}>
											<Field label={item().label} help={item().help}>
												{(id) => (
													<Input
														id={id}
														mono
														type="password"
														autocomplete="off"
														placeholder={
															stored() ? "저장됨. 바꿀 때만 입력하세요" : item().placeholder
														}
														value={secret()}
														onValue={setSecret}
														required
													/>
												)}
											</Field>
										</div>
										<Button type="submit" busy={busy() === "secret"}>
											저장
										</Button>
									</form>
								)}
							</Show>
						</div>
					</details>
				</Show>
			</div>
		</Section>
	);
}

function Limits(props: PartProps) {
	const [rate, setRate] = createSignal(String(props.connection.ratePerSec));
	const [limit, setLimit] = createSignal(
		props.connection.dailyLimit === null ? "" : String(props.connection.dailyLimit),
	);
	const [warmup, setWarmup] = createSignal(!!props.connection.warmup?.enabled);
	const [start, setStart] = createSignal(String(props.connection.warmup?.startPerDay ?? 50));
	const [growth, setGrowth] = createSignal(String(props.connection.warmup?.growth ?? 30));
	const { busy, run } = useAction();
	const perMinute = () => Number(rate()) * props.provider.batchSize * 60;
	const save = async () => {
		await run(
			"limits",
			() =>
				api.patch(`/api/connections/${props.connection.id}`, {
					ratePerSec: Number(rate()),
					dailyLimit: limit().trim() === "" ? null : Number(limit()),
					warmup: warmup()
						? { enabled: true, startPerDay: Number(start()), growth: Number(growth()) }
						: null,
				}),
			"저장했습니다",
		);
		await props.reload();
	};
	return (
		<Section title="속도와 한도" sub="한도에 닿으면 멈추지 않고 대기했다가 이어서 보냅니다.">
			<form
				class="stack"
				onSubmit={(e) => {
					e.preventDefault();
					void save();
				}}
			>
				<div class="grid-2">
					<Field
						label="초당 요청 수"
						help={
							props.provider.batchSize > 1
								? `요청 하나에 ${props.provider.batchSize}통까지 담습니다. 이 속도면 1분에 최대 ${count(Math.round(perMinute() || 0))}통입니다.`
								: undefined
						}
					>
						{(id) => (
							<Input
								id={id}
								type="number"
								min="0.01"
								max="1000"
								step="any"
								value={rate()}
								onValue={setRate}
								required
							/>
						)}
					</Field>
					<Field label="하루 최대" optional help="비우면 제한하지 않습니다.">
						{(id) => (
							<Input
								id={id}
								type="number"
								min="0"
								step="1"
								value={limit()}
								onValue={setLimit}
								placeholder="제한 없음"
							/>
						)}
					</Field>
				</div>
				<Switch
					label="워밍업"
					help="새 도메인은 적은 양부터 매일 늘려야 스팸으로 분류될 가능성이 낮습니다."
					checked={warmup()}
					onChange={setWarmup}
				/>
				<Show when={warmup()}>
					<div class="grid-2">
						<Field label="첫날 발송량">
							{(id) => (
								<Input
									id={id}
									type="number"
									min="1"
									step="1"
									value={start()}
									onValue={setStart}
									required
								/>
							)}
						</Field>
						<Field label="하루 증가율 (%)">
							{(id) => (
								<Input
									id={id}
									type="number"
									min="0"
									max="500"
									step="1"
									value={growth()}
									onValue={setGrowth}
									required
								/>
							)}
						</Field>
					</div>
				</Show>
				<div>
					<Button type="submit" busy={busy() !== null}>
						저장
					</Button>
				</div>
			</form>
		</Section>
	);
}

function Streams(props: PartProps) {
	const [asking, setAsking] = createSignal<Stream | null>(null);
	const { busy, run } = useAction();
	const restricted = (stream: Stream) =>
		!props.connection.policyAcceptedAt &&
		((stream === "cold" && props.provider.policy.cold !== "own") ||
			(stream === "marketing" && !!props.provider.policy.transactionalOnly));
	const toggle = async (stream: Stream, on: boolean) => {
		if (on && restricted(stream)) return setAsking(stream);
		const streams = on
			? [...props.connection.streams, stream]
			: props.connection.streams.filter((item) => item !== stream);
		await run(
			"streams",
			() => api.patch(`/api/connections/${props.connection.id}`, { streams }),
			"저장했습니다",
		);
		await props.reload();
	};
	return (
		<Section title="보낼 수 있는 메일" sub={props.provider.policy.note}>
			<div class="stack">
				<For each={STREAMS}>
					{(stream) => (
						<Switch
							label={STREAM[stream]}
							help={STREAM_HELP[stream]}
							disabled={busy() !== null}
							checked={props.connection.streams.includes(stream)}
							onChange={(on) => toggle(stream, on)}
						/>
					)}
				</For>
			</div>
			<PolicyDialog
				stream={asking()}
				connection={props.connection}
				provider={props.provider}
				onClose={() => {
					setAsking(null);
					void props.reload();
				}}
				onEnabled={() => {
					setAsking(null);
					void props.reload();
				}}
			/>
		</Section>
	);
}

function Credentials(props: PartProps & { open: boolean; onClose: () => void }) {
	const [values, setValues] = createStore<FieldValues>({});
	const [name, setName] = createSignal(props.connection.name);
	const [error, setError] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);
	createEffect(
		on(
			() => props.open,
			(open) => {
				if (!open) return;
				setValues(reconcile({ ...defaults(props.provider.fields), ...props.connection.config }));
				setName(props.connection.name);
				setError(null);
			},
		),
	);
	const save = async () => {
		if (busy()) return;
		setBusy(true);
		setError(null);
		try {
			const verdict = await api.post<{ ok: boolean; message: string }>("/api/connections/test", {
				provider: props.connection.provider,
				values: { ...values },
				id: props.connection.id,
			});
			if (!verdict.ok) throw new Error(verdict.message);
			await api.patch(`/api/connections/${props.connection.id}`, {
				name: name().trim(),
				values: { ...values },
			});
			await api.post(`/api/connections/${props.connection.id}/verify`);
			await props.reload();
			props.onClose();
		} catch (cause) {
			setError((cause as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog
			open={props.open}
			onClose={props.onClose}
			title="연결 정보 수정"
			footer={
				<>
					<Button onClick={props.onClose}>취소</Button>
					<Button variant="primary" busy={busy()} onClick={save}>
						확인하고 저장
					</Button>
				</>
			}
		>
			<div class="stack">
				<Field label="연결 이름">
					{(id) => <Input id={id} value={name()} onValue={setName} />}
				</Field>
				<ProviderFields
					fields={props.provider.fields}
					values={values}
					stored={props.connection.secretsSet}
					onChange={(key, value) => setValues(key, value)}
				/>
				<Show when={error()}>
					<Notice tone="bad">{error()}</Notice>
				</Show>
			</div>
		</Dialog>
	);
}

export function ConnectionDetail() {
	const params = useParams();
	const navigate = useNavigate();
	const connections = useQuery<Connection[]>(() => "/api/connections", ["connections", "messages"]);
	const providers = useQuery<ProviderInfo[]>(() => "/api/providers");
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const connection = () => connections.data()?.find((item) => item.id === params.id);
	const provider = () => providers.data()?.find((item) => item.id === connection()?.provider);
	const mine = () =>
		senders
			.data()
			?.filter(
				(sender) =>
					sender.connectionIds.length === 0 || sender.connectionIds.includes(params.id ?? ""),
			) ?? [];
	const ready = () => {
		const c = connection();
		const p = provider();
		return c && p && senders.data() ? { connection: c, provider: p } : null;
	};
	const [editing, setEditing] = createSignal(false);
	const { busy, run } = useAction();
	const reload = () => connections.refetch();

	const remove = async () => {
		const item = connection();
		if (!item) return;
		const ok = await confirm({
			title: `${item.name} 연결을 삭제할까요?`,
			body: "저장된 키를 지웁니다. 되돌릴 수 없습니다. 이미 보낸 기록은 남습니다.",
			action: "연결 삭제",
			danger: true,
		});
		if (
			ok &&
			(await run("remove", () => api.del(`/api/connections/${item.id}`), "연결을 삭제했습니다"))
		)
			navigate("/connections");
	};

	return (
		<Show
			when={ready()}
			fallback={
				<Show
					when={connections.data() && !connection()}
					fallback={
						connections.error() ? (
							<Notice tone="bad">{connections.error()}</Notice>
						) : (
							<Skeleton rows={6} />
						)
					}
				>
					<PageHead title="없는 연결입니다" back={{ href: "/connections", label: "발송 서비스" }} />
				</Show>
			}
		>
			{(item) => {
				const shared = {
					get connection() {
						return item().connection;
					},
					get provider() {
						return item().provider;
					},
					reload,
				};
				return (
					<div>
						<PageHead
							title={item().connection.name}
							back={{ href: "/connections", label: "발송 서비스" }}
						>
							<Button
								busy={busy() === "toggle"}
								icon={item().connection.enabled ? "pause" : "play"}
								onClick={() =>
									run("toggle", () =>
										api
											.patch(`/api/connections/${item().connection.id}`, {
												enabled: !item().connection.enabled,
											})
											.then(reload),
									)
								}
							>
								{item().connection.enabled ? "끄기" : "켜기"}
							</Button>
							<Show when={mine().length > 0}>
								<LinkButton href="/send" variant="primary" icon="send">
									CSV로 발송
								</LinkButton>
							</Show>
						</PageHead>
						<div class="aside-layout">
							<div>
								<Show when={item().connection.lastError && item().connection.health !== "healthy"}>
									<div class="section">
										<Notice
											tone="bad"
											title={item().connection.lastError ?? ""}
											action={
												<Button
													size="s"
													busy={busy() === "verify"}
													onClick={() =>
														run(
															"verify",
															() =>
																api
																	.post(`/api/connections/${item().connection.id}/verify`)
																	.then(reload),
															"다시 확인했습니다",
														)
													}
												>
													다시 확인
												</Button>
											}
										>
											<Show when={item().connection.cooldownUntil}>
												{(at) => <>{until(at())}에 다시 시도합니다.</>}
											</Show>
										</Notice>
									</div>
								</Show>
								<Show when={item().provider.managesDomains}>
									<Domains {...shared} />
								</Show>
								<SenderList {...shared} senders={mine()} reloadSenders={senders.refetch} />
								<TestMail {...shared} senders={mine()} />
								<Show when={item().provider.webhook.mode !== "none"}>
									<Webhook {...shared} />
								</Show>
								<Limits {...shared} />
								<Streams {...shared} />
								<Section title="연결 정보">
									<div class="row">
										<Button icon="pen" onClick={() => setEditing(true)}>
											{item().provider.fields.length > 0 ? "키 또는 이름 바꾸기" : "이름 바꾸기"}
										</Button>
										<Button
											variant="ghost"
											icon="trash"
											busy={busy() === "remove"}
											onClick={remove}
										>
											연결 삭제
										</Button>
									</div>
								</Section>
								<Credentials {...shared} open={editing()} onClose={() => setEditing(false)} />
							</div>
							<aside class="panel pad sticky">
								<dl class="facts">
									<div class="row">
										<ProviderMark id={item().provider.id} size={28} />
										<strong>{item().provider.label}</strong>
									</div>
									<div>
										<dt>상태</dt>
										<dd>
											<Badge tone={HEALTH[item().connection.health].tone}>
												{HEALTH[item().connection.health].label}
											</Badge>
										</dd>
									</div>
									<div>
										<dt>오늘 보낸 메일</dt>
										<dd>
											{count(item().connection.sentToday)}통
											<Show when={item().connection.effectiveDailyLimit !== null}>
												{" "}
												/ 한도 {count(item().connection.effectiveDailyLimit ?? 0)}통
											</Show>
										</dd>
									</div>
									<div>
										<dt>속도</dt>
										<dd>
											초당 {item().connection.ratePerSec}회 요청
											<Show when={item().provider.batchSize > 1}>
												, 요청당 {item().provider.batchSize}통
											</Show>
										</dd>
									</div>
									<Show when={item().connection.lastOkAt}>
										{(at) => (
											<div>
												<dt>마지막 발송</dt>
												<dd>{ago(at())}</dd>
											</div>
										)}
									</Show>
									<Show when={item().provider.docsUrl}>
										<div>
											<a href={item().provider.docsUrl} target="_blank" rel="noreferrer">
												{item().provider.label} 문서
											</a>
										</div>
									</Show>
								</dl>
							</aside>
						</div>
					</div>
				);
			}}
		</Show>
	);
}
