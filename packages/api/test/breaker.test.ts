import { describe, expect, it } from 'vitest';
import { GetDistributionConfigCommand, type DistributionConfig } from '@aws-sdk/client-cloudfront';
import { disableDistribution, type CloudFrontLike } from '../src/breaker';

function fakeCloudFront(enabled: boolean) {
  const sent: { name: string; input: unknown }[] = [];
  const client: CloudFrontLike = {
    async send(command) {
      const isGet = command instanceof GetDistributionConfigCommand;
      sent.push({ name: isGet ? 'get' : 'update', input: command.input });
      // 실제 설정에는 오리진과 동작이 더 있다. 끄는 함수가 Enabled 말고는 건드리지 않는지만 본다.
      const config = { Enabled: enabled, Comment: 'albapay', CallerReference: 'ref' } as DistributionConfig;
      return isGet ? { ETag: 'E1', DistributionConfig: config } : { ETag: 'E2' };
    },
  };
  return { client, sent };
}

describe('disableDistribution', () => {
  it('turns the distribution off and keeps the rest of its config', async () => {
    const { client, sent } = fakeCloudFront(true);
    expect(await disableDistribution(client, 'EDIST')).toBe('disabled');
    expect(sent).toEqual([
      { name: 'get', input: { Id: 'EDIST' } },
      {
        name: 'update',
        input: { Id: 'EDIST', IfMatch: 'E1', DistributionConfig: { Enabled: false, Comment: 'albapay', CallerReference: 'ref' } },
      },
    ]);
  });

  it('does nothing when the distribution is already off', async () => {
    const { client, sent } = fakeCloudFront(false);
    expect(await disableDistribution(client, 'EDIST')).toBe('already-disabled');
    expect(sent.map((call) => call.name)).toEqual(['get']);
  });
});
