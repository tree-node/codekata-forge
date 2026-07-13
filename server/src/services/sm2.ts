// SM-2 間隔反復アルゴリズム
// https://en.wikipedia.org/wiki/SuperMemo#Description_of_SM-2_algorithm
// 品質評価は 1〜5 の5段階(UI仕様)。3以上を「合格」として扱う。

export interface Sm2State {
  repetition: number;
  interval: number; // 日数
  easinessFactor: number;
}

/** 初回不正解時の状態: 翌日復習 */
export function initialSm2State(): Sm2State {
  return { repetition: 1, interval: 1, easinessFactor: 2.5 };
}

export function applySm2(prev: Sm2State, quality: number): Sm2State {
  if (!Number.isInteger(quality) || quality < 1 || quality > 5) {
    throw new Error(`quality must be an integer between 1 and 5, got ${quality}`);
  }
  const easinessFactor = Math.max(
    1.3,
    prev.easinessFactor + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02),
  );
  if (quality <= 2) {
    // 不合格: interval をリセット
    return { repetition: 1, interval: 1, easinessFactor };
  }
  const repetition = prev.repetition + 1;
  const interval =
    repetition === 1 ? 1 : repetition === 2 ? 6 : Math.round(prev.interval * easinessFactor);
  return { repetition, interval, easinessFactor };
}

/** UTC基準の YYYY-MM-DD */
export function toDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return toDateString(d);
}
