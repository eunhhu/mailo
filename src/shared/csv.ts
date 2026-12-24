/** RFC 4180 parser that also accepts tab and semicolon files exported by spreadsheets. */
export function parseCsv(input: string, limit = Number.POSITIVE_INFINITY): string[][] {
	const text = input.replace(/^\uFEFF/, "");
	const delimiter = detectDelimiter(text);
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;

	const endRow = () => {
		row.push(field);
		field = "";
		if (row.some((cell) => cell.trim() !== "")) rows.push(row.map((cell) => cell.trim()));
		row = [];
	};

	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quoted) {
			if (char !== '"') field += char;
			else if (text[i + 1] === '"') {
				field += '"';
				i++;
			} else quoted = false;
		} else if (char === '"' && field.trim() === "") {
			field = "";
			quoted = true;
		} else if (char === delimiter) {
			row.push(field);
			field = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && text[i + 1] === "\n") i++;
			endRow();
			if (rows.length >= limit) return rows;
		} else field += char;
	}
	if (field !== "" || row.length > 0) endRow();
	return rows;
}

function detectDelimiter(text: string): string {
	const line = text.slice(0, 4000).split(/\r?\n/, 1)[0] ?? "";
	let best = ",";
	let count = 0;
	for (const candidate of [",", "\t", ";"]) {
		const found = line.split(candidate).length - 1;
		if (found > count) {
			best = candidate;
			count = found;
		}
	}
	return best;
}

const ALIASES: Record<string, string[]> = {
	email: [
		"email",
		"e-mail",
		"mail",
		"email address",
		"이메일",
		"메일",
		"이메일주소",
		"이메일 주소",
		"메일주소",
	],
	first_name: [
		"name",
		"full name",
		"first_name",
		"first name",
		"firstname",
		"given name",
		"이름",
		"성함",
		"성명",
		"고객명",
		"담당자",
		"담당자명",
	],
	last_name: ["last_name", "last name", "lastname", "surname", "성"],
	company: ["company", "company name", "organization", "회사", "회사명", "기업명", "업체명"],
	_subject: ["subject", "title", "제목", "메일 제목"],
	_body: [
		"body",
		"template",
		"template text",
		"content",
		"message",
		"본문",
		"내용",
		"템플릿",
		"메일 본문",
	],
};

/** Best guess of which contact field each header maps to; unknown headers become custom fields. */
export function guessMapping(headers: string[]): string[] {
	const used = new Set<string>();
	return headers.map((header) => {
		const name = header
			.trim()
			.toLowerCase()
			.replace(/[_\s]+/g, " ");
		for (const [field, aliases] of Object.entries(ALIASES)) {
			if (!used.has(field) && aliases.some((alias) => alias.replace(/_/g, " ") === name)) {
				used.add(field);
				return field;
			}
		}
		return attrKey(header);
	});
}

const LOOKS_LIKE_EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

export interface CsvLayout {
	hasHeader: boolean;
	headers: string[];
	mapping: string[];
	rows: string[][];
}

/** Works out header, columns and mapping from the data itself, so a bare "name,email" file just works. */
export function inspectCsv(text: string, sampleRows = 200): CsvLayout {
	const all = parseCsv(text, sampleRows + 1);
	const first = all[0] ?? [];
	const width = Math.max(0, ...all.map((row) => row.length));
	const hasHeader = first.length > 0 && !first.some((cell) => LOOKS_LIKE_EMAIL.test(cell));
	const rows = hasHeader ? all.slice(1) : all;
	const headers = Array.from({ length: width }, (_, i) => (hasHeader && first[i]) || `${i + 1}열`);
	const mapping = hasHeader ? guessMapping(headers) : headers.map(() => "");

	if (!mapping.includes("email")) {
		const score = headers.map(
			(_, i) => rows.filter((row) => LOOKS_LIKE_EMAIL.test(row[i] ?? "")).length,
		);
		const best = score.indexOf(Math.max(0, ...score));
		if (best >= 0 && score[best] > 0) mapping[best] = "email";
	}
	if (!hasHeader) {
		const name = headers.findIndex((_, i) => mapping[i] !== "email" && rows.some((row) => row[i]));
		if (name >= 0) mapping[name] = "first_name";
		headers.forEach((_, i) => {
			if (!mapping[i]) mapping[i] = `column_${i + 1}`;
		});
	}
	return { hasHeader, headers, mapping, rows };
}

export function attrKey(header: string): string {
	return header
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "_")
		.replace(/^_+|_+$/g, "");
}
