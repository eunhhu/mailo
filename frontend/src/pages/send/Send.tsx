import type { Settings } from "@shared/types";
import { For, Match, Show, Switch, onCleanup, onMount } from "solid-js";
import { useQuery } from "../../lib/query";
import { Icon } from "../../ui/icons";
import { Button, Notice, PageHead, Skeleton, confirm } from "../../ui/kit";
import { ConfirmStep } from "./ConfirmStep";
import { ContentStep } from "./ContentStep";
import { ListStep } from "./ListStep";
import { SenderStep } from "./SenderStep";
import { type StepNo, draft, resetDraft, rowBody, rowSubject, setDraft } from "./state";

const STEPS: { no: StepNo; label: string }[] = [
	{ no: 1, label: "명단" },
	{ no: 2, label: "내용" },
	{ no: 3, label: "발신" },
	{ no: 4, label: "확인" },
];

/** The furthest step whose prerequisites are met. */
function reachable(): StepNo {
	if (!draft.csv || !draft.mapping.includes("email")) return 1;
	if (!(rowSubject() || draft.subject.trim()) || !(rowBody() || draft.body.trim())) return 2;
	if (!draft.senderId) return 3;
	return 4;
}

export function Send() {
	const settings = useQuery<Settings>(() => "/api/settings");
	const go = (step: StepNo) => {
		setDraft("step", Math.min(step, reachable()) as StepNo);
		window.scrollTo({ top: 0 });
	};
	const warn = (event: BeforeUnloadEvent) => {
		if (draft.csv) event.preventDefault();
	};
	onMount(() => {
		if (draft.step > reachable()) setDraft("step", reachable());
		window.addEventListener("beforeunload", warn);
	});
	onCleanup(() => window.removeEventListener("beforeunload", warn));

	const restart = async () => {
		if (
			await confirm({
				title: "처음부터 다시 할까요?",
				body: "올린 명단과 작성한 내용을 지웁니다.",
				action: "지우고 다시 시작",
				danger: true,
			})
		)
			resetDraft();
	};

	return (
		<div class="wide">
			<PageHead
				title="CSV로 발송"
				sub="명단을 올리고, 열이 맞게 연결됐는지 확인한 뒤 보냅니다. 마지막 단계에서 발송을 누르기 전에는 아무것도 나가지 않습니다."
			>
				<Show when={draft.csv}>
					<Button variant="ghost" onClick={restart}>
						처음부터
					</Button>
				</Show>
			</PageHead>
			<nav class="steps" aria-label="발송 단계">
				<For each={STEPS}>
					{(step) => (
						<button
							type="button"
							classList={{ done: step.no < draft.step }}
							aria-current={draft.step === step.no ? "step" : undefined}
							disabled={step.no > reachable()}
							onClick={() => go(step.no)}
						>
							<span class="n">
								<Show when={step.no < draft.step} fallback={step.no}>
									<Icon name="check" size={13} />
								</Show>
							</span>
							<span class="label">{step.label}</span>
						</button>
					)}
				</For>
			</nav>
			<Show when={settings.error()}>
				<Notice tone="bad">{settings.error()}</Notice>
			</Show>
			<Show when={settings.data()} fallback={<Skeleton />}>
				{(workspace) => (
					<Switch>
						<Match when={draft.step === 1}>
							<ListStep onNext={() => go(2)} />
						</Match>
						<Match when={draft.step === 2}>
							<ContentStep settings={workspace()} onBack={() => go(1)} onNext={() => go(3)} />
						</Match>
						<Match when={draft.step === 3}>
							<SenderStep
								settings={workspace()}
								onSettings={settings.mutate}
								onBack={() => go(2)}
								onNext={() => go(4)}
							/>
						</Match>
						<Match when={draft.step === 4}>
							<ConfirmStep settings={workspace()} onBack={() => go(3)} onStep={go} />
						</Match>
					</Switch>
				)}
			</Show>
		</div>
	);
}
