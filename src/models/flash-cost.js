// DeepSeek Flash CNY rates checked 2026-12-20.
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// Integer nano-yuan per token preserve even a single cache hit. Round only
// when displaying the task total, never at individual request boundaries.
const offPeak = { hit: 20, miss: 1000, output: 4000 };

// Inclusive MMDD ranges from the State Council holiday schedules.
// Weekends remain off-peak even when they are make-up workdays.
// https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
// https://www.gov.cn/zhengce/content/202611/content_7085101.htm
const holidays = {
  2026: [
    [101, 103],
    [215, 223],
    [404, 406],
    [501, 505],
    [619, 621],
    [925, 927],
    [1001, 1007],
  ],
  2027: [
    [101, 103],
    [205, 213],
    [403, 405],
    [501, 505],
    [609, 609],
    [915, 915],
    [1001, 1007],
  ],
};

function periodAt(time) {
  // Shift once, then use UTC accessors so the host timezone is irrelevant.
  const date = new Date(time + 8 * 3600000);
  const day = date.getUTCDay();
  const hour = date.getUTCHours();
  const busy = (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
  if (day === 0 || day === 6 || !busy) return 'off_peak';
  const ranges = holidays[date.getUTCFullYear()];
  if (!ranges) return 'assumed_peak';
  const md = (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  return ranges.some(([start, end]) => start <= md && md <= end) ? 'off_peak' : 'peak';
}

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

export function flashPricing(raw, time) {
  const input = raw?.prompt_tokens;
  const output = raw?.completion_tokens;
  if (!isCount(input) || !isCount(output)) return;
  const cached = raw.prompt_tokens_details?.cached_tokens;
  let hit = raw.prompt_cache_hit_tokens ?? cached;
  if (cached != null && cached !== hit) return;
  let miss = raw.prompt_cache_miss_tokens;
  // Missing cache metrics are common in older journals. Never silently
  // classify every input as uncached, or charge a second time for a hit.
  if (hit == null && isCount(miss)) hit = input - miss;
  if (miss == null && isCount(hit)) miss = input - hit;
  if (!isCount(hit) || !isCount(miss) || hit + miss !== input) return;
  const period = periodAt(time);
  const base = hit * offPeak.hit + miss * offPeak.miss + output * offPeak.output;
  const costNanoCny = base * (period === 'off_peak' ? 1 : 2);
  if (isCount(costNanoCny)) return { hit, miss, period, costNanoCny };
}
