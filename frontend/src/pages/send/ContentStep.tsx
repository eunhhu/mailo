import type { Settings, Template } from "@shared/types";
import { For, Show, createMemo, createSignal } from "solid-js";
import { api } from "../../lib/api";
import { count } from "../../lib/format";
import { useQuery } from "../../lib/query";
import { Letter } from "../../parts/Letter";
import {
	Button,
	Dialog,
	Field,
	IconButton,
	Input,
	Notice,
	Select,
	Skeleton,
	toast,
	useAction,
} from "../../ui/kit";
import {
	content,
	draft,
	isLarge,
	readText,
	releaseColumn,
	rowBody,
	rowSubject,
	setDraft,
	source,
	token,
} from "./state";
import { useAnalysis } from "./useAnalysis";

/** A template file may carry its own subject on the first line. */
function splitSubject(text: string): { subject: string | null; body: string } {
	const match = text.replace(/\r\n?/g, "\n").match(/^\s*(?:subject|제목)\s*:\s*(.+)\n+([\s\S]*)$/i);
	return match ? { subject: match[1].trim(), body: match[2] } : { subject: null, body: text };
}

export function ContentStep(props: { settings: Settings; onBack: () => void; onNext: () => void }) {
	const templates = useQuery<Template[]>(() => "/api/templates");
	const [at, setAt] = createSignal(0);
	const [saving, setSaving] = createSignal(false);
	const [templateName, setTemplateName] = createSignal("");
	const { busy, run } = useAction();
	let subjectBox: HTMLInputElement | undefined;
	let bodyBox: HTMLTextAreaElement | undefined;
	let filePicker: HTMLInputElement | undefined;
	let lastFocused: "subject" | "body" = "body";

	const written = () =>
		(rowSubject() || draft.subject.trim() !== "") && (rowBody() || draft.body.trim() !== "");
	const analysis = useAnalysis(() => ({
		...source(false),
		content: content(props.settings.adLabel),
	}));
	const rows = () => analysis.data()?.rows ?? [];
	const shown = () => rows()[Math.min(at(), Math.max(0, rows().length - 1))];
	const variables = createMemo(() =>
		draft.headers.map((_, i) => token(i)).filter((text): text is string => text !== null),
	);

	const insert = (text: string) => {
		const box = lastFocused === "subject" ? subjectBox : bodyBox;
		if (!box) return;
		const start = box.selectionStart ?? box.value.length;
		const end = box.selectionEnd ?? start;
		const next = box.value.slice(0, start) + text + box.value.slice(end);
		setDraft(lastFocused, next);
		queueMicrotask(() => {
			box.focus();
			box.setSelectionRange(start + text.length, start + text.length);
		});
	};
	const apply = (text: string, html: boolean) => {
		const { subject, body } = splitSubject(text);
		setDraft({ body, format: html ? "html" : "text", ...(subject ? { subject } : {}) });
	};
	const loadFile = async (file: File | undefined) => {
		if (!file) return;
		try {
			const text = await readText(file);
			apply(text, /\.html?$/i.test(file.name) || /<(html|body|table|p|div)\b/i.test(text));
		} catch (cause) {
			toast((cause as Error).message, "bad");
		}
	};
	const saveTemplate = async () => {
		const saved = await run(
			"template",
			() =>
				api.post<Template>("/api/templates", {
					name: templateName(),
					subject: draft.subject,
					body: draft.body,
					format: draft.format,
				}),
			"템플릿으로 저장했습니다",
		);
		if (!saved) return;
		setSaving(false);
		await templates.refetch();
	};
	const columnName = (field: string) => draft.headers[draft.mapping.indexOf(field)];

	return (
		<div>
			<div class="split">
				<div class="stack">
					<Show
						when={!rowSubject()}
						fallback={
							<Notice
								tone="accent"
								title={`제목은 ‘${columnName("_subject")}’ 열에서 가져옵니다`}
								action={
									<Button size="s" onClick={() => releaseColumn("_subject")}>
										직접 쓰기
									</Button>
								}
							/>
						}
					>
						<Field label="제목">
							{(id) => (
								<Input
									id={id}
									ref={subjectBox}
									value={draft.subject}
									onValue={(value) => setDraft("subject", value)}
									onFocus={() => {
										lastFocused = "subject";
									}}
									placeholder="{Name}님, 안녕하세요"
								/>
							)}
						</Field>
					</Show>
					<Show
						when={!rowBody()}
						fallback={
							<Notice
								tone="accent"
								title={`본문은 ‘${columnName("_body")}’ 열에서 가져옵니다`}
								action={
									<Button size="s" onClick={() => releaseColumn("_body")}>
										직접 쓰기
									</Button>
								}
							>
								행마다 다른 글이 나갑니다. 그 안의 {"{Name}"}도 채워집니다.
							</Notice>
						}
					>
						<Field
							label="본문"
							help={
								draft.format === "text"
									? "**굵게**, [링크 글자](https://주소)를 쓸 수 있습니다. 줄바꿈은 그대로 나갑니다."
									: "HTML을 그대로 보냅니다. 글자만 있는 버전은 자동으로 함께 만듭니다."
							}
						>
							{(id) => (
								<textarea
									id={id}
									ref={bodyBox}
									class="textarea"
									classList={{ mono: draft.format === "html" }}
									style={{ "min-height": "320px" }}
									value={draft.body}
									placeholder={"hello, {Name}..."}
									onFocus={() => {
										lastFocused = "body";
									}}
									onInput={(e) => setDraft("body", e.currentTarget.value)}
								/>
							)}
						</Field>
						<div class="row">
							<Button size="s" icon="upload" onClick={() => filePicker?.click()}>
								템플릿 파일 열기
							</Button>
							<input
								ref={filePicker}
								type="file"
								accept=".txt,.md,.html,.htm,text/plain,text/html"
								class="visually-hidden"
								tabindex="-1"
								aria-label="템플릿 파일"
								onChange={(e) => {
									void loadFile(e.currentTarget.files?.[0]);
									e.currentTarget.value = "";
								}}
							/>
							<Show when={templates.data()?.length}>
								<Select
									aria-label="저장한 템플릿 불러오기"
									value=""
									onValue={(id) => {
										const found = templates.data()?.find((item) => item.id === id);
										if (found)
											setDraft({ subject: found.subject, body: found.body, format: found.format });
									}}
								>
									<option value="">저장한 템플릿…</option>
									<For each={templates.data()}>
										{(item) => <option value={item.id}>{item.name}</option>}
									</For>
								</Select>
							</Show>
							<Button
								size="s"
								variant="ghost"
								disabled={!written()}
								onClick={() => setSaving(true)}
							>
								템플릿으로 저장
							</Button>
							<Button
								size="s"
								variant="ghost"
								onClick={() => setDraft("format", draft.format === "text" ? "html" : "text")}
							>
								{draft.format === "text" ? "HTML로 쓰기" : "글로 쓰기"}
							</Button>
						</div>
					</Show>

					<Show when={!rowSubject() || !rowBody()}>
						<div class="stack-s">
							<span class="legend">변수</span>
							<div class="row">
								<For each={variables()}>
									{(text) => (
										<button
											type="button"
											class="var"
											onMouseDown={(e) => e.preventDefault()}
											onClick={() => insert(text)}
											title="누르면 커서 자리에 들어갑니다"
										>
											{text}
										</button>
									)}
								</For>
							</div>
							<p class="help">
								값이 빈 사람이 있다면 <code>{"{Name|고객님}"}</code>처럼 대신 쓸 말을 적으세요.
								대소문자는 구분하지 않습니다.
							</p>
						</div>
					</Show>
				</div>

				<div class="stack sticky">
					<Show when={analysis.error()}>
						<Notice tone="bad">{analysis.error()}</Notice>
					</Show>
					<Show when={analysis.data()?.missing.length}>
						<Notice
							tone={analysis.data()?.ready ? "warn" : "bad"}
							title={`${count(analysis.data()?.incomplete ?? 0)}명은 빈칸이 생겨 제외됩니다${isLarge() ? " (앞 200행 기준)" : ""}`}
						>
							<For each={analysis.data()?.missing}>
								{(gap) => (
									<div>
										<code>{`{${gap.name}}`}</code> 값이 없는 행 {count(gap.count)}개
									</div>
								)}
							</For>
						</Notice>
					</Show>
					<Show
						when={written() && shown()?.preview}
						fallback={
							<Show
								when={!written()}
								fallback={
									<Show when={analysis.loading()}>
										<Skeleton rows={5} />
									</Show>
								}
							>
								<div class="letter">
									<div class="airmail" />
									<p class="sub pad">
										제목과 본문을 쓰면 실제 명단으로 완성된 메일이 여기에 보입니다.
									</p>
								</div>
							</Show>
						}
					>
						{(preview) => (
							<Letter
								from="다음 단계에서 정합니다"
								to={shown()?.email ?? ""}
								subject={preview().subject}
								html={preview().html}
								footer={
									<>
										<span>{Math.min(at(), rows().length - 1) + 1}번째 사람</span>
										<span>
											<IconButton
												icon="left"
												label="이전 사람"
												disabled={at() === 0}
												onClick={() => setAt(Math.min(at(), rows().length - 1) - 1)}
											/>
											<IconButton
												icon="right"
												label="다음 사람"
												disabled={at() >= rows().length - 1}
												onClick={() => setAt(at() + 1)}
											/>
										</span>
									</>
								}
							/>
						)}
					</Show>
				</div>
			</div>
			<div class="flow-foot">
				<Button variant="ghost" size="l" icon="left" onClick={props.onBack}>
					명단
				</Button>
				<Button
					variant="primary"
					size="l"
					disabled={!written() || !analysis.data()?.ready}
					onClick={props.onNext}
				>
					다음: 발신
				</Button>
			</div>
			<Dialog
				open={saving()}
				onClose={() => setSaving(false)}
				title="템플릿으로 저장"
				footer={
					<Button
						variant="primary"
						busy={busy() !== null}
						disabled={!templateName().trim()}
						onClick={saveTemplate}
					>
						저장
					</Button>
				}
			>
				<Field label="템플릿 이름">
					{(id) => <Input id={id} value={templateName()} onValue={setTemplateName} />}
				</Field>
			</Dialog>
		</div>
	);
}
