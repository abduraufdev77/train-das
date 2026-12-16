module.exports = {
  preset: '@react-native/jest-preset',
  // the web app's data folder, as metro.config.js maps it
  moduleNameMapper: { '^@webdata/(.*)$': '<rootDir>/../web/public/data/$1' },
};
