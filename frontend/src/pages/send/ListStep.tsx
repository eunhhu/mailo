import { For, Show, createSignal } from "solid-js";
import { count } from "../../lib/format";
import { ContactPicker } from "../../parts/ContactPicker";
import { CONTACT_FIELDS, MappingTable } from "../../parts/MappingTable";
import { Icon } from "../../ui/icons";
import { Badge, Button, Notice, Switch } from "../../ui/kit";
import {
	clearList,
	draft,
	loadCsv,
	mapColumn,
	readText,
	setDraft,
	setHeader,
	source,
	token,
} from "./state";
import { useAnalysis } from "./useAnalysis";

const FIELDS = [
	...CONTACT_FIELDS,
	{ value: "_subject", label: "메일 제목 (행마다 다름)" },
	{ value: "_body", label: "메일 본문 (행마다 다름)" },
];

function Upload() {
	const [over, setOver] = createSignal(false);
	const [pasting, setPasting] = createSignal(false);
	const [picking, setPicking] = createSignal(false);
	const [text, setText] = createSignal("");
	const [error, setError] = createSignal<string | null>(null);
	let picker: HTMLInputElement | undefined;

	const load = async (file: File | undefined) => {
		if (!file) return;
		setError(null);
		try {
			setError(loadCsv(await readText(file), file.name));
		} catch (cause) {
			setError((cause as Error).message);
		}
	};

	return (
		<div class="stack">
			<Show when={draft.body || draft.subject}>
				<Notice tone="accent">
					제목, 본문, 발신 설정은 그대로 두었습니다. 받는 사람만 새로 고르면 됩니다.
				</Notice>
			</Show>
			<Show
				when={pasting()}
				fallback={
					<div
						class="drop"
						classList={{ over: over() }}
						onDragOver={(e) => {
							e.preventDefault();
							setOver(true);
						}}
						onDragLeave={() => setOver(false)}
						onDrop={(e) => {
							e.preventDefault();
							setOver(false);
							void load(e.dataTransfer?.files[0]);
						}}
					>
						<Icon name="upload" size={30} />
						<h2>CSV 파일을 여기에 놓으세요</h2>
						<p class="sub">한 줄에 한 명씩, 이름과 이메일이 들어 있으면 됩니다.</p>
						<div class="row" style={{ "margin-top": "10px" }}>
							<Button variant="primary" onClick={() => picker?.click()}>
								파일 고르기
							</Button>
							<Button onClick={() => setPasting(true)}>직접 입력</Button>
							<Button icon="people" onClick={() => setPicking(true)}>
								연락처에서 고르기
							</Button>
						</div>
						<input
							ref={picker}
							type="file"
							accept=".csv,.tsv,.txt,text/csv"
							class="visually-hidden"
							tabindex="-1"
							aria-label="CSV 파일"
							onChange={(e) => load(e.currentTarget.files?.[0])}
						/>
					</div>
				}
			>
				<div class="stack">
					<textarea
						class="textarea mono"
						aria-label="받는 사람 입력"
						placeholder={
							"Name,Email\n홍길동,hong@company.com\n\n이메일 주소만 한 줄에 하나씩 적어도 됩니다"
						}
						value={text()}
						onInput={(e) => setText(e.currentTarget.value)}
						ref={(el) => queueMicrotask(() => el.focus())}
					/>
					<div class="row">
						<Button
							variant="primary"
							disabled={!text().trim()}
							onClick={() => setError(loadCsv(text(), ""))}
						>
							명단 읽기
						</Button>
						<Button variant="ghost" onClick={() => setPasting(false)}>
							파일로 올리기
						</Button>
					</div>
				</div>
			</Show>
			<Show when={error()}>
				<Notice tone="bad">{error()}</Notice>
			</Show>
			<ContactPicker
				open={picking()}
				onClose={() => setPicking(false)}
				onPicked={(csv, name) => {
					setPicking(false);
					setError(loadCsv(csv, name));
				}}
			/>
			<div class="stack-s" style={{ "max-width": "520px" }}>
				<h3>이런 모양이면 바로 읽습니다</h3>
				<pre class="snippet">
					{"Name,Email\n홍길동,hong@company.com\nJane Doe,jane@company.com"}
				</pre>
				<p class="help">
					엑셀에서 저장한 한글 CSV도 읽습니다. 회사나 직책 같은 열이 더 있으면 본문에서 변수로 쓸 수
					있습니다.
				</p>
			</div>
		</div>
	);
}

export function ListStep(props: { onNext: () => void }) {
	const hasEmail = () => draft.mapping.includes("email");
	const analysis = useAnalysis(() =>
		draft.csv && hasEmail() ? { ...source(true), content: null } : null,
	);
	const result = analysis.data;

	return (
		<Show when={draft.csv} fallback={<Upload />}>
			<div class="stack-l">
				<div class="row between">
					<div class="stack-s">
						<div class="row">
							<Icon name="file" />
							<strong>{draft.fileName || "직접 입력한 명단"}</strong>
						</div>
						<Show
							when={result()}
							fallback={
								<span class="sub">
									{hasEmail() ? "명단을 확인하는 중입니다" : "이메일 열을 골라 주세요"}
								</span>
							}
						>
							{(a) => (
								<div class="tally-parts">
									<span>전체 {count(a().total)}행</span>
									<Badge tone="good">보낼 수 있음 {count(a().ready)}</Badge>
									<Show when={a().invalid}>
										<Badge tone="bad">형식 오류 {count(a().invalid)}</Badge>
									</Show>
									<Show when={a().duplicate}>
										<Badge>중복 {count(a().duplicate)}</Badge>
									</Show>
									<Show when={a().blocked}>
										<Badge>수신거부·반송 {count(a().blocked)}</Badge>
									</Show>
								</div>
							)}
						</Show>
					</div>
					<Button size="s" onClick={clearList}>
						다른 명단으로 바꾸기
					</Button>
				</div>

				<Show when={!hasEmail()}>
					<Notice tone="bad" title="이메일 열을 찾지 못했습니다">
						아래 표에서 이메일이 들어 있는 열의 ‘연결할 항목’을 이메일로 바꿔 주세요.
					</Notice>
				</Show>
				<Show when={analysis.error()}>
					<Notice tone="bad">{analysis.error()}</Notice>
				</Show>

				<section class="stack">
					<div class="section-head" style={{ "margin-bottom": "0" }}>
						<div>
							<h2>각 열이 무엇인지 확인하세요</h2>
							<p class="sub">자동으로 맞춘 결과입니다. 다르면 바꿔 주세요.</p>
						</div>
						<Switch label="첫 줄은 열 이름" checked={draft.hasHeader} onChange={setHeader} />
					</div>
					<MappingTable
						headers={draft.headers}
						mapping={draft.mapping}
						hasHeader={draft.hasHeader}
						fields={FIELDS}
						samples={(i) => result()?.columns[i]?.samples}
						token={token}
						onMap={mapColumn}
					/>
				</section>

				<Show when={result()?.problems.length}>
					<details>
						<summary class="help">제외되는 행 보기</summary>
						<ul class="stack-s" style={{ "margin-top": "10px" }}>
							<For each={result()?.problems.slice(0, 50)}>
								{(row) => (
									<li class="help">
										{row.line}행 <span class="mono">{row.email || "(빈칸)"}</span> · {row.reason}
									</li>
								)}
							</For>
						</ul>
					</details>
				</Show>

				<div class="flow-foot">
					<span class="help">{result() ? "" : analysis.loading() ? "확인하는 중" : ""}</span>
					<Button variant="primary" size="l" disabled={!result()?.ready} onClick={props.onNext}>
						다음: 내용
					</Button>
				</div>
			</div>
		</Show>
	);
}
