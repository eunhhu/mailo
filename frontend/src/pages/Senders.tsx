import type { Connection, Sender } from "@shared/types";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { api } from "../lib/api";
import { ago, count } from "../lib/format";
import { useQuery } from "../lib/query";
import {
	Badge,
	Button,
	Checkbox,
	Dialog,
	Empty,
	Field,
	Input,
	LinkButton,
	Notice,
	PageHead,
	Section,
	Skeleton,
	Switch,
	confirm,
	useAction,
} from "../ui/kit";

const IMAP: { label: string; host: string }[] = [
	{ label: "Gmail", host: "imap.gmail.com" },
	{ label: "네이버", host: "imap.naver.com" },
	{ label: "다음", host: "imap.daum.net" },
];

function SenderDrawer(props: {
	sender: Sender | "new" | null;
	connections: Connection[];
	onClose: () => void;
	onSaved: () => void;
}) {
	const existing = () => (props.sender && props.sender !== "new" ? props.sender : null);
	const [name, setName] = createSignal("");
	const [email, setEmail] = createSignal("");
	const [replyTo, setReplyTo] = createSignal("");
	const [signature, setSignature] = createSignal("");
	const [limit, setLimit] = createSignal("");
	const [links, setLinks] = createSignal<string[]>([]);
	const [mailbox, setMailbox] = createSignal(false);
	const [host, setHost] = createSignal("");
	const [port, setPort] = createSignal("993");
	const [user, setUser] = createSignal("");
	const [password, setPassword] = createSignal("");
	const [verdict, setVerdict] = createSignal<{ ok: boolean; message: string } | null>(null);
	const [error, setError] = createSignal<string | null>(null);
	const { busy, run } = useAction();

	createEffect(
		on(
			() => props.sender,
			() => {
				const value = existing();
				setName(value?.name ?? "");
				setEmail(value?.email ?? "");
				setReplyTo(value?.replyTo ?? "");
				setSignature(value?.signature ?? "");
				setLimit(value?.dailyLimit ? String(value.dailyLimit) : "");
				setLinks(value?.connectionIds ?? []);
				setMailbox(!!value?.mailbox);
				setHost(value?.mailbox?.host ?? "");
				setPort(String(value?.mailbox?.port ?? 993));
				setUser(value?.mailbox?.user ?? "");
				setPassword("");
				setVerdict(null);
				setError(null);
			},
		),
	);
	const box = () => ({
		host: host().trim(),
		port: Number(port()),
		user: user().trim(),
		password: password(),
	});
	const test = async () => {
		const result = await run("test", () =>
			api.post<{ ok: boolean; message: string }>("/api/senders/mailbox-test", {
				mailbox: box(),
				senderId: existing()?.id,
			}),
		);
		if (result) setVerdict(result);
	};
	const save = async () => {
		setError(null);
		const body = {
			name: name(),
			email: email(),
			replyTo: replyTo().trim() || null,
			signature: signature(),
			dailyLimit: Number(limit()) > 0 ? Number(limit()) : null,
			connectionIds: links(),
			mailbox: mailbox() ? box() : null,
		};
		const current = existing();
		await run("save", async () => {
			try {
				await (current
					? api.put(`/api/senders/${current.id}`, body)
					: api.post("/api/senders", body));
				props.onSaved();
				props.onClose();
			} catch (cause) {
				setError((cause as Error).message);
			}
		});
	};
	return (
		<Dialog
			open={props.sender !== null}
			onClose={props.onClose}
			title={existing()?.email ?? "발신 주소 추가"}
			side
			footer={
				<Button variant="primary" busy={busy() === "save"} onClick={save}>
					저장
				</Button>
			}
		>
			<div class="stack-l">
				<div class="stack">
					<Field label="보내는 이름">
						{(id) => (
							<Input id={id} value={name()} onValue={setName} placeholder="홍길동 (회사명)" />
						)}
					</Field>
					<Field label="보내는 주소">
						{(id) => (
							<Input
								id={id}
								mono
								type="email"
								value={email()}
								onValue={setEmail}
								placeholder="hello@company.com"
							/>
						)}
					</Field>
					<Field label="회신 받을 주소" optional help="비우면 보내는 주소로 답장이 옵니다.">
						{(id) => <Input id={id} mono type="email" value={replyTo()} onValue={setReplyTo} />}
					</Field>
					<Field label="서명" optional help="본문에서 {{sender.signature}}로 넣습니다.">
						{(id) => (
							<textarea
								id={id}
								class="textarea"
								style={{ "min-height": "90px" }}
								value={signature()}
								onInput={(e) => setSignature(e.currentTarget.value)}
							/>
						)}
					</Field>
					<Field
						label="하루 최대"
						optional
						help="콜드 메일이라면 주소 하나당 하루 30~50통이 안전한 편입니다."
					>
						{(id) => (
							<Input
								id={id}
								type="number"
								min="1"
								value={limit()}
								onValue={setLimit}
								placeholder="제한 없음"
							/>
						)}
					</Field>
				</div>
				<div class="stack">
					<div>
						<h3>이 주소를 보낼 서비스</h3>
						<p class="help">하나도 고르지 않으면 모든 서비스에서 쓸 수 있습니다.</p>
					</div>
					<For each={props.connections}>
						{(connection) => (
							<Checkbox
								checked={links().includes(connection.id)}
								onChange={(on) =>
									setLinks((ids) =>
										on ? [...ids, connection.id] : ids.filter((id) => id !== connection.id),
									)
								}
							>
								{connection.name}
							</Checkbox>
						)}
					</For>
				</div>
				<div class="stack">
					<Switch
						label="받은편지함 연결"
						help="IMAP으로 답장과 수신거부 요청을 읽어 옵니다. 메일을 지우거나 읽음 처리하지 않습니다."
						checked={mailbox()}
						onChange={setMailbox}
					/>
					<Show when={mailbox()}>
						<div class="row">
							<For each={IMAP}>
								{(item) => (
									<Button
										size="s"
										variant={host() === item.host ? "primary" : "secondary"}
										onClick={() => {
											setHost(item.host);
											setPort("993");
											if (!user()) setUser(email());
										}}
									>
										{item.label}
									</Button>
								)}
							</For>
						</div>
						<div class="grid-2">
							<Field label="IMAP 서버">
								{(id) => (
									<Input
										id={id}
										mono
										value={host()}
										onValue={setHost}
										placeholder="imap.company.com"
									/>
								)}
							</Field>
							<Field label="포트">
								{(id) => <Input id={id} type="number" value={port()} onValue={setPort} />}
							</Field>
						</div>
						<Field label="사용자 이름">
							{(id) => <Input id={id} mono value={user()} onValue={setUser} autocomplete="off" />}
						</Field>
						<Field label="비밀번호" help="2단계 인증을 쓰면 앱 비밀번호를 넣으세요.">
							{(id) => (
								<Input
									id={id}
									type="password"
									autocomplete="off"
									placeholder={existing()?.mailbox ? "저장됨. 바꿀 때만 입력하세요" : ""}
									value={password()}
									onValue={setPassword}
								/>
							)}
						</Field>
						<div>
							<Button busy={busy() === "test"} disabled={!host() || !user()} onClick={test}>
								연결 확인
							</Button>
						</div>
						<Show when={verdict()}>
							{(result) => <Notice tone={result().ok ? "good" : "bad"}>{result().message}</Notice>}
						</Show>
					</Show>
				</div>
				<Show when={error()}>
					<Notice tone="bad">{error()}</Notice>
				</Show>
			</div>
		</Dialog>
	);
}

function Dns(props: { sender: Sender; busy: boolean; onCheck: () => void }) {
	const rows = () => {
		const dns = props.sender.dns;
		if (!dns) return [];
		return [
			{
				label: "SPF",
				ok: dns.spf.ok,
				value: dns.spf.value,
				fix: "발송 서비스가 알려 준 SPF 레코드를 DNS에 추가하세요. 하위 도메인으로 반송을 받는 서비스라면 없어도 통과합니다.",
			},
			{
				label: "DMARC",
				ok: dns.dmarc.ok,
				value: dns.dmarc.value,
				fix: `_dmarc.${props.sender.email.split("@")[1]} 이름으로 TXT 레코드 “v=DMARC1; p=none”부터 시작하세요.`,
			},
			{
				label: "MX",
				ok: dns.mx.ok,
				value: dns.mx.value,
				fix: "이 도메인으로는 답장을 받을 수 없습니다. 회신 받을 주소를 따로 지정하세요.",
			},
		];
	};
	return (
		<div class="stack">
			<For each={rows()}>
				{(row) => (
					<div class="row" style={{ "align-items": "flex-start", "flex-wrap": "nowrap" }}>
						<span style={{ width: "92px", flex: "none" }}>
							<Badge tone={row.ok ? "good" : "warn"}>{row.label}</Badge>
						</span>
						<span class="help" classList={{ mono: row.ok }} style={{ "overflow-wrap": "anywhere" }}>
							{row.ok ? row.value : row.fix}
						</span>
					</div>
				)}
			</For>
			<div class="row">
				<Button size="s" icon="refresh" busy={props.busy} onClick={props.onCheck}>
					{props.sender.dns ? "다시 확인" : "DNS 확인"}
				</Button>
				<Show when={props.sender.dns}>
					{(dns) => (
						<span class="help">
							{ago(dns().checkedAt)} 확인. DKIM은 발송 서비스의 도메인 상태에서 봅니다.
						</span>
					)}
				</Show>
			</div>
		</div>
	);
}

export function Senders() {
	const senders = useQuery<Sender[]>(() => "/api/senders", ["messages"]);
	const connections = useQuery<Connection[]>(() => "/api/connections");
	const [editing, setEditing] = createSignal<Sender | "new" | null>(null);
	const { busy, run } = useAction();
	const check = async (sender: Sender) => {
		await run(sender.id, () => api.post(`/api/senders/${sender.id}/dns`));
		await senders.refetch();
	};
	const remove = async (sender: Sender) => {
		const ok = await confirm({
			title: `${sender.email}을 삭제할까요?`,
			body: "이 주소로 새 메일을 보낼 수 없게 됩니다. 되돌릴 수 없지만 보낸 기록은 남습니다.",
			action: "삭제",
			danger: true,
		});
		if (!ok) return;
		await run("remove", () => api.del(`/api/senders/${sender.id}`), "삭제했습니다");
		await senders.refetch();
	};
	const via = (sender: Sender) =>
		sender.connectionIds.length === 0
			? "모든 서비스"
			: sender.connectionIds
					.map((id) => connections.data()?.find((item) => item.id === id)?.name)
					.filter(Boolean)
					.join(", ");

	return (
		<div>
			<PageHead title="발신 주소" sub="받는 사람에게 보이는 주소와, 답장을 읽어 올 메일함입니다.">
				<Button variant="primary" icon="plus" onClick={() => setEditing("new")}>
					주소 추가
				</Button>
			</PageHead>
			<Show
				when={senders.data()}
				fallback={senders.error() ? <Notice tone="bad">{senders.error()}</Notice> : <Skeleton />}
			>
				{(list) => (
					<Show
						when={list().length > 0}
						fallback={
							<div class="panel">
								<Empty
									title="발신 주소가 없습니다"
									action={<LinkButton href="/connections">발송 서비스 연결</LinkButton>}
								>
									서비스를 연결하면 인증된 도메인을 골라 주소를 만들 수 있습니다.
								</Empty>
							</div>
						}
					>
						<For each={list()}>
							{(sender) => (
								<Section
									title={sender.name || sender.email}
									sub={
										<>
											<span class="mono">{sender.email}</span> · {via(sender)} · 오늘{" "}
											{count(sender.sentToday)}통
											<Show when={sender.dailyLimit}> / {count(sender.dailyLimit ?? 0)}통</Show>
										</>
									}
									aside={
										<div class="row">
											<Button size="s" icon="pen" onClick={() => setEditing(sender)}>
												수정
											</Button>
											<Button size="s" variant="ghost" icon="trash" onClick={() => remove(sender)}>
												삭제
											</Button>
										</div>
									}
								>
									<div class="stack">
										<Dns
											sender={sender}
											busy={busy() === sender.id}
											onCheck={() => check(sender)}
										/>
										<Show when={sender.mailbox}>
											{(box) => (
												<Badge tone={box().error ? "bad" : "good"}>
													{box().error
														? `받은편지함 오류: ${box().error}`
														: `받은편지함 연결됨${box().lastCheckedAt ? ` · ${ago(box().lastCheckedAt ?? 0)} 확인` : ""}`}
												</Badge>
											)}
										</Show>
									</div>
								</Section>
							)}
						</For>
					</Show>
				)}
			</Show>
			<SenderDrawer
				sender={editing()}
				connections={connections.data() ?? []}
				onClose={() => setEditing(null)}
				onSaved={() => void senders.refetch()}
			/>
		</div>
	);
}
