import { builtinModules } from 'node:module';
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import vue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist/', '**/coverage/', '**/test-results/', '**/playwright-report/']),
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  vue.configs['flat/recommended'],
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
      },
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: { parser: tseslint.parser },
    },
  },
  {
    files: ['packages/web/src/**'],
    languageOptions: { globals: globals.browser },
    rules: {
      // The web app runs in the browser and depends only on the server's types (for `hc`). Node
      // types are loaded by its tsconfig, because the server sources it type-checks use them.
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          // `paths` match the whole import name. Gitignore-style `patterns` would also match any
          // folder of the same name (`./components/console/Panel.vue`), so they are regexes here.
          paths: [
            {
              name: '@kanbai/server',
              message: 'Import only types from @kanbai/server (import type { AppType }).',
              allowTypeImports: true,
            },
            ...['@kanbai/core', '@kanbai/forges', 'kanbai'].map((name) => ({
              name,
              message: 'The web app depends only on @kanbai/server types.',
            })),
            // Bare names too (`path`, `fs/promises`): the Node types declare them.
            ...builtinModules.map((name) => ({
              name,
              message: 'The web app runs in the browser.',
            })),
          ],
          patterns: [
            {
              regex: '^@kanbai/(core|forges|server)/',
              message: 'The web app depends only on @kanbai/server types, from its entry point.',
            },
            { regex: '^node:', message: 'The web app runs in the browser.' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...['process', 'Buffer', 'global', '__dirname', '__filename', 'require'].map((name) => ({
          name,
          message: 'The web app runs in the browser.',
        })),
      ],
    },
  },
  {
    files: ['packages/poker-web/src/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['**/*.{js,ts}'],
    ignores: ['packages/web/src/**', 'packages/poker-web/src/**'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
);
