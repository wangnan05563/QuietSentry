export type GoldLabel = "positive" | "negative";

export interface GoldCase {
  id: string;
  label: GoldLabel;
  scene?: string;
}

export interface GoldPrediction {
  id: string;
  predicted: boolean;
  score?: number;
}

export interface GoldMetrics {
  support: number;
  positives: number;
  negatives: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  missing: number;
  precision: number;
  recall: number;
  f1: number;
  falsePositiveRate: number;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

/**
 * 计算二分类金标指标。未给出预测的样本按 false negative 计，避免“漏跑”
 * 被误算成通过；score 传入时按 threshold 转成 predicted。
 */
export function evaluateGoldSet(
  cases: GoldCase[],
  predictions: GoldPrediction[],
  threshold = 0.5,
): GoldMetrics {
  const byId = new Map(predictions.map((item) => [item.id, item]));
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let missing = 0;

  for (const item of cases) {
    const prediction = byId.get(item.id);
    const predicted = prediction
      ? prediction.score === undefined
        ? prediction.predicted
        : prediction.score >= threshold
      : false;
    if (!prediction) missing += 1;
    if (item.label === "positive" && predicted) tp += 1;
    else if (item.label === "positive") fn += 1;
    else if (predicted) fp += 1;
    else tn += 1;
  }

  const positives = tp + fn;
  const negatives = tn + fp;
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, positives);
  return {
    support: cases.length,
    positives,
    negatives,
    tp,
    fp,
    tn,
    fn,
    missing,
    precision,
    recall,
    f1: ratio(2 * precision * recall, precision + recall),
    falsePositiveRate: ratio(fp, negatives),
  };
}

/** 按场景分组计算，便于定位宝宝/作业/门口哪一类拖后腿。 */
export function evaluateGoldSetByScene(
  cases: GoldCase[],
  predictions: GoldPrediction[],
  threshold = 0.5,
): Record<string, GoldMetrics> {
  const groups = new Map<string, GoldCase[]>();
  for (const item of cases) {
    const key = item.scene ?? "unknown";
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const result: Record<string, GoldMetrics> = {};
  for (const [scene, list] of groups) {
    result[scene] = evaluateGoldSet(list, predictions, threshold);
  }
  return result;
}

/** PRD NFR-01 的 P0 门槛：Precision ≥ 85%，Recall ≥ 80%。 */
export function meetsP0Gate(metrics: GoldMetrics): boolean {
  return metrics.precision >= 0.85 && metrics.recall >= 0.8;
}
