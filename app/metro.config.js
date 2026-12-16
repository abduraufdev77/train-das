const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * The app reads the line, timetable and model plan straight from the web app
 * (../web/public/data, imported as "@webdata/<file>"), so both use the same files.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const webData = path.resolve(__dirname, '../web/public/data');
const config = {
  watchFolders: [webData],
  resolver: {
    resolveRequest: (context, moduleName, platform) => {
      if (moduleName.startsWith('@webdata/')) {
        return { type: 'sourceFile', filePath: path.join(webData, moduleName.slice('@webdata/'.length)) };
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
