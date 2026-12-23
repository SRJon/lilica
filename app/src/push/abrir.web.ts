import { lerSessao } from '../api/sessao';
import { rotaDoAviso } from './rotas';

export { ROTAS_DO_AVISO, rotaDoAviso } from './rotas';

// Com o app aberto, o service worker só avisa a página. Recarregar perderia o que a pessoa escrevia.
export function ligarToqueDoAviso(navegar: (rota: string) => void): () => void {
  if (!('serviceWorker' in navigator)) return () => undefined;
  const aoReceber = ({ data }: MessageEvent) => {
    const tipo: unknown = data?.avisoTocado;
    if (typeof tipo === 'string' && lerSessao().estado !== 'fora') navegar(rotaDoAviso(tipo));
  };
  navigator.serviceWorker.addEventListener('message', aoReceber);
  return () => navigator.serviceWorker.removeEventListener('message', aoReceber);
}
