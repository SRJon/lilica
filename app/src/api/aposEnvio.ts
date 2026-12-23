import { useEffect } from 'react';
import { useQueryClient, type Query, type QueryClient } from '@tanstack/react-query';
import { FalhaDaApi } from './cliente';
import { assinarChegada } from './fila';

// Depois que a fila entrega, tudo da pessoa cuidada é consultado de novo: dose, estoque, linha e resumo.
// Um lugar só, com qualquer tela aberta.
export function usarConsultaAposEnvio(): void {
  const consultas = useQueryClient();
  useEffect(() => assinarChegada((rota) => consultarDeNovo(consultas, rota)), [consultas]);
}

export async function consultarDeNovo(consultas: QueryClient, rota: string): Promise<void> {
  const paciente = decodeURIComponent(rota.split('/')[3]);
  const doses = { queryKey: [paciente, 'doses'] };
  // Sem cancelar, a primeira carga seria aproveitada, e ela pode ter lido o servidor antes do envio.
  await consultas.cancelQueries({ queryKey: [paciente] });
  void consultas.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === paciente && queryKey[1] !== 'doses' });
  // `all`: a Hoje que abrir depois mostraria a dose guardada em cache como pendente.
  await consultas.invalidateQueries({ ...doses, refetchType: 'all' });
  if (consultas.getQueryCache().findAll(doses).some(faltaLer)) throw new Error('as doses não foram lidas de novo');
  // A consulta avisa as telas num temporizador. O item só sai da fila depois de elas mostrarem o dado novo.
  await new Promise((pronto) => setTimeout(pronto, 0));
}

// A biblioteca dá por terminada a consulta que falhou e a que parou por falta de rede.
function faltaLer({ state }: Query): boolean {
  if (state.fetchStatus === 'paused') return true;
  if (state.error) return !éRecusa(state.error);
  // Sem dado, nenhuma tela mostra a dose, e a próxima abertura consulta.
  return state.isInvalidated && state.data !== undefined;
}

// Recusa não muda na repetição. Rede, 5xx, 429 e resposta sem JSON pedem outra consulta.
function éRecusa(erro: Error): boolean {
  return erro instanceof FalhaDaApi && erro.status >= 400 && erro.status < 500 && erro.status !== 429;
}
