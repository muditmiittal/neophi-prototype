import type { CapacitorConfig } from '@capacitor/cli';
import product from './app.config.json';

const config: CapacitorConfig = {
  appId: 'com.neophi.prototype',
  appName: product.appName,
  webDir: 'dist-mobile',
  android: { adjustMarginsForEdgeToEdge: 'auto' },
  ios: { preferredContentMode: 'mobile' },
};

export default config;
