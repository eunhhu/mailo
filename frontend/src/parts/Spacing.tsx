import { For, Show, createUniqueId } from "solid-js";
import { Button, Input, Switch } from "../ui/kit";

const PRESETS: [number, string][] = [
	[0, "간격 없이"],
	[10, "10초"],
	[30, "30초"],
	[60, "1분"],
	[180, "3분"],
];

/** Seconds between two mails of one send. Zero lets mails share a request. */
export function Spacing(props: {
	gap: number;
	jitter: number;
	batchSize?: number;
	onChange: (gap: number, jitter: number) => void;
}) {
	const id = createUniqueId();
	const varied = () => props.jitter > 0;
	const set = (gap: number, vary: boolean) => props.onChange(gap, vary ? Math.round(gap / 2) : 0);
	return (
		<div class="stack-s">
			<label class="legend" for={id}>
				메일 사이 간격
			</label>
			<div class="row">
				<For each={PRESETS}>
					{([seconds, label]) => (
						<Button
							size="s"
							variant={props.gap === seconds ? "primary" : "secondary"}
							aria-pressed={props.gap === seconds}
							onClick={() => set(seconds, seconds > 0 && (props.gap === 0 || varied()))}
						>
							{label}
						</Button>
					)}
				</For>
				<div class="affix" style={{ width: "128px" }}>
					<Input
						id={id}
						type="number"
						min="0"
						max="86400"
						step="1"
						value={props.gap}
						style={{ "min-height": "32px" }}
						onChange={(e) => {
							const next = Math.min(
								86_400,
								Math.max(0, Math.round(Number(e.currentTarget.value) || 0)),
							);
							e.currentTarget.value = String(next);
							set(next, next > 0 && (props.gap === 0 || varied()));
						}}
					/>
					<span class="suffix">초</span>
				</div>
			</div>
			<Show
				when={props.gap > 0}
				fallback={
					<p class="help">
						{(props.batchSize ?? 1) > 1
							? `요청 하나에 ${props.batchSize}통까지 묶어 서비스 속도에 맞춰 보냅니다.`
							: "서비스 속도에 맞춰 이어서 보냅니다."}
					</p>
				}
			>
				<Switch
					label="간격을 조금씩 다르게"
					help={
						varied()
							? `한 통씩 보내고, 실제 간격은 ${props.gap}~${props.gap + props.jitter}초 사이에서 달라집니다.`
							: `한 통씩 정확히 ${props.gap}초마다 보냅니다.`
					}
					checked={varied()}
					onChange={(on) => set(props.gap, on)}
				/>
			</Show>
		</div>
	);
}
