import type { Campaign } from "@shared/types";
import { A } from "@solidjs/router";
import { For, Show, createSignal } from "solid-js";
import { ago, count, percent } from "../lib/format";
import { CAMPAIGN_STATUS, STREAM } from "../lib/labels";
import { useQuery } from "../lib/query";
import { Badge, Empty, LinkButton, Notice, PageHead, Skeleton } from "../ui/kit";

const TABS = [
	{ id: "live", label: "진행 중", match: ["running", "scheduled", "paused"] },
	{ id: "draft", label: "작성 중", match: ["draft"] },
	{ id: "done", label: "끝난 캠페인", match: ["completed", "archived"] },
];

export function CampaignBadge(props: { campaign: Campaign }) {
	const place = () => props.campaign.waitingFor?.length ?? 0;
	const status = () => CAMPAIGN_STATUS[props.campaign.status];
	return (
		<Badge tone={place() ? "neutral" : status().tone}>
			{place() ? `순서 대기 (앞에 ${place()}건)` : status().label}
		</Badge>
	);
}

/** Without a webhook nothing is ever reported, and "0% delivered" would read as a failure. */
function reported({ stats }: Campaign, part: number): string {
	const heard = stats.delivered + stats.bounced + stats.complained > 0;
	return heard ? percent(part, stats.sent) : "–";
}

export function CampaignTable(props: { campaigns: Campaign[] }) {
	return (
		<div class="panel table-wrap">
			<table class="table">
				<thead>
					<tr>
						<th>이름</th>
						<th>상태</th>
						<th class="num">발송</th>
						<th class="num hide-s">전달</th>
						<th class="num hide-s">답장</th>
						<th class="num hide-s">반송</th>
					</tr>
				</thead>
				<tbody>
					<For each={props.campaigns}>
						{(campaign) => (
							<tr>
								<td>
									<A
										class="cell-link"
										href={
											campaign.status === "draft"
												? `/campaigns/${campaign.id}/edit`
												: `/campaigns/${campaign.id}`
										}
									>
										{campaign.name}
									</A>
									<span class="second">
										{STREAM[campaign.stream]} ·{" "}
										{campaign.steps.length > 1 ? `${campaign.steps.length}단계 · ` : ""}
										{ago(campaign.launchedAt ?? campaign.createdAt)}
									</span>
								</td>
								<td class="nowrap">
									<CampaignBadge campaign={campaign} />
								</td>
								<td class="num">
									{count(campaign.stats.sent)}
									<Show when={campaign.steps.length === 1 && campaign.stats.enrolled}>
										{" "}
										/ {count(campaign.stats.enrolled)}
									</Show>
								</td>
								<td class="num hide-s">{reported(campaign, campaign.stats.delivered)}</td>
								<td class="num hide-s">{percent(campaign.stats.replied, campaign.stats.sent)}</td>
								<td class="num hide-s">{reported(campaign, campaign.stats.bounced)}</td>
							</tr>
						)}
					</For>
				</tbody>
			</table>
		</div>
	);
}

export function Campaigns() {
	const campaigns = useQuery<Campaign[]>(() => "/api/campaigns", ["campaigns", "messages"]);
	const [picked, setPicked] = createSignal<string | null>(null);
	const inTab = (id: string) =>
		campaigns
			.data()
			?.filter((item) => TABS.find((tab) => tab.id === id)?.match.includes(item.status)) ?? [];
	// Opens on whichever tab has something to show.
	const tab = () => picked() ?? TABS.find((item) => inTab(item.id).length > 0)?.id ?? "live";
	return (
		<div>
			<PageHead title="캠페인" sub="명단에 한 번 보내거나, 답장이 올 때까지 여러 번 이어 보냅니다.">
				<LinkButton href="/send" icon="upload">
					CSV로 발송
				</LinkButton>
				<LinkButton href="/campaigns/new" variant="primary" icon="plus">
					시퀀스 만들기
				</LinkButton>
			</PageHead>
			<Show when={campaigns.error()}>
				<Notice tone="bad">{campaigns.error()}</Notice>
			</Show>
			<Show when={campaigns.data()} fallback={<Skeleton />}>
				<div class="tabs" role="tablist">
					<For each={TABS}>
						{(item) => (
							<button
								type="button"
								role="tab"
								aria-selected={tab() === item.id}
								onClick={() => setPicked(item.id)}
							>
								{item.label} {inTab(item.id).length || ""}
							</button>
						)}
					</For>
				</div>
				<Show
					when={inTab(tab()).length > 0}
					fallback={
						<div class="panel">
							<Empty
								title={
									tab() === "live"
										? "진행 중인 캠페인이 없습니다"
										: tab() === "draft"
											? "작성 중인 캠페인이 없습니다"
											: "끝난 캠페인이 없습니다"
								}
							>
								명단이 CSV로 있다면 ‘CSV로 발송’이 가장 빠릅니다. 후속 메일까지 이어 보내려면
								시퀀스를 만드세요.
							</Empty>
						</div>
					}
				>
					<CampaignTable campaigns={inTab(tab())} />
				</Show>
			</Show>
		</div>
	);
}
