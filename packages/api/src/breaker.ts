// 예산 초과 차단기. AWS Budgets가 실제 비용이 예산을 넘었다고 SNS로 알리면, CloudFront 배포를 꺼서 요청을 받지 않게 한다.
// 배포를 끄면 웹앱, API, 캘린더 피드가 모두 멈추고 요청 요금도 멈춘다. 다시 켜는 방법은 docs/monitoring.md에 있다.
// 이유와 한계는 docs/decisions/0005-budget-breaker.md에 있다.
import {
  CloudFrontClient,
  GetDistributionConfigCommand,
  UpdateDistributionCommand,
  type GetDistributionConfigCommandOutput,
} from '@aws-sdk/client-cloudfront';

/** 테스트에서 가짜 클라이언트를 넣으려고 필요한 모양만 뽑는다. */
export interface CloudFrontLike {
  send(
    command: GetDistributionConfigCommand | UpdateDistributionCommand,
  ): Promise<Pick<GetDistributionConfigCommandOutput, 'ETag' | 'DistributionConfig'>>;
}

export type BreakerResult = 'disabled' | 'already-disabled';

/**
 * 배포를 끈다. CloudFront는 설정 전체를 다시 보내야 고칠 수 있어서, 지금 설정을 읽고 Enabled만 바꿔 보낸다.
 * ETag를 IfMatch로 넘겨서, 읽은 뒤 다른 곳에서 설정이 바뀌었으면 덮어쓰지 않고 실패한다.
 */
export async function disableDistribution(client: CloudFrontLike, id: string): Promise<BreakerResult> {
  const current = await client.send(new GetDistributionConfigCommand({ Id: id }));
  const config = current.DistributionConfig;
  if (!config || !current.ETag) throw new Error(`CloudFront 배포 설정을 읽지 못했습니다: ${id}`);
  if (!config.Enabled) return 'already-disabled';
  await client.send(new UpdateDistributionCommand({ Id: id, IfMatch: current.ETag, DistributionConfig: { ...config, Enabled: false } }));
  return 'disabled';
}

/** SNS가 넘기는 이벤트 중 로그에 남길 부분만 */
interface SnsEvent {
  Records?: { Sns?: { Subject?: string | null; TopicArn?: string } }[];
}

// CloudFront API는 전역 서비스라 us-east-1 엔드포인트로 부른다.
const client = new CloudFrontClient({ region: 'us-east-1' });

export async function handler(event: SnsEvent): Promise<{ result: BreakerResult }> {
  const id = process.env['DISTRIBUTION_ID'];
  if (!id) throw new Error('DISTRIBUTION_ID가 없습니다.');
  const result = await disableDistribution(client, id);
  // 알림 제목에는 예산 이름과 넘은 비율만 들어 있다.
  console.warn('Budget breaker', { result, subject: event.Records?.[0]?.Sns?.Subject ?? null });
  return { result };
}
