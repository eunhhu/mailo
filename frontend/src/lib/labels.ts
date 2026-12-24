import type { CampaignStatus, ConnectionHealth, MessageStatus, Stream } from "@shared/types";
import type { Tone } from "../ui/kit";

export const STREAM: Record<Stream, string> = {
	transactional: "트랜잭션",
	marketing: "마케팅",
	cold: "콜드",
};

export const STREAM_HELP: Record<Stream, string> = {
	transactional: "주문 확인, 비밀번호 재설정처럼 받는 사람이 요청한 메일",
	marketing: "수신에 동의한 사람에게 보내는 소식과 안내",
	cold: "아직 관계가 없는 사람에게 처음 보내는 제안",
};

export const MESSAGE_STATUS: Record<MessageStatus, { label: string; tone: Tone }> = {
	queued: { label: "대기", tone: "neutral" },
	sending: { label: "발송 중", tone: "accent" },
	sent: { label: "발송됨", tone: "accent" },
	delivered: { label: "전달됨", tone: "good" },
	bounced: { label: "반송", tone: "bad" },
	complained: { label: "스팸 신고", tone: "bad" },
	failed: { label: "실패", tone: "bad" },
	suppressed: { label: "차단됨", tone: "neutral" },
	cancelled: { label: "취소됨", tone: "neutral" },
	uncertain: { label: "확인 필요", tone: "warn" },
};

export const CAMPAIGN_STATUS: Record<CampaignStatus, { label: string; tone: Tone }> = {
	draft: { label: "작성 중", tone: "neutral" },
	scheduled: { label: "예약됨", tone: "accent" },
	running: { label: "진행 중", tone: "accent" },
	paused: { label: "일시정지", tone: "warn" },
	completed: { label: "완료", tone: "good" },
	archived: { label: "중단함", tone: "neutral" },
};

export const HEALTH: Record<ConnectionHealth, { label: string; tone: Tone }> = {
	healthy: { label: "정상", tone: "good" },
	cooling: { label: "잠시 대기", tone: "warn" },
	failing: { label: "확인 필요", tone: "bad" },
	paused: { label: "꺼짐", tone: "neutral" },
};

export const EVENT: Record<string, string> = {
	accepted: "접수",
	delivered: "전달",
	deferred: "지연",
	bounced: "반송",
	soft_bounced: "일시 반송",
	complained: "스팸 신고",
	unsubscribed: "수신거부",
	opened: "열람",
	clicked: "클릭",
	failed: "실패",
};

export const OUTCOME: Record<string, string> = {
	accepted: "접수됨",
	split: "묶음에서 문제를 찾는 중",
	recipient: "수신자 문제",
	message: "내용 문제",
	sender: "발신 주소 문제",
	auth: "인증 실패",
	quota: "한도 초과",
	rate_limited: "속도 제한",
	transient: "일시 장애",
	unknown: "결과 불명",
};

export const PERSON_STATUS: Record<string, { label: string; tone: Tone }> = {
	active: { label: "진행 중", tone: "accent" },
	waiting: { label: "발송 대기", tone: "accent" },
	completed: { label: "완료", tone: "good" },
	replied: { label: "답장함", tone: "good" },
	unsubscribed: { label: "수신거부", tone: "neutral" },
	bounced: { label: "반송", tone: "bad" },
	failed: { label: "실패", tone: "bad" },
	suppressed: { label: "차단됨", tone: "neutral" },
	skipped: { label: "건너뜀", tone: "warn" },
	stopped: { label: "중단됨", tone: "neutral" },
};

export const CONTACT_STATUS: Record<string, { label: string; tone: Tone }> = {
	active: { label: "발송 가능", tone: "good" },
	unsubscribed: { label: "수신거부", tone: "neutral" },
	bounced: { label: "반송", tone: "bad" },
	complained: { label: "스팸 신고", tone: "bad" },
};

export const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
