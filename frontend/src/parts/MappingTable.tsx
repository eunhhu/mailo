import { attrKey } from "@shared/csv";
import { For, Index, Show } from "solid-js";
import { Select } from "../ui/kit";

export const CONTACT_FIELDS = [
	{ value: "email", label: "이메일" },
	{ value: "first_name", label: "이름" },
	{ value: "last_name", label: "성" },
	{ value: "company", label: "회사" },
];

export function customKey(header: string, index: number, hasHeader: boolean): string {
	return (hasHeader && attrKey(header)) || `column_${index + 1}`;
}

/** One field, one column: picking a field that is taken frees the column that had it. */
export function remap(
	mapping: string[],
	headers: string[],
	index: number,
	field: string,
	hasHeader: boolean,
): string[] {
	return mapping.map((value, i) => {
		if (i === index) return field;
		return field !== "" && value === field ? customKey(headers[i], i, hasHeader) : value;
	});
}

export function MappingTable(props: {
	headers: string[];
	mapping: string[];
	hasHeader: boolean;
	fields: { value: string; label: string }[];
	samples: (index: number) => string[] | undefined;
	token?: (index: number) => string | null;
	onMap: (index: number, field: string) => void;
}) {
	return (
		<div class="panel table-wrap">
			<table class="table map-table">
				<thead>
					<tr>
						<th>CSV 열</th>
						<th>들어 있는 값</th>
						<th>연결할 항목</th>
						<Show when={props.token}>
							<th class="hide-s">본문에서 쓰는 법</th>
						</Show>
					</tr>
				</thead>
				<tbody>
					<Index each={props.headers}>
						{(header, i) => (
							<tr>
								<td>
									<strong>{header()}</strong>
								</td>
								<td>
									<div class="samples">
										<Show when={props.samples(i)}>
											{(samples) => (
												<For each={samples()} fallback={<span class="muted">값 없음</span>}>
													{(value) => <span>{value}</span>}
												</For>
											)}
										</Show>
									</div>
								</td>
								<td>
									<Select
										aria-label={`${header()} 열에 연결할 항목`}
										value={props.mapping[i]}
										onValue={(value) => props.onMap(i, value)}
									>
										<For each={props.fields}>
											{(field) => <option value={field.value}>{field.label}</option>}
										</For>
										<option value={customKey(header(), i, props.hasHeader)}>그 밖의 변수</option>
										<option value="">쓰지 않음</option>
									</Select>
								</td>
								<Show when={props.token}>
									{(token) => (
										<td class="hide-s">
											<Show when={token()(i)} fallback={<span class="muted">–</span>}>
												{(text) => <code>{text()}</code>}
											</Show>
										</td>
									)}
								</Show>
							</tr>
						)}
					</Index>
				</tbody>
			</table>
		</div>
	);
}
