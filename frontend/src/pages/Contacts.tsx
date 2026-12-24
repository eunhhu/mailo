import { type CsvLayout, inspectCsv } from "@shared/csv";
import {
	type Contact,
	type ImportResult,
	type MessageSummary,
	RECIPIENT_PROVIDERS,
} from "@shared/types";
import { useNavigate, useSearchParams } from "@solidjs/router";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { api, query } from "../lib/api";
import { ago, count } from "../lib/format";
import { CONTACT_STATUS, MESSAGE_STATUS } from "../lib/labels";
import { useQuery } from "../lib/query";
import { CONTACT_FIELDS, MappingTable, customKey, remap } from "../parts/MappingTable";
import { TagInput } from "../parts/TagInput";
import { Icon } from "../ui/icons";
import {
	Badge,
	Button,
	Checkbox,
	Dialog,
	Empty,
	Field,
	IconButton,
	Input,
	Notice,
	PageHead,
	Pager,
	Select,
	Skeleton,
	Switch,
	confirm,
	toast,
	useAction,
} from "../ui/kit";
import { clearList, loadCsv, readText } from "./send/state";

interface Meta {
	tags: { tag: string; count: number }[];
	attrs: string[];
}
const SIZE = 50;
const FIELDS = [...CONTACT_FIELDS, { value: "tags", label: "태그 (쉼표로 구분)" }];
const fullName = (contact: Contact) =>
	[contact.lastName, contact.firstName]
		.filter(Boolean)
		.join(/[가-힣]/.test(contact.lastName + contact.firstName) ? "" : " ");

function ImportDialog(props: {
	open: boolean;
	meta: Meta | undefined;
	onClose: () => void;
	onDone: () => void;
}) {
	const [text, setText] = createSignal("");
	const [layout, setLayout] = createSignal<CsvLayout | null>(null);
	const [tags, setTags] = createSignal<string[]>([]);
	const [checkMx, setCheckMx] = createSignal(true);
	const [result, setResult] = createSignal<ImportResult | null>(null);
	const [error, setError] = createSignal<string | null>(null);
	const { busy, run } = useAction();
	let picker: HTMLInputElement | undefined;
	createEffect(() => {
		if (!props.open) return;
		setText("");
		setLayout(null);
		setTags([]);
		setResult(null);
		setError(null);
	});
	const load = async (file: File | undefined) => {
		if (!file) return;
		setError(null);
		try {
			const csv = await readText(file);
			const found = inspectCsv(csv);
			if (found.rows.length === 0) throw new Error("행이 없습니다");
			setText(csv);
			// Copy columns mean nothing outside a send.
			setLayout({
				...found,
				mapping: found.mapping.map((field, i) =>
					field.startsWith("_") ? customKey(found.headers[i], i, found.hasHeader) : field,
				),
			});
		} catch (cause) {
			setError((cause as Error).message);
		}
	};
	const start = async () => {
		const current = layout();
		if (!current) return;
		const done = await run("import", () =>
			api.post<ImportResult>("/api/contacts/import", {
				csv: text(),
				mapping: current.mapping,
				hasHeader: current.hasHeader,
				tags: tags(),
				checkMx: checkMx(),
			}),
		);
		if (done) {
			setResult(done);
			props.onDone();
		}
	};
	return (
		<Dialog
			open={props.open}
			onClose={props.onClose}
			title="연락처 가져오기"
			wide
			footer={
				<Show
					when={!result()}
					fallback={
						<Button variant="primary" onClick={props.onClose}>
							닫기
						</Button>
					}
				>
					<Button onClick={props.onClose}>취소</Button>
					<Button
						variant="primary"
						busy={busy() !== null}
						disabled={!layout()?.mapping.includes("email")}
						onClick={start}
					>
						가져오기
					</Button>
				</Show>
			}
		>
			<Show
				when={!result()}
				fallback={
					<div class="stack">
						<Notice
							tone="good"
							title={`새로 ${count(result()?.created ?? 0)}명, 갱신 ${count(result()?.updated ?? 0)}명`}
						>
							<Show when={result()?.duplicates}>
								파일 안에서 겹친 {count(result()?.duplicates ?? 0)}행은 한 번만 넣었습니다.{" "}
							</Show>
							<Show when={result()?.suppressed}>
								수신거부·반송 이력이 있는 {count(result()?.suppressed ?? 0)}명에게는 발송되지
								않습니다.{" "}
							</Show>
							<Show when={result()?.noMx}>
								메일 서버가 없는 도메인 {count(result()?.noMx ?? 0)}명은 제외됩니다.
							</Show>
						</Notice>
						<Show when={result()?.invalidCount}>
							<Notice tone="warn" title={`읽지 못한 행 ${count(result()?.invalidCount ?? 0)}개`}>
								<For each={result()?.invalid.slice(0, 20)}>
									{(row) => (
										<div>
											{row.row}행 {row.value || "(빈칸)"}: {row.reason}
										</div>
									)}
								</For>
							</Notice>
						</Show>
					</div>
				}
			>
				<div class="stack">
					<Show
						when={layout()}
						fallback={
							<div
								class="drop"
								onDragOver={(e) => e.preventDefault()}
								onDrop={(e) => {
									e.preventDefault();
									void load(e.dataTransfer?.files[0]);
								}}
							>
								<Icon name="upload" size={28} />
								<p class="sub">CSV 파일을 놓거나 고르세요. 발송은 되지 않고 연락처만 저장합니다.</p>
								<Button onClick={() => picker?.click()}>파일 고르기</Button>
								<input
									ref={picker}
									type="file"
									accept=".csv,.tsv,.txt,text/csv"
									class="visually-hidden"
									tabindex="-1"
									aria-label="연락처 CSV"
									onChange={(e) => load(e.currentTarget.files?.[0])}
								/>
							</div>
						}
					>
						{(current) => (
							<>
								<MappingTable
									headers={current().headers}
									mapping={current().mapping}
									hasHeader={current().hasHeader}
									fields={FIELDS}
									samples={(i) =>
										current()
											.rows.map((row) => row[i])
											.filter(Boolean)
											.slice(0, 3)
									}
									onMap={(i, field) =>
										setLayout({
											...current(),
											mapping: remap(
												current().mapping,
												current().headers,
												i,
												field,
												current().hasHeader,
											),
										})
									}
								/>
								<Field label="붙일 태그" optional help="캠페인 대상을 고를 때 이 태그를 씁니다.">
									{(id) => (
										<TagInput
											id={id}
											value={tags()}
											options={props.meta?.tags.map((item) => item.tag) ?? []}
											onChange={setTags}
										/>
									)}
								</Field>
								<Switch
									label="없는 도메인 확인"
									help="받는 도메인마다 메일 서버가 있는지 찾아봅니다."
									checked={checkMx()}
									onChange={setCheckMx}
								/>
							</>
						)}
					</Show>
					<Show when={error()}>
						<Notice tone="bad">{error()}</Notice>
					</Show>
				</div>
			</Show>
		</Dialog>
	);
}

function ContactDrawer(props: {
	contact: Contact | "new" | null;
	meta: Meta | undefined;
	onClose: () => void;
	onSaved: () => void;
}) {
	const existing = () => (props.contact && props.contact !== "new" ? props.contact : null);
	const [email, setEmail] = createSignal("");
	const [firstName, setFirstName] = createSignal("");
	const [lastName, setLastName] = createSignal("");
	const [company, setCompany] = createSignal("");
	const [tags, setTags] = createSignal<string[]>([]);
	const [attrs, setAttrs] = createSignal<[string, string][]>([]);
	const history = useQuery<{ items: MessageSummary[] }>(
		() => (existing() ? `/api/messages${query({ contact: existing()?.id, limit: 10 })}` : null),
		["messages"],
	);
	const { busy, run } = useAction();
	createEffect(
		on(
			() => props.contact,
			(contact) => {
				const value = contact && contact !== "new" ? contact : null;
				setEmail(value?.email ?? "");
				setFirstName(value?.firstName ?? "");
				setLastName(value?.lastName ?? "");
				setCompany(value?.company ?? "");
				setTags(value?.tags ?? []);
				setAttrs(Object.entries(value?.attrs ?? {}));
			},
		),
	);
	const save = async () => {
		const body = {
			firstName: firstName(),
			lastName: lastName(),
			company: company(),
			tags: tags(),
			attrs: Object.fromEntries(attrs().filter(([key, value]) => key.trim() && value.trim())),
		};
		const current = existing();
		const saved = await run(
			"save",
			() =>
				current
					? api.patch(`/api/contacts/${current.id}`, body)
					: api.post("/api/contacts", { email: email(), ...body }),
			"저장했습니다",
		);
		if (saved) {
			props.onSaved();
			props.onClose();
		}
	};
	return (
		<Dialog
			open={props.contact !== null}
			onClose={props.onClose}
			title={existing()?.email ?? "연락처 추가"}
			side
			footer={
				<Button variant="primary" busy={busy() !== null} onClick={save}>
					저장
				</Button>
			}
		>
			<div class="stack-l">
				<div class="stack">
					<Show
						when={existing()}
						fallback={
							<Field label="이메일">
								{(id) => <Input id={id} mono type="email" value={email()} onValue={setEmail} />}
							</Field>
						}
					>
						{(contact) => (
							<div class="row between">
								<Badge tone={CONTACT_STATUS[contact().status].tone}>
									{CONTACT_STATUS[contact().status].label}
								</Badge>
								<span class="help">
									{RECIPIENT_PROVIDERS[contact().mailboxProvider] ?? "그 외"}
									<Show when={contact().hasMx === false}> · 메일 서버 없음</Show>
								</span>
							</div>
						)}
					</Show>
					<div class="grid-2">
						<Field label="이름">
							{(id) => <Input id={id} value={firstName()} onValue={setFirstName} />}
						</Field>
						<Field label="성" optional>
							{(id) => <Input id={id} value={lastName()} onValue={setLastName} />}
						</Field>
					</div>
					<Field label="회사" optional>
						{(id) => <Input id={id} value={company()} onValue={setCompany} />}
					</Field>
					<Field label="태그" optional>
						{(id) => (
							<TagInput
								id={id}
								value={tags()}
								options={props.meta?.tags.map((item) => item.tag) ?? []}
								onChange={setTags}
							/>
						)}
					</Field>
				</div>
				<div class="stack-s">
					<div class="row between">
						<h3>그 밖의 변수</h3>
						<Button size="s" icon="plus" onClick={() => setAttrs((list) => [...list, ["", ""]])}>
							추가
						</Button>
					</div>
					<For
						each={attrs()}
						fallback={<p class="help">직책, 지역처럼 본문에 넣을 값을 추가할 수 있습니다.</p>}
					>
						{([key, value], i) => (
							<div class="row" style={{ "flex-wrap": "nowrap" }}>
								<Input
									mono
									aria-label="변수 이름"
									placeholder="직책"
									value={key}
									onChange={(e) =>
										setAttrs((list) =>
											list.map((item, n) => (n === i() ? [e.currentTarget.value, item[1]] : item)),
										)
									}
								/>
								<Input
									aria-label="값"
									placeholder="팀장"
									value={value}
									onChange={(e) =>
										setAttrs((list) =>
											list.map((item, n) => (n === i() ? [item[0], e.currentTarget.value] : item)),
										)
									}
								/>
								<IconButton
									icon="x"
									label="변수 삭제"
									onClick={() => setAttrs((list) => list.filter((_, n) => n !== i()))}
								/>
							</div>
						)}
					</For>
				</div>
				<Show when={existing() && history.data()?.items.length}>
					<div class="stack-s">
						<h3>주고받은 기록</h3>
						<For each={history.data()?.items}>
							{(message) => (
								<div class="row between">
									<span
										style={{
											flex: 1,
											"min-width": 0,
											overflow: "hidden",
											"text-overflow": "ellipsis",
											"white-space": "nowrap",
										}}
									>
										{message.subject}
									</span>
									<Badge tone={MESSAGE_STATUS[message.status].tone}>
										{MESSAGE_STATUS[message.status].label}
									</Badge>
									<span class="help">{ago(message.sentAt ?? message.createdAt)}</span>
								</div>
							)}
						</For>
					</div>
				</Show>
			</div>
		</Dialog>
	);
}

export function Contacts() {
	const navigate = useNavigate();
	const [params, setParams] = useSearchParams<{ q?: string; tag?: string; status?: string }>();
	const [offset, setOffset] = createSignal(0);
	const [search, setSearch] = createSignal(params.q ?? "");
	const [picked, setPicked] = createSignal<string[]>([]);
	const [tagging, setTagging] = createSignal("");
	const [editing, setEditing] = createSignal<Contact | "new" | null>(null);
	const [importing, setImporting] = createSignal(false);
	const contacts = useQuery<{ items: Contact[]; total: number }>(
		() =>
			`/api/contacts${query({ q: params.q, tag: params.tag, status: params.status, limit: SIZE, offset: offset() })}`,
		["contacts"],
	);
	const meta = useQuery<Meta>(() => "/api/contacts/meta", ["contacts"]);
	const { busy, run } = useAction();
	createEffect(
		on(
			() => [params.q, params.tag, params.status, offset()],
			() => setPicked([]),
			{ defer: true },
		),
	);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const onSearch = (value: string) => {
		setSearch(value);
		clearTimeout(timer);
		timer = setTimeout(() => {
			setOffset(0);
			setParams({ q: value || undefined }, { replace: true });
		}, 250);
	};
	const pageIds = () => contacts.data()?.items.map((item) => item.id) ?? [];
	const bulk = async (body: { addTag?: string; remove?: boolean }) => {
		const result = await run("bulk", () =>
			api.post<{ changed: number }>("/api/contacts/bulk", { ids: picked(), ...body }),
		);
		if (!result) return;
		toast(
			body.remove
				? `${count(result.changed)}명을 삭제했습니다`
				: `${count(result.changed)}명에게 태그를 붙였습니다`,
		);
		setPicked([]);
		setTagging("");
	};
	const send = async () => {
		const result = await run("send", () =>
			api.post<{ csv: string; count: number }>("/api/contacts/csv", { ids: picked() }),
		);
		if (!result) return;
		clearList();
		loadCsv(result.csv, `연락처 ${count(result.count)}명`);
		navigate("/send");
	};
	const remove = async () => {
		const ok = await confirm({
			title: `${count(picked().length)}명을 삭제할까요?`,
			body: "연락처와 진행 중인 캠페인 참여가 사라지고 되돌릴 수 없습니다. 보낸 메일 기록과 수신거부 목록은 남습니다.",
			action: "삭제",
			danger: true,
		});
		if (ok) await bulk({ remove: true });
	};

	return (
		<div>
			<PageHead title="연락처">
				<Button icon="upload" onClick={() => setImporting(true)}>
					CSV 가져오기
				</Button>
				<Button variant="primary" icon="plus" onClick={() => setEditing("new")}>
					연락처 추가
				</Button>
			</PageHead>
			<div class="filters">
				<div class="searchbox">
					<Icon name="search" size={16} />
					<Input
						type="search"
						aria-label="연락처 검색"
						placeholder="이름, 이메일, 회사"
						value={search()}
						onValue={onSearch}
					/>
				</div>
				<Select
					aria-label="태그"
					value={params.tag ?? ""}
					onValue={(tag) => {
						setOffset(0);
						setParams({ tag: tag || undefined });
					}}
				>
					<option value="">모든 태그</option>
					<For each={meta.data()?.tags}>
						{(item) => (
							<option value={item.tag}>
								{item.tag} ({count(item.count)})
							</option>
						)}
					</For>
				</Select>
				<Select
					aria-label="상태"
					value={params.status ?? ""}
					onValue={(status) => {
						setOffset(0);
						setParams({ status: status || undefined });
					}}
				>
					<option value="">모든 상태</option>
					<For each={Object.entries(CONTACT_STATUS)}>
						{([value, item]) => <option value={value}>{item.label}</option>}
					</For>
				</Select>
			</div>
			<Show when={picked().length > 0}>
				<div class="notice notice-accent bulk-bar">
					<strong style={{ flex: "none" }}>{count(picked().length)}명 선택</strong>
					<form
						class="row"
						onSubmit={(e) => {
							e.preventDefault();
							if (tagging().trim()) void bulk({ addTag: tagging() });
						}}
					>
						<Input
							aria-label="붙일 태그"
							placeholder="태그"
							value={tagging()}
							onValue={setTagging}
							style={{ width: "160px", "min-height": "32px" }}
						/>
						<Button type="submit" size="s" busy={busy() === "bulk"}>
							태그 붙이기
						</Button>
						<Button size="s" variant="primary" icon="send" busy={busy() === "send"} onClick={send}>
							이 사람들에게 발송
						</Button>
						<Button size="s" variant="ghost" icon="trash" onClick={remove}>
							삭제
						</Button>
					</form>
				</div>
			</Show>
			<Show when={contacts.error()}>
				<Notice tone="bad">{contacts.error()}</Notice>
			</Show>
			<Show when={contacts.data()} fallback={<Skeleton />}>
				{(list) => (
					<div class="panel">
						<Show
							when={list().items.length > 0}
							fallback={
								<Empty
									title={
										params.q || params.tag || params.status
											? "조건에 맞는 연락처가 없습니다"
											: "아직 연락처가 없습니다"
									}
								>
									CSV로 발송하면 명단이 자동으로 연락처에 저장됩니다. 먼저 모아 두려면 가져오기를
									쓰세요.
								</Empty>
							}
						>
							<div class="table-wrap">
								<table class="table">
									<thead>
										<tr>
											<th class="fit">
												<Checkbox
													label="이 페이지 모두 선택"
													checked={
														pageIds().length > 0 && pageIds().every((id) => picked().includes(id))
													}
													onChange={(on) => setPicked(on ? pageIds() : [])}
												/>
											</th>
											<th>이름 · 이메일</th>
											<th class="hide-s">회사</th>
											<th class="hide-s">태그</th>
											<th>상태</th>
										</tr>
									</thead>
									<tbody>
										<For each={list().items}>
											{(contact) => (
												<tr>
													<td class="fit">
														<Checkbox
															label={`${contact.email} 선택`}
															checked={picked().includes(contact.id)}
															onChange={(on) =>
																setPicked((ids) =>
																	on ? [...ids, contact.id] : ids.filter((id) => id !== contact.id),
																)
															}
														/>
													</td>
													<td>
														<button
															type="button"
															class="link-btn"
															onClick={() => setEditing(contact)}
														>
															{fullName(contact) || contact.email}
														</button>
														<Show when={fullName(contact)}>
															<span class="second">{contact.email}</span>
														</Show>
													</td>
													<td class="hide-s">{contact.company}</td>
													<td class="hide-s">
														<div class="row">
															<For each={contact.tags.slice(0, 2)}>
																{(tag) => <span class="tag">{tag}</span>}
															</For>
															<Show when={contact.tags.length > 2}>
																<span class="help">외 {contact.tags.length - 2}</span>
															</Show>
														</div>
													</td>
													<td class="fit">
														<Badge tone={CONTACT_STATUS[contact.status].tone}>
															{CONTACT_STATUS[contact.status].label}
														</Badge>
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
			<ContactDrawer
				contact={editing()}
				meta={meta.data()}
				onClose={() => setEditing(null)}
				onSaved={() => void contacts.refetch()}
			/>
			<ImportDialog
				open={importing()}
				meta={meta.data()}
				onClose={() => setImporting(false)}
				onDone={() => void contacts.refetch()}
			/>
		</div>
	);
}
