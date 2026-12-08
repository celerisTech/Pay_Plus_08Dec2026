import type { CapacitorConfig } from '@capacitor/cli';

const serverUrl = process.env.CAPACITOR_SERVER_URL;
const isHttp = serverUrl ? serverUrl.startsWith('http://') : false;

const config: CapacitorConfig = {
  appId: 'com.celeris.payplus',
  appName: 'Pay+',
  webDir: 'out',
  server: {
    url: serverUrl || undefined,
    cleartext: isHttp
  }
};

export default config;
