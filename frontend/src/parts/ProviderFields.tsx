import type { ProviderField } from "@shared/types";
import { For, Show } from "solid-js";
import { Field, Input, Select, Switch } from "../ui/kit";

export type FieldValues = Record<string, string | number | boolean>;

export function defaults(fields: ProviderField[]): FieldValues {
	return Object.fromEntries(
		fields.map((field) => [field.key, field.default ?? (field.type === "boolean" ? false : "")]),
	);
}

/** Renders whatever a vendor asks for, so a new adapter needs no UI work. */
export function ProviderFields(props: {
	fields: ProviderField[];
	values: FieldValues;
	stored?: string[];
	onChange: (key: string, value: string | number | boolean) => void;
}) {
	return (
		<For each={props.fields}>
			{(field) => {
				const kept = () => props.stored?.includes(field.key) ?? false;
				return (
					<Show
						when={field.type !== "boolean"}
						fallback={
							<Switch
								label={field.label}
								help={field.help}
								checked={!!props.values[field.key]}
								onChange={(on) => props.onChange(field.key, on)}
							/>
						}
					>
						<Field label={field.label} help={field.help} optional={!field.required}>
							{(id) => (
								<Show
									when={field.type === "select"}
									fallback={
										<Input
											id={id}
											mono={field.type !== "number"}
											type={
												field.type === "secret"
													? "password"
													: field.type === "number"
														? "number"
														: "text"
											}
											autocomplete="off"
											spellcheck={false}
											required={field.required && !kept()}
											placeholder={kept() ? "저장됨. 바꿀 때만 입력하세요" : field.placeholder}
											value={String(props.values[field.key] ?? "")}
											onValue={(value) =>
												props.onChange(
													field.key,
													field.type === "number" && value !== "" ? Number(value) : value,
												)
											}
										/>
									}
								>
									<Select
										id={id}
										value={String(props.values[field.key] ?? "")}
										onValue={(value) => props.onChange(field.key, value)}
									>
										<For each={field.options}>
											{(option) => <option value={option.value}>{option.label}</option>}
										</For>
									</Select>
								</Show>
							)}
						</Field>
					</Show>
				);
			}}
		</For>
	);
}
