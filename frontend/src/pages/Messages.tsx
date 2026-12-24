import {
	type Attachment,
	type Connection,
	type MessageStatus,
	type MessageSummary,
	STREAMS,
	type Sender,
} from "@shared/types";
import { useSearchParams } from "@solidjs/router";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { api, query } from "../lib/api";
import { ago, count, fromField, timezone, until } from "../lib/format";
import { MESSAGE_STATUS, STREAM } from "../lib/labels";
import { useQuery } from "../lib/query";
import { MessageDrawer } from "../parts/MessageDrawer";
import { Icon } from "../ui/icons";
import {
	Badge,
	Button,
	Dialog,
	Empty,
	Field,
	IconButton,
	Input,
	LinkButton,
	Notice,
	PageHead,
	Pager,
	Select,
	Skeleton,
	toast,
} from "../ui/kit";

const SIZE = 50;

function readAttachment(file: File): Promise<Attachment> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(new Error(`${file.name}을 읽지 못했습니다`));
		reader.onload = () =>
			resolve({
				filename: file.name,
				contentType: file.type || "application/octet-stream",
				content: String(reader.result).split(",", 2)[1] ?? "",
			});
		reader.readAsDataURL(file);
	});
}

function Compose(props: { open: boolean; onClose: () => void; onSent: () => void }) {
	const senders = useQuery<Sender[]>(() => (props.open ? "/api/senders" : null));
	const [from, setFrom] = createSignal("");
	const [to, setTo] = createSignal("");
	const [subject, setSubject] = createSignal("");
	const [body, setBody] = createSignal("");
	const [later, setLater] = createSignal("");
	const [files, setFiles] = createSignal<Attachment[]>([]);
	const [error, setError] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);
	// One key per composed mail: pressing send twice, or retrying after a lost answer, still makes one mail.
	let key = crypto.randomUUID();
	let picker: HTMLInputElement | undefined;
	const chosen = () => from() || senders.data()?.[0]?.id || "";

	const send = async () => {
		if (busy()) return;
		setBusy(true);
		setError(null);
		try {
			const sent = await api.post<unknown[]>("/api/messages", {
				from: chosen(),
				to: to()
					.split(/[,;\n]+/)
					.map((item) => item.trim())
					.filter(Boolean),
				subject: subject(),
				body: body(),
				stream: "transactional",
				sendAt: fromField(later()) ?? undefined,
				attachments: files().length ? files() : undefined,
				idempotencyKey: key,
			});
			toast(later() ? "예약했습니다" : `${sent.length}명에게 보냅니다`);
			key = crypto.randomUUID();
			setTo("");
			setSubject("");
			setBody("");
			setLater("");
			setFiles([]);
			props.onSent();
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
			title="메일 쓰기"
			side
			footer={
				<Button variant="primary" icon="send" busy={busy()} disabled={!chosen()} onClick={send}>
					{later() ? "예약" : "보내기"}
				</Button>
			}
		>
			<Show
				when={!senders.data() || senders.data()?.length}
				fallback={
					<Empty
						title="보내는 주소가 없습니다"
						action={<LinkButton href="/connections">발송 서비스로</LinkButton>}
					/>
				}
			>
				<div class="stack">
					<Field label="보내는 주소">
						{(id) => (
							<Select id={id} value={chosen()} onValue={setFrom}>
								<For each={senders.data()}>
									{(sender) => (
										<option value={sender.id}>
											{sender.name ? `${sender.name} <${sender.email}>` : sender.email}
										</option>
									)}
								</For>
							</Select>
						)}
					</Field>
					<Field label="받는 사람" help="쉼표로 구분해 여러 명을 적으면 한 명씩 따로 보냅니다.">
						{(id) => (
							<Input id={id} mono value={to()} onValue={setTo} placeholder="hong@company.com" />
						)}
					</Field>
					<Field label="제목">
						{(id) => <Input id={id} value={subject()} onValue={setSubject} />}
					</Field>
					<Field label="본문">
						{(id) => (
							<textarea
								id={id}
								class="textarea"
								value={body()}
								onInput={(e) => setBody(e.currentTarget.value)}
							/>
						)}
					</Field>
					<div class="row">
						<Button size="s" icon="file" onClick={() => picker?.click()}>
							파일 첨부
						</Button>
						<input
							ref={picker}
							type="file"
							multiple
							class="visually-hidden"
							tabindex="-1"
							aria-label="첨부 파일"
							onChange={async (e) => {
								const picked = [...(e.currentTarget.files ?? [])];
								e.currentTarget.value = "";
								try {
									const added = await Promise.all(picked.map(readAttachment));
									setFiles((list) => [...list, ...added]);
								} catch (cause) {
									setError((cause as Error).message);
								}
							}}
						/>
						<For each={files()}>
							{(file) => (
								<span class="tag">
									{file.filename}
									<button
										type="button"
										aria-label={`${file.filename} 빼기`}
										onClick={() => setFiles((list) => list.filter((item) => item !== file))}
									>
										<Icon name="x" size={13} />
									</button>
								</span>
							)}
						</For>
					</div>
					<Field
						label="보낼 시각"
						optional
						help={`비우면 바로 보냅니다. ${timezone()} 기준입니다.`}
					>
						{(id) => <Input id={id} type="datetime-local" value={later()} onValue={setLater} />}
					</Field>
					<Show when={error()}>
						<Notice tone="bad">{error()}</Notice>
					</Show>
				</div>
			</Show>
		</Dialog>
	);
}

export function Messages() {
	const [params, setParams] = useSearchParams<{
		q?: string;
		status?: string;
		stream?: string;
		connection?: string;
		id?: string;
	}>();
	const [offset, setOffset] = createSignal(0);
	const [search, setSearch] = createSignal(params.q ?? "");
	const [composing, setComposing] = createSignal(false);
	const connections = useQuery<Connection[]>(() => "/api/connections");
	const messages = useQuery<{ items: MessageSummary[]; total: number }>(
		() =>
			`/api/messages${query({ q: params.q, status: params.status, stream: params.stream, connection: params.connection, limit: SIZE, offset: offset() })}`,
		["messages"],
	);
	createEffect(
		on(
			() => [params.q, params.status, params.stream, params.connection],
			() => setOffset(0),
			{ defer: true },
		),
	);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const onSearch = (value: string) => {
		setSearch(value);
		clearTimeout(timer);
		timer = setTimeout(() => setParams({ q: value || undefined }, { replace: true }), 250);
	};
	const filtered = () => Boolean(params.q || params.status || params.stream || params.connection);

	return (
		<div>
			<PageHead title="발송 기록" sub="보낸 메일과 대기 중인 메일이 한 통씩 남습니다.">
				<Button variant="primary" icon="pen" onClick={() => setComposing(true)}>
					메일 쓰기
				</Button>
			</PageHead>
			<div class="filters">
				<div class="searchbox">
					<Icon name="search" size={16} />
					<Input
						type="search"
						aria-label="메일 검색"
						placeholder="주소나 제목으로 찾기"
						value={search()}
						onValue={onSearch}
					/>
				</div>
				<Select
					aria-label="상태"
					value={params.status ?? ""}
					onValue={(status) => setParams({ status: status || undefined })}
				>
					<option value="">모든 상태</option>
					<For each={Object.keys(MESSAGE_STATUS) as MessageStatus[]}>
						{(status) => <option value={status}>{MESSAGE_STATUS[status].label}</option>}
					</For>
				</Select>
				<Select
					aria-label="종류"
					value={params.stream ?? ""}
					onValue={(stream) => setParams({ stream: stream || undefined })}
				>
					<option value="">모든 종류</option>
					<For each={STREAMS}>{(stream) => <option value={stream}>{STREAM[stream]}</option>}</For>
				</Select>
				<Show when={(connections.data()?.length ?? 0) > 1}>
					<Select
						aria-label="발송 서비스"
						value={params.connection ?? ""}
						onValue={(connection) => setParams({ connection: connection || undefined })}
					>
						<option value="">모든 서비스</option>
						<For each={connections.data()}>
							{(item) => <option value={item.id}>{item.name}</option>}
						</For>
					</Select>
				</Show>
			</div>
			<Show when={messages.error()}>
				<Notice tone="bad">{messages.error()}</Notice>
			</Show>
			<Show when={messages.data()} fallback={<Skeleton />}>
				{(list) => (
					<div class="panel">
						<Show
							when={list().items.length > 0}
							fallback={
								<Show
									when={filtered()}
									fallback={
										<Empty title="아직 보낸 메일이 없습니다">
											CSV 명단으로 보내거나 메일을 한 통 써 보세요.
										</Empty>
									}
								>
									<Empty
										title="조건에 맞는 메일이 없습니다"
										action={
											<Button
												onClick={() => {
													setSearch("");
													setParams({
														q: undefined,
														status: undefined,
														stream: undefined,
														connection: undefined,
													});
												}}
											>
												조건 지우기
											</Button>
										}
									/>
								</Show>
							}
						>
							<div class="table-wrap">
								<table class="table">
									<thead>
										<tr>
											<th>상태</th>
											<th>받는 사람 · 제목</th>
											<th class="hide-s">서비스</th>
											<th>시각</th>
										</tr>
									</thead>
									<tbody>
										<For each={list().items}>
											{(message) => (
												<tr class="click" onClick={() => setParams({ id: message.id })}>
													<td class="fit">
														<Badge tone={MESSAGE_STATUS[message.status].tone}>
															{MESSAGE_STATUS[message.status].label}
														</Badge>
													</td>
													<td class="clip">
														<button type="button" class="link-btn">
															{message.to}
														</button>
														<span class="second">
															{message.error ?? message.holdReason ?? message.subject}
														</span>
													</td>
													<td class="fit hide-s muted">{message.connectionName ?? "–"}</td>
													<td class="fit muted">
														{message.sentAt
															? ago(message.sentAt)
															: message.status === "queued"
																? until(message.sendAt)
																: ago(message.createdAt)}
													</td>
												</tr>
											)}
										</For>
									</tbody>
								</table>
							</div>
							<Pager total={list().total} offset={offset()} size={SIZE} onChange={setOffset} />
						</Show>
					</div>
				)}
			</Show>
			<p class="help" style={{ "margin-top": "10px" }}>
				<Show when={messages.data()?.total}>전체 {count(messages.data()?.total ?? 0)}통</Show>
			</p>
			<MessageDrawer id={params.id ?? null} onClose={() => setParams({ id: undefined })} />
			<Compose
				open={composing()}
				onClose={() => setComposing(false)}
				onSent={() => void messages.refetch()}
			/>
		</div>
	);
}
