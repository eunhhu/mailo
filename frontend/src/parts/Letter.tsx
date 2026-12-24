import type { JSX } from "solid-js";
import { Show } from "solid-js";
import { MailFrame } from "../ui/kit";

/** A finished mail, exactly as rendered for one recipient. */
export function Letter(props: {
	from: string;
	to: string;
	subject: string;
	html: string;
	footer?: JSX.Element;
}) {
	return (
		<article class="letter">
			<div class="airmail" />
			<dl class="letter-head">
				<dt>보낸 사람</dt>
				<dd>{props.from}</dd>
				<dt>받는 사람</dt>
				<dd>{props.to}</dd>
				<dt>제목</dt>
				<dd class="subject">{props.subject || "제목 없음"}</dd>
			</dl>
			<MailFrame html={props.html} title={`${props.to}에게 보낼 메일 미리보기`} />
			<Show when={props.footer}>{(footer) => <div class="letter-nav">{footer()}</div>}</Show>
		</article>
	);
}
