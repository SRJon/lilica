import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { usarPlataforma } from './registro';

const CANAL = 'avisos';

// Com o app aberto, o aviso aparece como banner e não some sozinho.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

usarPlataforma({
  nome: 'android',
  disponivel: () => Platform.OS === 'android',
  async preparar() {
    await Notifications.setNotificationChannelAsync(CANAL, {
      name: 'Avisos',
      importance: Notifications.AndroidImportance.HIGH,
      // Na tela bloqueada, chega o aviso mas o texto fica escondido.
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    });
  },
  async lerPermissao() {
    const { status, canAskAgain } = await Notifications.getPermissionsAsync();
    if (status === Notifications.PermissionStatus.GRANTED) return 'dada';
    return status === Notifications.PermissionStatus.DENIED && !canAskAgain ? 'negada' : 'a_pedir';
  },
  async pedirPermissao() {
    const { status } = await Notifications.requestPermissionsAsync();
    return status === Notifications.PermissionStatus.GRANTED;
  },
  async obterToken() {
    const { data } = await Notifications.getDevicePushTokenAsync();
    return typeof data === 'string' ? data : undefined;
  },
  apagarToken: () => Notifications.unregisterForNotificationsAsync(),
  aoTrocarToken(ouvinte) {
    Notifications.addPushTokenListener(({ data }) => ouvinte(data));
  },
});

export { desligarAparelho, manterRegistro, registrarAparelho, retomarRegistro, situacaoDosAvisos } from './registro';
export type { ResultadoRegistro, Situacao } from './registro';

// Só a web do iPhone precisa.
export const precisaInstalar = () => false;
