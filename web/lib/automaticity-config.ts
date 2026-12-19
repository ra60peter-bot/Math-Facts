// Configurable product defaults, not experimentally established optimal values.
export const AUTOMATICITY_CONFIG = {
  automaticityTargetMs: 1500,
  verySlowThresholdMs: 3000,
  attemptWindowMs: 5000, // Maximum time to begin an answer after the question appears.
  activeTrainingPromptLimit: 10,
  wrongRetry: { minimumUnrelatedQuestions: 3, minimumElapsedMs: 15000 },
  verySlowCorrectRetry: { minimumUnrelatedQuestions: 4, minimumElapsedMs: 20000 },
  slowCorrectRetry: { minimumUnrelatedQuestions: 8, minimumElapsedMs: 30000 },
  firstFastTrainingSuccessRetry: { minimumUnrelatedQuestions: 12, minimumElapsedMs: 60000 },
  fastTrainingSuccessesToFinishToday: 2,
  crossDayIntervalsDays: [1, 2, 4, 7, 14, 30],
  // A short daily round at a regular time should still qualify tomorrow.
  // A different local practice date is required as well.
  dailyToleranceMs: 30 * 60 * 1000,
  dailyChallengeFacts: 5,
  dailyChallengeQuestions: 10,
  coldSuccessesRequiredForVerification: 4,
  minimumVerificationSpanMs: 7 * 24 * 60 * 60 * 1000,
  recentAnswerPrimingWindow: 3,
  allocation: ["TRAINING", "CHECK", "NEW", "TRAINING", "CHECK", "TRAINING", "NEW", "TRAINING", "CHECK", "VARIETY"],
} as const;
export type AutomaticityConfig = typeof AUTOMATICITY_CONFIG;
