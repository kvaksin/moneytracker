/** Returns ask({system, user, history?, image?}) -> { text, tokens }, or null when no key is configured. */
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
    return { text: out.choices?.[0]?.message?.content ?? '', tokens: out.usage?.total_tokens ?? 0 };
  };
}
