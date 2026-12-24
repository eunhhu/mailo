import { For, createSignal, createUniqueId } from "solid-js";
import { Icon } from "../ui/icons";
import { Input } from "../ui/kit";

/** Free-form tags with suggestions. Enter, comma or leaving the field adds what was typed. */
export function TagInput(props: {
	id?: string;
	value: string[];
	options: string[];
	placeholder?: string;
	onChange: (tags: string[]) => void;
}) {
	const [text, setText] = createSignal("");
	const list = createUniqueId();
	const add = (raw: string) => {
		const added = raw
			.split(",")
			.map((tag) => tag.trim())
			.filter((tag) => tag && !props.value.includes(tag));
		if (added.length) props.onChange([...props.value, ...new Set(added)]);
		setText("");
	};
	return (
		<div class="stack-s">
			<Input
				id={props.id}
				list={list}
				value={text()}
				placeholder={props.placeholder ?? "입력하고 Enter"}
				onValue={(value) =>
					value.includes(",") || props.options.includes(value) ? add(value) : setText(value)
				}
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.isComposing) {
						e.preventDefault();
						add(text());
					} else if (e.key === "Backspace" && !text() && props.value.length)
						props.onChange(props.value.slice(0, -1));
				}}
				onBlur={() => add(text())}
			/>
			<datalist id={list}>
				<For each={props.options.filter((tag) => !props.value.includes(tag))}>
					{(tag) => <option value={tag} />}
				</For>
			</datalist>
			<div class="row">
				<For each={props.value}>
					{(tag) => (
						<span class="tag">
							{tag}
							<button
								type="button"
								aria-label={`${tag} 빼기`}
								onClick={() => props.onChange(props.value.filter((item) => item !== tag))}
							>
								<Icon name="x" size={13} />
							</button>
						</span>
					)}
				</For>
			</div>
		</div>
	);
}
