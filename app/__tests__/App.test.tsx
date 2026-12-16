/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('react-native-webview', () => {
  const { View } = require('react-native');
  const R = require('react');
  return { WebView: R.forwardRef((p: object, _ref: unknown) => R.createElement(View, { ...p, testID: 'web' })) };
});

test('opens the bundled web app', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  const text = JSON.stringify(tree!.toJSON());
  expect(text).toContain('file:///android_asset/web/index.html');
});
