import { existsSync } from 'fs';
import { join } from 'path';
import { ExpoConfig, ConfigContext } from 'expo/config';

// google-services.json é segredo local: entra só quando o arquivo existe.
const temGoogleServices = existsSync(join(__dirname, 'google-services.json'));

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Lilica',
  slug: 'lilica',
  version: '1.0.0',
  orientation: 'portrait',
  icon: './assets/icone.png',
  userInterfaceStyle: 'automatic',
  newArchEnabled: true,
  scheme: 'lilica',
  splash: {
    image: './assets/icone.png',
    resizeMode: 'contain',
    backgroundColor: '#F1F5FB',
  },
  android: {
    package: 'io.github.srjon.lilica',
    // A fila guarda registro de cuidado: o Android não copia isso para a conta Google.
    allowBackup: false,
    adaptiveIcon: {
      foregroundImage: './assets/icone.png',
      backgroundColor: '#F1F5FB',
    },
    edgeToEdgeEnabled: true,
    permissions: ['POST_NOTIFICATIONS'],
    // O modelo do Expo pede estas três, e o app não usa nenhuma.
    blockedPermissions: [
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ],
    ...(temGoogleServices
      ? { googleServicesFile: './google-services.json' }
      : {}),
  },
  web: {
    bundler: 'metro',
    output: 'single',
    // Idioma do <html>: o leitor de tela escolhe a voz por ele.
    lang: 'pt-BR',
    favicon: './assets/icone.png',
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    // Canal padrão do FCM, igual ao que o servidor envia. Quem cria o canal é src/push/registrar.ts.
    ['expo-notifications', { defaultChannel: 'avisos' }],
    'expo-font',
  ],
});
