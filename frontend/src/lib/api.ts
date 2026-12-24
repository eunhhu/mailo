export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly body: Record<string, unknown>,
	) {
		super(message);
	}
}

let onSignedOut = () => {};
export function handleSignedOut(fn: () => void): void {
	onSignedOut = fn;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
	let response: Response;
	try {
		response = await fetch(path, {
			method,
			credentials: "same-origin",
			headers: body === undefined ? undefined : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	} catch {
		throw new ApiError("서버에 연결할 수 없습니다. 서버가 켜져 있는지 확인하세요", 0, {});
	}
	const data = await response.json().catch(() => ({}));
	if (!response.ok) {
		if (response.status === 401 && !path.startsWith("/api/auth/")) onSignedOut();
		throw new ApiError(
			data.error ?? `요청에 실패했습니다 (${response.status})`,
			response.status,
			data,
		);
	}
	return data as T;
}

export const api = {
	get: <T>(path: string) => request<T>("GET", path),
	post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
	put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
	patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
	del: <T>(path: string) => request<T>("DELETE", path),
};

export function query(params: Record<string, string | number | undefined>): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params))
		if (value !== undefined && value !== "") search.set(key, String(value));
	const text = search.toString();
	return text ? `?${text}` : "";
}
