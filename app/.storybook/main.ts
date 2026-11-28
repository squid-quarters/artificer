import type { StorybookConfig } from "@storybook/sveltekit";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Resolve presets from this workspace even when npm installs them below app/.
const presetPackage = (name: string) =>
  dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`)));

const config: StorybookConfig = {
  stories: ["../src/**/*.mdx", "../src/**/*.stories.@(js|ts|svelte)"],
  addons: [
    presetPackage("@storybook/addon-docs"),
    presetPackage("@storybook/addon-svelte-csf"),
    presetPackage("@storybook/addon-vitest"),
    presetPackage("@chromatic-com/storybook"),
  ],
  framework: {
    name: presetPackage("@storybook/sveltekit"),
    options: {},
  },
};

export default config;
