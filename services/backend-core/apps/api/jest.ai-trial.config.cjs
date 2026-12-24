// RTV-95: the config of the free questions trial, and of nothing else. The trial is not a spec, so the
// normal run (`jest.config.cjs`) never finds it. Runbook: docs/operations/ai-free-question-trial.md.
const { transform, moduleNameMapper, moduleFileExtensions } = require("./jest.config.cjs");

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: "node",
  rootDir: ".",
  testMatch: ["<rootDir>/test/ai/eval/free-questions/trial/run-trial.ts"],
  transform,
  moduleNameMapper,
  moduleFileExtensions,
  // Three passes of about 110 questions, with the pauses between them.
  testTimeout: 60 * 60 * 1000,
};
