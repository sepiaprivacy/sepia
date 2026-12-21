// Metro in the pnpm workspace. Expo's default config already detects the monorepo (watches the workspace root,
// follows pnpm's symlinks, honours package "exports"); see https://docs.expo.dev/guides/monorepos/.
// We only make the two lookups explicit so a hoisting change in pnpm cannot break resolution.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('node:path')

const projectRoot = __dirname
const workspaceRoot = path.resolve(projectRoot, '../..')

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(projectRoot)

// @brokerhub/core and @brokerhub/contracts ship TypeScript source from packages/*.
config.watchFolders = Array.from(new Set([...(config.watchFolders ?? []), workspaceRoot]))
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules'), path.resolve(workspaceRoot, 'node_modules')]

module.exports = config
