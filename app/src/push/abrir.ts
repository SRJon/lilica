import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { assinarSessao, lerSessao } from '../api/sessao';
import { rotaDoAviso } from './rotas';

export { ROTAS_DO_AVISO, rotaDoAviso } from './rotas';

let ultimoTratado: string | undefined;
let soltar: (() => void) | undefined;

// Liga o toque. O layout chama uma vez e guarda a função de desligar.
export function ligarToqueDoAviso(navegar: (rota: string) => void): () => void {
  // Na web, o toque é do service worker, e estas funções do pacote lançam erro.
  if (Platform.OS !== 'android') return () => undefined;
  const tratar = (resposta: Notifications.NotificationResponse | null) => {
    if (!resposta) return;
    // O pacote também cria resposta para link externo, sem identificador.
    const id: string | null = resposta.notification.request.identifier;
    if (!id || id === ultimoTratado) return;
    ultimoTratado = id;
    quandoDentro(() => navegar(rotaDoAviso(tipoDo(resposta))));
  };
  tratar(Notifications.getLastNotificationResponse());
  const assinatura = Notifications.addNotificationResponseReceivedListener(tratar);
  return () => {
    assinatura.remove();
    // Toque que ainda esperava a sessão volta a valer se o layout ligar de novo.
    if (soltar) ultimoTratado = undefined;
    descartarEspera();
  };
}

function tipoDo(resposta: Notifications.NotificationResponse): string {
  const dados: unknown = resposta.notification.request.content.data;
  const tipo = typeof dados === 'object' && dados !== null ? (dados as Record<string, unknown>).tipo : undefined;
  return typeof tipo === 'string' ? tipo : '';
}

// O toque que abre o app chega com a sessão ainda carregando. Se ela não vale, o toque era de outra
// pessoa, ou de uma sessão vencida, e é descartado.
function quandoDentro(acao: () => void): void {
  descartarEspera();
  if (decidir(acao)) return;
  soltar = assinarSessao(() => {
    if (decidir(acao)) descartarEspera();
  });
}

function decidir(acao: () => void): boolean {
  const { estado } = lerSessao();
  if (estado === 'dentro') acao();
  return estado === 'dentro' || estado === 'fora';
}

function descartarEspera(): void {
  soltar?.();
  soltar = undefined;
}
