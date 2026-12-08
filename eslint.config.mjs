import firebaseRulesPlugin from "@firebase/eslint-plugin-security-rules";

export default [
  {
    ignores: [
      "dist/**/*",
      "node_modules/**/*",
      "test_extract2/**/*",
      "src/**/*",
      "electron/**/*",
      "server/**/*",
      "scripts/**/*",
      "cli/**/*",
      "mcp/**/*",
      "docs/**/*"
    ]
  },
  firebaseRulesPlugin.configs["flat/recommended"]
];
