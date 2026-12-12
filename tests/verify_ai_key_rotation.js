const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const homeworkChecker = require('../server/utils/homeworkChecker');

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-ai-pool-'));
  const samplePy = path.join(tmpDir, '01_demo.py');
  fs.writeFileSync(
    samplePy,
    '# Python loop demo homework\ntotal = 0\nfor i in range(1, 11):\n    total += i\n    print("Step", i, "sum =", total)\nprint("Final result:", total)\n',
    'utf8'
  );

  const originalFetch = global.fetch;

  try {
    // 1. Round-robin across Gemini (2 keys) + OpenAI-compatible (2 keys)
    homeworkChecker.resetAiPoolState();
    const callOrder = [];

    global.fetch = async (url, opts) => {
      const urlStr = String(url);
      let usedKey = '';
      if (urlStr.includes('generativelanguage.googleapis.com')) {
        const u = new URL(urlStr);
        usedKey = `gemini:${u.searchParams.get('key')}`;
        callOrder.push(usedKey);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ status: 'passed', score: 85, feedback: `ok from ${usedKey}` }) }] } }]
          })
        };
      }
      const authHeader = opts?.headers?.Authorization || opts?.headers?.authorization || '';
      usedKey = `openai:${authHeader.replace(/^Bearer\s+/i, '')}`;
      callOrder.push(usedKey);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ status: 'excellent', score: 94, feedback: `ok from ${usedKey}` }) } }]
        })
      };
    };

    const multiCfg = {
      enabled: true,
      aiEnabled: true,
      aiChannels: [
        {
          id: 'ch_gem',
          name: 'Gemini池',
          enabled: true,
          provider: 'gemini',
          endpoint: 'https://generativelanguage.googleapis.com/v1beta',
          model: 'gemini-2.5-flash',
          apiKeys: ['gkey-1111', 'gkey-2222']
        },
        {
          id: 'ch_oai',
          name: '中转站',
          enabled: true,
          provider: 'openai_compatible',
          endpoint: 'https://relay.example.com/v1',
          model: 'gpt-4o-mini',
          apiKeys: ['okey-3333', 'okey-4444']
        },
        {
          id: 'ch_off',
          name: '停用渠道',
          enabled: false,
          provider: 'openai_compatible',
          endpoint: 'https://disabled.example.com/v1',
          model: 'gpt-4o-mini',
          apiKeys: ['disabled-key']
        }
      ]
    };

    for (let i = 0; i < 4; i++) {
      const res = await homeworkChecker.checkSubmission({
        filePath: samplePy,
        originalName: '01_demo.py',
        config: multiCfg
      });
      assert.strictEqual(res.source, 'ai');
    }

    assert.deepStrictEqual(callOrder, [
      'gemini:gkey-1111',
      'gemini:gkey-2222',
      'openai:okey-3333',
      'openai:okey-4444'
    ], `Expected strict round-robin order, got ${JSON.stringify(callOrder)}`);
    console.log('✅ 1. 跨服务商多渠道多 Key 轮询顺序验证通过');

    // 2. 429 rate-limit failover + cooldown skipping
    homeworkChecker.resetAiPoolState();
    const failoverCalls = [];

    global.fetch = async (url, opts) => {
      const urlStr = String(url);
      if (urlStr.includes('key=gkey-1111')) {
        failoverCalls.push('gemini:gkey-1111(429)');
        return {
          ok: false,
          status: 429,
          text: async () => JSON.stringify({ error: { message: 'Resource has been exhausted (429)' } })
        };
      }
      if (urlStr.includes('key=gkey-2222')) {
        failoverCalls.push('gemini:gkey-2222(ok)');
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"status":"passed","score":88,"feedback":"failover ok"}' }] } }]
          })
        };
      }
      const authHeader = opts?.headers?.Authorization || '';
      const k = authHeader.replace(/^Bearer\s+/i, '');
      if (k === 'okey-3333') {
        failoverCalls.push('openai:okey-3333(401)');
        return {
          ok: false,
          status: 401,
          text: async () => JSON.stringify({ error: { message: 'Invalid API key' } })
        };
      }
      failoverCalls.push(`openai:${k}(ok)`);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: '{"status":"excellent","score":95,"feedback":"backup ok"}' } }]
        })
      };
    };

    // Call 1: hits gkey-1111 (429) -> fails over immediately to gkey-2222 (ok)
    const r1 = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: multiCfg });
    assert.strictEqual(r1.source, 'ai');
    assert.strictEqual(r1.detail.keyMasked, 'gkey****2222');

    // Call 2: cursor moves to gkey-2222 -> ok
    const r2 = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: multiCfg });
    assert.strictEqual(r2.detail.keyMasked, 'gkey****2222');

    // Call 3: cursor moves to okey-3333 (401) -> fails over immediately to okey-4444 (ok)
    const r3 = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: multiCfg });
    assert.strictEqual(r3.detail.keyMasked, 'okey****4444');

    // Call 4: cursor moves to okey-4444 -> ok
    const r4 = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: multiCfg });
    assert.strictEqual(r4.detail.keyMasked, 'okey****4444');

    // Call 5: cursor wraps back to gkey-1111, which is in cooldown -> skipped directly to gkey-2222!
    const r5 = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: multiCfg });
    assert.strictEqual(r5.detail.keyMasked, 'gkey****2222');
    assert(!failoverCalls.slice(-1)[0].includes('gkey-1111'), 'Cooldown key should be skipped when healthy keys exist');

    const poolStatus = homeworkChecker.getAiPoolStatus(multiCfg);
    assert.strictEqual(poolStatus.enabledChannels, 2);
    assert.strictEqual(poolStatus.totalKeys, 4);
    assert.strictEqual(poolStatus.coolingDownCount, 2);
    console.log('✅ 2. 429/401 自动冷却与即时故障切换验证通过');

    // 3. testAiConnection returns per-key breakdown
    const testRes = await homeworkChecker.testAiConnection(multiCfg);
    assert.strictEqual(testRes.total, 4);
    assert.strictEqual(testRes.okCount, 2);
    assert.strictEqual(testRes.failCount, 2);
    console.log('✅ 3. 多渠道批量连通测试汇总结果验证通过');

    // 4. Legacy single-key fallback when aiChannels is empty
    homeworkChecker.resetAiPoolState();
    let legacyHit = false;
    global.fetch = async (url, opts) => {
      legacyHit = opts?.headers?.Authorization === 'Bearer legacy-secret-key';
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: '{"status":"passed","score":82,"feedback":"legacy ok"}' } }]
        })
      };
    };
    const legacyRes = await homeworkChecker.checkSubmission({
      filePath: samplePy,
      originalName: '01_demo.py',
      config: {
        enabled: true,
        aiEnabled: true,
        aiProvider: 'openai_compatible',
        aiEndpoint: 'https://legacy.example.com/v1',
        aiModel: 'gpt-4o-mini',
        aiApiKey: 'legacy-secret-key',
        aiChannels: []
      }
    });
    assert.strictEqual(legacyHit, true);
    assert.strictEqual(legacyRes.source, 'ai');
    console.log('✅ 4. 旧版单 Key 配置向后兼容验证通过');

    // 5. Priority tiers: Priority 1 free keys run first; Priority 3 paid DeepSeek only acts as fallback
    homeworkChecker.resetAiPoolState();
    let freeCalls = 0;
    let paidCalls = 0;
    let forceFree429 = false;
    const tierHitLog = [];

    global.fetch = async (url, opts) => {
      const urlStr = String(url);
      if (urlStr.includes('deepseek.example.com')) {
        paidCalls += 1;
        tierHitLog.push('paid-deepseek');
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            choices: [{ message: { content: '{"status":"excellent","score":92,"feedback":"paid fallback"}' } }]
          })
        };
      }
      freeCalls += 1;
      const authHeader = opts?.headers?.Authorization || '';
      const k = authHeader.replace(/^Bearer\s+/i, '');
      if (forceFree429) {
        tierHitLog.push(`${k}(429)`);
        return {
          ok: false,
          status: 429,
          text: async () => JSON.stringify({ error: { message: '429 rate limit' } })
        };
      }
      tierHitLog.push(`${k}(ok)`);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: '{"status":"passed","score":86,"feedback":"free ok"}' } }]
        })
      };
    };

    const tieredCfg = {
      enabled: true,
      aiEnabled: true,
      aiChannels: [
        {
          id: 'ch_paid_first_in_list',
          name: 'DeepSeek付费兜底',
          enabled: true,
          priority: 3,
          provider: 'openai_compatible',
          endpoint: 'https://deepseek.example.com/v1',
          model: 'deepseek-chat',
          apiKeys: ['sk-paid-9999']
        },
        {
          id: 'ch_free_p1',
          name: '免费中转',
          enabled: true,
          priority: 1,
          provider: 'openai_compatible',
          endpoint: 'https://free.example.com/v1',
          model: 'gpt-4o-mini',
          apiKeys: ['free-key-1111', 'free-key-2222']
        }
      ]
    };

    for (let i = 0; i < 4; i++) {
      const res = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: tieredCfg });
      assert.strictEqual(res.source, 'ai');
      assert.strictEqual(res.detail.priority, 1);
    }
    assert.strictEqual(freeCalls, 4, 'All 4 calls must hit free Priority 1 keys');
    assert.strictEqual(paidCalls, 0, 'Paid Priority 3 fallback must get 0 calls while free tier works');
    assert.deepStrictEqual(tierHitLog, ['free-key-1111(ok)', 'free-key-2222(ok)', 'free-key-1111(ok)', 'free-key-2222(ok)']);

    // Now simulate all free keys hitting 429 -> must immediately fall back to Priority 3 paid channel
    forceFree429 = true;
    const fbRes = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: tieredCfg });
    assert.strictEqual(fbRes.detail.priority, 3);
    assert.strictEqual(fbRes.detail.channelName, 'DeepSeek付费兜底');
    assert.strictEqual(paidCalls, 1);

    // Next call while Priority 1 is in cooldown -> goes straight to Priority 3 without wasting retries on cooled free keys
    const fbRes2 = await homeworkChecker.checkSubmission({ filePath: samplePy, originalName: '01_demo.py', config: tieredCfg });
    assert.strictEqual(fbRes2.detail.priority, 3);
    assert.strictEqual(paidCalls, 2);
    console.log('✅ 5. 优先级分级（免费主力先轮询，全部限流才走付费兜底）验证通过');

    console.log('\n🎉 多渠道 AI Key 轮询测试全部通过！');
  } finally {
    global.fetch = originalFetch;
    homeworkChecker.resetAiPoolState();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ 验证失败:', err);
  process.exit(1);
});
