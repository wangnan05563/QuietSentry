import { describe, expect, it } from "vitest";
import {
  evaluateGoldSet,
  evaluateGoldSetByScene,
  meetsP0Gate,
  type GoldCase,
  type GoldPrediction,
} from "./goldEval";

const cases: GoldCase[] = [
  { id: "a", label: "positive", scene: "door" },
  { id: "b", label: "positive", scene: "door" },
  { id: "c", label: "negative", scene: "door" },
  { id: "d", label: "negative", scene: "homework" },
  { id: "e", label: "positive", scene: "baby" },
];

describe("evaluateGoldSet", () => {
  it("computes precision/recall/F1 and false positive rate", () => {
    const predictions: GoldPrediction[] = [
      { id: "a", predicted: true },
      { id: "b", predicted: false },
      { id: "c", predicted: true },
      { id: "d", predicted: false },
      { id: "e", predicted: true },
    ];
    const m = evaluateGoldSet(cases, predictions);
    expect(m).toMatchObject({ tp: 2, fp: 1, tn: 1, fn: 1, missing: 0 });
    expect(m.precision).toBeCloseTo(2 / 3);
    expect(m.recall).toBeCloseTo(2 / 3);
    expect(m.f1).toBeCloseTo(2 / 3);
    expect(m.falsePositiveRate).toBeCloseTo(0.5);
    expect(meetsP0Gate(m)).toBe(false);
  });

  it("counts missing predictions as false negatives", () => {
    const m = evaluateGoldSet(cases, [{ id: "c", predicted: false }]);
    expect(m.tp).toBe(0);
    expect(m.fn).toBe(3);
    expect(m.tn).toBe(2);
    expect(m.missing).toBe(4);
  });

  it("applies score threshold when score is present", () => {
    const predictions: GoldPrediction[] = [
      { id: "a", predicted: false, score: 0.9 },
      { id: "b", predicted: false, score: 0.2 },
      { id: "c", predicted: true, score: 0.1 },
      { id: "d", predicted: true, score: 0.8 },
      { id: "e", predicted: false, score: 0.7 },
    ];
    const m = evaluateGoldSet(cases, predictions, 0.6);
    expect(m).toMatchObject({ tp: 2, fp: 1, tn: 1, fn: 1 });
  });

  it("handles an empty set without dividing by zero", () => {
    const m = evaluateGoldSet([], []);
    expect(m.support).toBe(0);
    expect(m.precision).toBe(0);
    expect(m.recall).toBe(0);
    expect(m.falsePositiveRate).toBe(0);
  });

  it("passes the P0 gate only when precision >= 85% and recall >= 80%", () => {
    const m = evaluateGoldSet(cases, [
      { id: "a", predicted: true },
      { id: "b", predicted: true },
      { id: "c", predicted: false },
      { id: "d", predicted: false },
      { id: "e", predicted: true },
    ]);
    expect(m.precision).toBe(1);
    expect(m.recall).toBe(1);
    expect(meetsP0Gate(m)).toBe(true);
  });

  it("groups metrics by scene", () => {
    const grouped = evaluateGoldSetByScene(cases, [
      { id: "a", predicted: true },
      { id: "b", predicted: false },
      { id: "c", predicted: false },
      { id: "d", predicted: false },
      { id: "e", predicted: true },
    ]);
    expect(grouped.door.support).toBe(3);
    expect(grouped.baby.recall).toBe(1);
    expect(grouped.homework.falsePositiveRate).toBe(0);
  });
});
