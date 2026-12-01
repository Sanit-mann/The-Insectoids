import { describe, expect, it } from 'vitest';
import { copyName, gpuShareOf, judgeSpeed, judgeToolCall, nextSmaller, sameModelName, speedOf, speedPrompt, warmUpPrompt } from './check';
import { LOCAL_MODELS, type ModelOption } from './models';

const entry = (id: string) => LOCAL_MODELS.find((e) => e.id === id)!;
const opt = (id: string): ModelOption => ({ entry: entry(id), placement: 'gpu', gpuShare: 1, reason: '' });

describe('names', () => {
  it('names the app’s copy after the model', () => {
    expect(copyName('flint:40b')).toBe('insectoids-flint-40b');
    expect(copyName('mimo-v2.6:9b')).toBe('insectoids-mimo-v2-6-9b');
    expect(copyName('qwen3:latest')).toBe('insectoids-qwen3');
  });

  it('treats a missing tag as :latest', () => {
    expect(sameModelName('insectoids-flint-40b', 'insectoids-flint-40b:latest')).toBe(true);
    expect(sameModelName('qwen3:8b', 'qwen3:4b')).toBe(false);
  });
});

describe('speed', () => {
  it('turns Ollama’s counts and nanoseconds into words a second', () => {
    expect(speedOf({ evalCount: 120, evalDurationNs: 4e9, promptEvalCount: 1500, promptEvalDurationNs: 5e9, loadDurationNs: 31.24e9 })).toEqual({
      tokensPerSecond: 30,
      promptTokensPerSecond: 300,
      loadSeconds: 31.2,
    });
    expect(speedOf({ evalCount: 5, evalDurationNs: 0, promptEvalCount: 0, promptEvalDurationNs: 0, loadDurationNs: 0 }).tokensPerSecond).toBe(0);
  });

  it('passes a quick model and explains a slow one', () => {
    expect(judgeSpeed({ tokensPerSecond: 30, promptTokensPerSecond: 300, loadSeconds: 30 })).toEqual({ ok: true, why: null });
    expect(judgeSpeed({ tokensPerSecond: 3.2, promptTokensPerSecond: 300, loadSeconds: 1 }).why).toBe('It writes about 3.2 words a second on this computer; the hive needs at least 8.');
    expect(judgeSpeed({ tokensPerSecond: 20, promptTokensPerSecond: 12, loadSeconds: 1 }).why).toMatch(/reads about 12 words a second/);
  });

  it('warms up on a prompt as long as the speed test’s, but different', () => {
    expect(warmUpPrompt().length).toBeGreaterThan(speedPrompt().length * 0.8);
    expect(warmUpPrompt()).not.toBe(speedPrompt());
    expect(warmUpPrompt().slice(0, 200)).not.toBe(speedPrompt().slice(0, 200));
  });

  it('asks for a long read and a short write', () => {
    const p = speedPrompt();
    expect(p.split(/\s+/).length).toBeGreaterThan(1500);
    expect(p).toBe(speedPrompt());
  });
});

describe('the tool call', () => {
  const call = (name: string, args: unknown) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] });

  it('accepts add_numbers with 17 and 25, as numbers, strings or JSON text, in either order', () => {
    expect(judgeToolCall(call('add_numbers', { a: 17, b: 25 }))).toEqual({ ok: true, why: null });
    expect(judgeToolCall(call('add_numbers', { a: '25', b: '17' })).ok).toBe(true);
    expect(judgeToolCall(call('add_numbers', '{"a":17,"b":25}')).ok).toBe(true);
  });

  it('refuses text answers, other tools, wrong numbers and unreadable arguments', () => {
    expect(judgeToolCall({ role: 'assistant', content: '17 + 25 = 42' }).why).toMatch(/answered in text/);
    expect(judgeToolCall(call('multiply', { a: 17, b: 25 })).why).toMatch(/doesn't exist \(multiply\)/);
    expect(judgeToolCall(call('add_numbers', { a: 17, b: 52 })).why).toMatch(/wrong numbers \(17 and 52/);
    expect(judgeToolCall(call('add_numbers', '{a:17')).why).toMatch(/weren't readable/);
    expect(judgeToolCall(null).ok).toBe(false);
  });
});

describe('nextSmaller and gpuShareOf', () => {
  it('offers the next model down that fits', () => {
    const options = [opt('flint:40b'), opt('qwen3:8b'), opt('qwen3:4b')];
    expect(nextSmaller({ options }, 'flint:40b')?.id).toBe('qwen3:8b');
    expect(nextSmaller({ options }, 'qwen3:8b')?.id).toBe('qwen3:4b');
    expect(nextSmaller({ options }, 'qwen3:4b')).toBeNull();
    expect(nextSmaller({ options }, 'devstral:24b')).toBeNull();
  });

  it('reads the graphics card share from /api/ps', () => {
    expect(gpuShareOf(21.6e9, 5.6e9)).toBe(0.26);
    expect(gpuShareOf(7e9, 9e9)).toBe(1);
    expect(gpuShareOf(0, 0)).toBe(0);
  });
});
