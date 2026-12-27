// US dollars per million tokens for deepseek-flash, off-peak; peak hours cost double.
// From https://api-docs.deepseek.com/quick_start/pricing, checked 2026-12-27. Update when prices change.
const PRICE = { cached: 0.003, input: 0.15, output: 0.6 };

/** Estimated cost of one request in millionths of a dollar. Chinese public holidays are off-peak but not known here. */
export function costOf(usage, at = new Date()) {
  const input = usage?.prompt_tokens ?? 0, cached = Math.min(input, usage?.prompt_cache_hit_tokens ?? 0), hour = at.getUTCHours();
  const peak = at.getUTCDay() % 6 !== 0 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
  return Math.round((cached * PRICE.cached + (input - cached) * PRICE.input + (usage?.completion_tokens ?? 0) * PRICE.output) * (peak ? 2 : 1));
}

/** Returns ask({system, user, history?, image?}) -> { text, tokens, input, output, cost }, or null when no key is configured. */
export function deepseek(key, fetcher = fetch) {
  if (!key) return null;
  return async ({ system, user, history = [], image, maxTokens = 500 }) => {
    const res = await fetcher('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(25000),
      body: JSON.stringify({
        model: 'deepseek-flash',
        thinking: { type: 'disabled' }, // on by default, and would multiply the tokens used
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: image
          ? [{ type: 'text', text: user }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image}` } }] : user }],
      }),
    });
    // The status is enough to diagnose; the body is not logged.
    if (!res.ok) throw new Error(`DeepSeek answered ${res.status}`);
    const out = await res.json();
    return { text: out.choices?.[0]?.message?.content ?? '', tokens: out.usage?.total_tokens ?? 0,
      input: out.usage?.prompt_tokens ?? 0, output: out.usage?.completion_tokens ?? 0, cost: costOf(out.usage) };
  };
}
