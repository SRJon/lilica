import { initializeApp } from 'firebase/app';
import { getMessaging } from 'firebase/messaging/sw';
import { rotaDoAviso } from './rotas';

// Fonte de public/avisos-sw.js. Depois de alterar, execute `node src/push/empacotar.mjs`.
// Sem ouvinte de `fetch`: este service worker nunca vê nem guarda resposta da API.

interface Janela {
  focus(): Promise<Janela | null>;
  postMessage(mensagem: object): void;
}
interface Toque {
  notification: { data?: { tipo?: unknown; FCM_MSG?: { data?: { tipo?: unknown } } }; close(): void };
  stopImmediatePropagation(): void;
  waitUntil(tarefa: Promise<unknown>): void;
}
declare const self: {
  location: { search: string };
  clients: {
    matchAll(filtro: { type: 'window'; includeUncontrolled: boolean }): Promise<Janela[]>;
    openWindow(url: string): Promise<unknown>;
  };
  addEventListener(nome: 'notificationclick', ouvinte: (evento: Toque) => void): void;
};

const busca = new URLSearchParams(self.location.search);
function parametro(nome: string): string {
  const valor = busca.get(nome);
  if (!valor) throw new Error(`avisos-sw: falta ${nome}`);
  return valor;
}
const config = {
  apiKey: parametro('apiKey'),
  projectId: parametro('projectId'),
  messagingSenderId: parametro('messagingSenderId'),
  appId: parametro('appId'),
};

// Antes do Firebase: o ouvinte dele para o evento e, sem link na mensagem, não abre nada.
self.addEventListener('notificationclick', (evento) => {
  evento.stopImmediatePropagation();
  evento.notification.close();
  const dados = evento.notification.data;
  const tipo = dados?.tipo ?? dados?.FCM_MSG?.data?.tipo;
  evento.waitUntil(abrir(typeof tipo === 'string' ? tipo : ''));
});

async function abrir(tipo: string): Promise<void> {
  // A mais recente vem primeiro.
  const [janela] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (!janela) {
    await self.clients.openWindow(rotaDoAviso(tipo));
    return;
  }
  // O navegador pode negar o foco. A página ainda precisa ir para a tela do aviso.
  await janela.focus().catch(() => null);
  janela.postMessage({ avisoTocado: tipo });
}

// Com o app fora da tela, o Firebase mostra o aviso sozinho.
getMessaging(initializeApp(config));
