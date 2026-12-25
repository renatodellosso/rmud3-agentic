module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  transform: { "^.+\\.tsx?$": "<rootDir>/../../scripts/jest-transform.cjs" },
  extensionsToTreatAsEsm: [".ts"],
  moduleNameMapper: { "^@rmud3/core/(.*)$": "<rootDir>/../core/src/$1" },
};
