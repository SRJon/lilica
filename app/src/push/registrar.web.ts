import { carregarFirebase } from './firebase.web';
import { usarPlataforma } from './registro';

// O Expo troca cada variável pelo valor no build, e só reconhece o nome escrito por inteiro.
const config = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY ?? '',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ?? '',
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_SENDER_ID ?? '',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID ?? '',
};
const vapidKey = process.env.EXPO_PUBLIC_FIREBASE_VAPID ?? '';
const configurado = Boolean(vapidKey) && Object.values(config).every(Boolean);

let ouvindo = false;

usarPlataforma({
  nome: 'web',
  disponivel: () =>
    configurado && 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis,
  preparar: async () => undefined,
  async lerPermissao() {
    if (Notification.permission === 'granted') return 'dada';
    return Notification.permission === 'denied' ? 'negada' : 'a_pedir';
  },
  pedirPermissao: async () => (await Notification.requestPermission()) === 'granted',
  obterToken,
  // Sem o Firebase: `deleteToken` tentaria instalar o service worker padrão dele, que não existe aqui.
  // Encerrada a assinatura, o token morre, e o próximo registro cria outro.
  async apagarToken() {
    const registro = await navigator.serviceWorker.getRegistration('/');
    await (await registro?.pushManager.getSubscription())?.unsubscribe();
  },
  // O Firebase da web não avisa a troca. Cada abertura do app pede o token e envia o atual.
  aoTrocarToken: () => undefined,
});

async function obterToken(): Promise<string | undefined> {
  const [{ initializeApp }, { getMessaging, getToken, isSupported, onMessage }] = await carregarFirebase();
  if (!(await isSupported())) return undefined;
  await navigator.serviceWorker.register(`/avisos-sw.js?${new URLSearchParams(config)}`, { scope: '/', updateViaCache: 'none' });
  const registro = await navigator.serviceWorker.ready;
  const mensagens = getMessaging(initializeApp(config));
  if (!ouvindo) {
    ouvindo = true;
    // Com o app visível, o Firebase entrega à página e não mostra nada.
    onMessage(mensagens, ({ messageId, notification, data }) => {
      void registro.showNotification(notification?.title ?? 'Lilica', {
        body: notification?.body,
        icon: '/icone-192.png',
        // Duas abas abertas recebem a mesma mensagem: com a mesma marca, aparece um aviso só.
        tag: messageId,
        data: { tipo: data?.tipo },
      });
    });
  }
  return getToken(mensagens, { vapidKey, serviceWorkerRegistration: registro });
}

// No iPhone e no iPad, o push só existe com a web instalada na Tela de Início.
export function precisaInstalar(): boolean {
  if (!configurado || 'PushManager' in globalThis) return false;
  const { userAgent, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1);
}

export { desligarAparelho, manterRegistro, registrarAparelho, retomarRegistro, situacaoDosAvisos } from './registro';
export type { ResultadoRegistro, Situacao } from './registro';
