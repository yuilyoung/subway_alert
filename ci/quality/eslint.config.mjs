import js from "@eslint/js";
import hooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default [
  {
    files: ["**/*.{js,cjs,jsx,mjs}"],
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "error",
    },
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: {
        ...globals.commonjs,
        __DEV__: "readonly",
        AbortController: "readonly",
        URL: "readonly",
        fetch: "readonly",
        clearTimeout: "readonly",
        setTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        console: "readonly",
      },
    },
    plugins: { "react-hooks": hooks },
    rules: {
      ...js.configs.recommended.rules,
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": ["error", { caughtErrorsIgnorePattern: "^_$" }],
      "no-promise-executor-return": "error",
      "no-unreachable-loop": "error",
      "no-trailing-spaces": "error",
    },
  },
  {
    files: ["mobile/src/**"],
    languageOptions: { globals: { performance: "readonly" } },
  },
  {
    files: [
      "mobile/test/**",
      "mobile/integration/**",
      "mobile/plugins/**",
      "mobile/app.config.js",
      "ci/**",
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["deploy/cloud-pilot/sample-worker.mjs"],
    languageOptions: { globals: globals.worker },
  },
  {
    files: ["deploy/cloud-pilot/sample-worker.test.mjs"],
    languageOptions: { globals: globals.node },
  },
];
