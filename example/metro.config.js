const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

// Find the project and workspace directories
const projectRoot = __dirname;
// This can be replaced with `find-yarn-workspace-root`
const listRoot = path.resolve(projectRoot, '../src');
const sharedExamplesRoot = path.resolve(projectRoot, '../examples-shared');

const adapterRoot = path.resolve(projectRoot, '../packages/synchronous-scroll/src');
const sharedRoots = [listRoot, sharedExamplesRoot, adapterRoot];
const config = getDefaultConfig(projectRoot);

// 1. Watch all files within the monorepo
config.watchFolders = sharedRoots;
// 2. Let Metro know where to resolve packages and in what order
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules'), path.resolve(listRoot, 'node_modules')];
const defaultResolveRequest = config.resolver.resolveRequest;
const listEntrypoints = {
    '@legendapp/list/animated': path.join(listRoot, 'integrations/animated'),
    '@legendapp/list/masonry': path.join(listRoot, 'masonry'),
    '@legendapp/list/masonry-react': path.join(listRoot, 'masonry-react'),
    '@legendapp/list/keyboard': path.join(listRoot, 'integrations/keyboard'),
    '@legendapp/list/react': path.join(listRoot, 'react'),
    '@legendapp/list/react-native': path.join(listRoot, 'react-native'),
    '@legendapp/list/reanimated': path.join(listRoot, 'integrations/reanimated'),
    '@legendapp/list/section-list': path.join(listRoot, 'section-list'),
};

config.resolver.resolveRequest = (context, moduleName, platform) => {
    if (moduleName.startsWith('@/') || moduleName.startsWith('~/')) {
        const root = moduleName.startsWith('@/') ? listRoot : projectRoot;
        return context.resolveRequest(context, path.join(root, moduleName.slice(2)), platform);
    }
    if (moduleName.startsWith('@examples/')) {
        const relativePath = moduleName.slice('@examples/'.length);
        const targetPath = path.join(sharedExamplesRoot, relativePath);
        return context.resolveRequest(context, targetPath, platform);
    }
    if (moduleName in listEntrypoints) {
        return context.resolveRequest(context, listEntrypoints[moduleName], platform);
    }

    // Shared source lives beside the library's development dependencies. Use the app's React and native peers.
    if (sharedRoots.some(root => context.originModulePath.startsWith(root + path.sep))) {
        return context.resolveRequest({ ...context, disableHierarchicalLookup: true }, moduleName, platform);
    }

    return defaultResolveRequest
        ? defaultResolveRequest(context, moduleName, platform)
        : context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
