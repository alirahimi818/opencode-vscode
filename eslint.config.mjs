import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "*.vsix"]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // `any` only at explicitly documented SDK boundaries (inline eslint-disable)
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }
      ],
      "no-console": ["error", { allow: ["warn", "error"] }]
    }
  },
  {
    files: ["**/*.mjs"],
    // Node build scripts: Node globals, console allowed
    rules: {
      "no-undef": "off",
      "no-console": "off"
    }
  }
);
