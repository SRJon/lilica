import { useRef, useState } from 'react';
import { Platform } from 'react-native';
import { usarFila } from '../api/fila';
import { sair } from '../api/sessao';
import { Aviso } from '../componentes/Aviso';
import { RegiaoViva } from '../componentes/RegiaoViva';

// Na web, sair apaga a fila de quem saiu. No aparelho, ela espera a pessoa voltar.
function fraseDosNaoEnviados(quantos: number): string {
  const um = quantos === 1;
  const dose = um ? 'Pode ser uma dose.' : 'Pode haver dose entre eles.';
  const registros = um ? '1 registro não enviado' : `${quantos} registros não enviados`;
  if (Platform.OS === 'web') return `${registros} ${um ? 'será apagado' : 'serão apagados'}. ${dose}`;
  return `${registros} ${um ? 'fica guardado' : 'ficam guardados'} neste aparelho até você entrar de novo. ${dose}`;
}

export function AvisoDosNaoEnviados() {
  const naoEnviados = usarFila().pendentes.filter(({ gravado }) => !gravado).length;
  return naoEnviados > 0 ? <Aviso tipo="atraso" titulo={fraseDosNaoEnviados(naoEnviados)} /> : null;
}

export function AvisoDaSaidaQueFalhou() {
  return (
    <RegiaoViva urgente>
      <Aviso tipo="atraso" titulo="Não deu para sair. A conta continua aberta. Tente de novo." />
    </RegiaoViva>
  );
}

// Quando dá certo, a sessão muda, e quem a lê troca de tela.
export function usarSaida() {
  const [saindo, setSaindo] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const emCurso = useRef(false);

  async function sairDaConta(): Promise<void> {
    if (emCurso.current) return;
    emCurso.current = true;
    setSaindo(true);
    setFalhou(false);
    try {
      await sair();
    } catch {
      setFalhou(true);
    } finally {
      emCurso.current = false;
      setSaindo(false);
    }
  }

  return { saindo, falhou, sairDaConta, esquecerFalha: () => setFalhou(false) };
}
