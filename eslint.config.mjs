import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules", ".vercel"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  // Tests and the seed script drive loosely typed JSON; `any` is tolerated there, never in src.
  { files: ["tests/**", "scripts/**"], rules: { "@typescript-eslint/no-explicit-any": "off" } },
);
