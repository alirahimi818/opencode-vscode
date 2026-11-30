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
      // `any` nur an explizit dokumentierten SDK-Grenzen (eslint-disable inline)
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
    // Node-Buildskripte: Node-Globalen, console erlaubt
    rules: {
      "no-undef": "off",
      "no-console": "off"
    }
  }
);
