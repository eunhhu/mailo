import type { ApiKey, Sender, Settings } from "@shared/types";
import { For, Show, createSignal } from "solid-js";
import { api } from "../lib/api";
import { ago } from "../lib/format";
import { useQuery } from "../lib/query";
import {
	Button,
	Copy,
	Dialog,
	Empty,
	Field,
	IconButton,
	Input,
	Notice,
	PageHead,
	Section,
	Skeleton,
	confirm,
	useAction,
} from "../ui/kit";

const LANGS = ["curl", "TypeScript", "Python"] as const;

export function Developers() {
	const keys = useQuery<ApiKey[]>(() => "/api/api-keys");
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const settings = useQuery<Settings>(() => "/api/settings");
	const [creating, setCreating] = createSignal(false);
	const [name, setName] = createSignal("");
	const [secret, setSecret] = createSignal<string | null>(null);
	const [lang, setLang] = createSignal<(typeof LANGS)[number]>("curl");
	const { busy, run } = useAction();
	const base = () => settings.data()?.publicUrl || window.location.origin;
	const from = () => senders.data()?.[0]?.email ?? "hello@company.com";

	const close = () => {
		setCreating(false);
		setSecret(null);
		setName("");
	};
	const create = async () => {
		const made = await run("create", () =>
			api.post<{ key: string }>("/api/api-keys", { name: name() }),
		);
		if (!made) return;
		setSecret(made.key);
		await keys.refetch();
	};
	const remove = async (key: ApiKey) => {
		const ok = await confirm({
			title: `‘${key.name}’ 키를 삭제할까요?`,
			body: "이 키를 쓰는 서비스는 바로 발송이 막힙니다. 되돌릴 수 없습니다.",
			action: "키 삭제",
			danger: true,
		});
		if (!ok) return;
		await run("remove", () => api.del(`/api/api-keys/${key.id}`), "삭제했습니다");
		await keys.refetch();
	};

	const snippet = () => {
		if (lang() === "curl") {
			return `curl ${base()}/v1/messages \\
  -H "Authorization: Bearer $MAILO_API_KEY" \\
  -H "Idempotency-Key: order-1042" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "${from()}",
    "to": "user@example.com",
    "subject": "{{name}}님, 주문이 접수되었습니다",
    "text": "주문 번호는 {{order}}입니다.",
    "variables": { "name": "홍길동", "order": "1042" }
  }'`;
		}
		if (lang() === "TypeScript") {
			return `const res = await fetch("${base()}/v1/messages", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MAILO_API_KEY}\`,
    "Idempotency-Key": "order-1042",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    from: "${from()}",
    to: "user@example.com",
    subject: "{{name}}님, 주문이 접수되었습니다",
    text: "주문 번호는 {{order}}입니다.",
    variables: { name: "홍길동", order: "1042" },
  }),
});
const { messages } = await res.json(); // [{ id, to, status: "queued" }]`;
		}
		return `import os, requests

res = requests.post(
    "${base()}/v1/messages",
    headers={
        "Authorization": f"Bearer {os.environ['MAILO_API_KEY']}",
        "Idempotency-Key": "order-1042",
    },
    json={
        "from": "${from()}",
        "to": "user@example.com",
        "subject": "{{name}}님, 주문이 접수되었습니다",
        "text": "주문 번호는 {{order}}입니다.",
        "variables": {"name": "홍길동", "order": "1042"},
    },
)
print(res.json()["messages"])`;
	};
	const ENDPOINTS = [
		[
			"POST",
			"/v1/messages",
			"메일 보내기. html, text, template_id, tags, reply_to, send_at, attachments를 받습니다.",
		],
		["GET", "/v1/messages/:id", "상태와 전달·반송 이벤트 조회"],
		["POST", "/v1/contacts", "연락처 추가 또는 갱신"],
		["POST", "/v1/suppressions", "보내지 않을 주소 추가"],
		["POST", "/v1/inbound", "다른 시스템이 받은 답장 전달"],
	];

	return (
		<div>
			<PageHead
				title="개발자"
				sub="서비스 코드에서 이 서버로 요청하면 연결된 발송 서비스로 나갑니다. 서비스를 바꿔도 코드는 그대로입니다."
			>
				<Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
					API 키 만들기
				</Button>
			</PageHead>
			<Section title="API 키">
				<Show
					when={keys.data()}
					fallback={
						keys.error() ? <Notice tone="bad">{keys.error()}</Notice> : <Skeleton rows={2} />
					}
				>
					{(list) => (
						<div class="panel">
							<Show when={list().length > 0} fallback={<Empty title="만든 키가 없습니다" />}>
								<table class="table">
									<tbody>
										<For each={list()}>
											{(key) => (
												<tr>
													<td>
														<strong>{key.name}</strong>
														<span class="second mono">{key.prefix}…</span>
													</td>
													<td class="fit muted">
														{key.lastUsedAt ? `${ago(key.lastUsedAt)} 사용` : "사용 안 함"}
													</td>
													<td class="fit">
														<IconButton
															icon="trash"
															label={`${key.name} 키 삭제`}
															onClick={() => remove(key)}
														/>
													</td>
												</tr>
											)}
										</For>
									</tbody>
								</table>
							</Show>
						</div>
					)}
				</Show>
			</Section>
			<Section
				title="메일 보내기"
				sub="같은 Idempotency-Key로 다시 요청하면 메일을 새로 만들지 않고 처음 결과를 돌려줍니다."
			>
				<div class="tabs" role="tablist">
					<For each={LANGS}>
						{(item) => (
							<button
								type="button"
								role="tab"
								aria-selected={lang() === item}
								onClick={() => setLang(item)}
							>
								{item}
							</button>
						)}
					</For>
				</div>
				<pre class="snippet">{snippet()}</pre>
			</Section>
			<Section title="엔드포인트">
				<div class="panel table-wrap">
					<table class="table">
						<tbody>
							<For each={ENDPOINTS}>
								{([method, path, text]) => (
									<tr>
										<td class="fit mono">{method}</td>
										<td class="fit mono">{path}</td>
										<td>{text}</td>
									</tr>
								)}
							</For>
						</tbody>
					</table>
				</div>
			</Section>
			<Dialog
				open={creating()}
				onClose={close}
				title={secret() ? "키를 복사해 두세요" : "API 키 만들기"}
				footer={
					<Show
						when={secret()}
						fallback={
							<Button
								variant="primary"
								busy={busy() === "create"}
								disabled={!name().trim()}
								onClick={create}
							>
								만들기
							</Button>
						}
					>
						<Button variant="primary" onClick={close}>
							복사했습니다
						</Button>
					</Show>
				}
			>
				<Show
					when={secret()}
					fallback={
						<Field label="이름" help="어디에서 쓰는 키인지 알아볼 수 있게 적으세요.">
							{(id) => <Input id={id} value={name()} onValue={setName} placeholder="쇼핑몰 서버" />}
						</Field>
					}
				>
					{(key) => (
						<div class="stack">
							<Copy value={key()} label="API 키 복사" />
							<p class="sub">이 창을 닫으면 다시 볼 수 없습니다. 잃어버리면 새로 만드세요.</p>
						</div>
					)}
				</Show>
			</Dialog>
		</div>
	);
}
