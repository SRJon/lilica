import type { ReactNode } from 'react';
import { Redirect } from 'expo-router';
import { usarSessao } from '../api/sessao';
import { AberturaSemResposta } from './AberturaSemResposta';
import { Carregando } from './Carregando';

// Decide antes de montar: tela privada nunca consulta a API sem sessão. `rota` é o nome do arquivo.
export function Guarda({ rota, children }: { rota: string; children: ReactNode }) {
  const sessao = usarSessao();
  const { estado, motivo } = sessao;
  // O convite vale com qualquer sessão, e o termo se lê a qualquer hora.
  if (rota === 'convite' || rota === 'termo') return children;
  if (rota === 'entrar') {
    if (estado === 'termo') return <Redirect href="/termo" />;
    return estado === 'dentro' ? <Redirect href="/" /> : children;
  }
  if (estado === 'dentro') return children;
  if (estado === 'carregando') return motivo ? <AberturaSemResposta sessao={sessao} /> : <Carregando />;
  return <Redirect href={estado === 'termo' ? '/termo' : '/entrar'} />;
}
