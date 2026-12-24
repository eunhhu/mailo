import type { BodyFormat, Template } from "@shared/types";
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
	Input,
	Menu,
	Notice,
	PageHead,
	Select,
	Skeleton,
	confirm,
	useAction,
} from "../ui/kit";

export function Templates() {
	const templates = useQuery<Template[]>(() => "/api/templates");
	const [editing, setEditing] = createSignal<Template | "new" | null>(null);
	const [name, setName] = createSignal("");
	const [subject, setSubject] = createSignal("");
	const [body, setBody] = createSignal("");
	const [format, setFormat] = createSignal<BodyFormat>("text");
	const { busy, run } = useAction();

	const open = (item: Template | "new") => {
		const value = item === "new" ? null : item;
		setName(value?.name ?? "");
		setSubject(value?.subject ?? "");
		setBody(value?.body ?? "");
		setFormat(value?.format ?? "text");
		setEditing(item);
	};
	const current = () => {
		const item = editing();
		return item && item !== "new" ? item : null;
	};
	const save = async () => {
		const saved = await run(
			"save",
			() =>
				api.post("/api/templates", {
					id: current()?.id,
					name: name(),
					subject: subject(),
					body: body(),
					format: format(),
				}),
			"저장했습니다",
		);
		if (!saved) return;
		setEditing(null);
		await templates.refetch();
	};
	const remove = async (item: Template) => {
		const ok = await confirm({
			title: `‘${item.name}’ 템플릿을 삭제할까요?`,
			body: "되돌릴 수 없습니다. 이 템플릿으로 이미 만든 캠페인은 그대로 남습니다.",
			action: "삭제",
			danger: true,
		});
		if (!ok) return;
		await run("remove", () => api.del(`/api/templates/${item.id}`), "삭제했습니다");
		await templates.refetch();
	};

	return (
		<div>
			<PageHead title="템플릿" sub="자주 쓰는 메일을 저장해 CSV 발송, 시퀀스, API에서 불러옵니다.">
				<Button variant="primary" icon="plus" onClick={() => open("new")}>
					템플릿 만들기
				</Button>
			</PageHead>
			<Show
				when={templates.data()}
				fallback={
					templates.error() ? <Notice tone="bad">{templates.error()}</Notice> : <Skeleton />
				}
			>
				{(list) => (
					<div class="panel">
						<Show
							when={list().length > 0}
							fallback={
								<Empty title="저장한 템플릿이 없습니다">
									CSV 발송 화면에서 쓴 글도 템플릿으로 저장할 수 있습니다.
								</Empty>
							}
						>
							<table class="table">
								<tbody>
									<For each={list()}>
										{(item) => (
											<tr>
												<td class="clip">
													<button type="button" class="link-btn" onClick={() => open(item)}>
														{item.name}
													</button>
													<span class="second">{item.subject || "제목 없음"}</span>
												</td>
												<td class="fit muted hide-s">{ago(item.updatedAt)}</td>
												<td class="fit">
													<Menu
														label={`${item.name} 더 보기`}
														items={[
															{ label: "수정", icon: "pen", onSelect: () => open(item) },
															{
																label: "삭제",
																icon: "trash",
																danger: true,
																onSelect: () => void remove(item),
															},
														]}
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
			<Dialog
				open={editing() !== null}
				onClose={() => setEditing(null)}
				title={current() ? "템플릿 수정" : "템플릿 만들기"}
				side
				wide
				footer={
					<Button
						variant="primary"
						busy={busy() === "save"}
						disabled={!name().trim()}
						onClick={save}
					>
						저장
					</Button>
				}
			>
				<div class="stack">
					<div class="grid-2">
						<Field label="이름">{(id) => <Input id={id} value={name()} onValue={setName} />}</Field>
						<Field label="형식">
							{(id) => (
								<Select
									id={id}
									value={format()}
									onValue={(value) => setFormat(value as BodyFormat)}
								>
									<option value="text">글</option>
									<option value="html">HTML</option>
								</Select>
							)}
						</Field>
					</div>
					<Field label="제목">
						{(id) => (
							<Input
								id={id}
								value={subject()}
								onValue={setSubject}
								placeholder="{{name}}님, 안녕하세요"
							/>
						)}
					</Field>
					<Field
						label="본문"
						help="{{name}}, {{company|고객사}}처럼 변수를 씁니다. 캠페인과 CSV 발송에서는 {Name}도 됩니다."
					>
						{(id) => (
							<textarea
								id={id}
								class="textarea"
								classList={{ mono: format() === "html" }}
								style={{ "min-height": "360px" }}
								value={body()}
								onInput={(e) => setBody(e.currentTarget.value)}
							/>
						)}
					</Field>
					<Show when={current()}>
						{(item) => (
							<div class="stack-s">
								<span class="help">API에서 쓸 template_id</span>
								<Copy value={item().id} label="템플릿 ID 복사" />
							</div>
						)}
					</Show>
				</div>
			</Dialog>
		</div>
	);
}
