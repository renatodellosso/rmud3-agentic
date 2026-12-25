module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  transform: { "^.+\\.tsx?$": "<rootDir>/../../scripts/jest-transform.cjs" },
  extensionsToTreatAsEsm: [".ts"],
};
