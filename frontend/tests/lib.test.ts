import { describe, expect, it } from "vitest";
import {
  passwordStrength,
  validatePasswordClient,
} from "../src/lib/passwordStrength";
import {
  mcqMaxScoreFromQuestions,
  normalizeMarks,
  sumQuestionMarks,
} from "../src/lib/questionMarks";
import { testWindowStatus } from "../src/lib/testSchedule";

describe("passwordStrength", () => {
  it("blocks demo password and weak passwords", () => {
    expect(validatePasswordClient("changeme123")).not.toBeNull();
    expect(validatePasswordClient("short1A")).not.toBeNull();
    expect(validatePasswordClient("alllowercase1")).not.toBeNull();
    expect(validatePasswordClient("ALLUPPERCASE1")).not.toBeNull();
    expect(validatePasswordClient("NoDigitsHere")).not.toBeNull();
  });

  it("accepts strong passwords", () => {
    expect(validatePasswordClient("Campus2026!Secure")).toBeNull();
    const res = passwordStrength("Campus2026!Secure");
    expect(res.ok).toBe(true);
    expect(res.score).toBe(4);
  });
});

describe("questionMarks", () => {
  it("normalizes invalid marks to 1", () => {
    expect(normalizeMarks(undefined)).toBe(1);
    expect(normalizeMarks(-5)).toBe(1);
    expect(normalizeMarks("2.5")).toBe(2.5);
  });

  it("computes total and sampled max score", () => {
    const qs = [{ marks: 2 }, { marks: 4 }, { marks: 6 }];
    expect(sumQuestionMarks(qs)).toBe(12);
    expect(mcqMaxScoreFromQuestions(qs, null)).toBe(12);
    expect(mcqMaxScoreFromQuestions(qs, 2)).toBe(8);
  });
});

describe("testWindowStatus", () => {
  it("detects draft, upcoming, open, and closed windows", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 60_000).toISOString();

    expect(testWindowStatus({ isPublished: false })).toBe("draft");
    expect(testWindowStatus({ isPublished: true, availableFrom: future })).toBe(
      "upcoming"
    );
    expect(testWindowStatus({ isPublished: true, availableUntil: past })).toBe(
      "closed"
    );
    expect(
      testWindowStatus({
        isPublished: true,
        availableFrom: past,
        availableUntil: future,
      })
    ).toBe("open");
  });
});
