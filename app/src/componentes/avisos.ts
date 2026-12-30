import { useCallback, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  desligarAparelho,
  precisaInstalar,
  registrarAparelho,
  retomarRegistro,
  type Situacao,
  situacaoDosAvisos,
} from '../push/registrar';

const FALHA_AO_LIGAR = 'Não deu para ligar agora. Confira a internet e tente de novo.';
const FALTA_PERMISSAO = 'Falta a sua permissão. Toque em Ligar avisos e escolha Permitir.';
const FALHA_AO_DESLIGAR = 'Não deu para desligar. Este aparelho ainda recebe os avisos.';

export type SituacaoMostrada = Situacao | 'conferindo' | 'instalar';
type Estado = { situacao: SituacaoMostrada; falha: string | null };

export interface Avisos extends Estado {
  ocupado: boolean;
  // Devolve se o aparelho passou a receber.
  ligar: () => Promise<boolean>;
  desligar: () => Promise<void>;
}

// A tela da Lilica instalada no iPhone é a única que recebe avisos lá.
const paraMostrar = (lida: Situacao): SituacaoMostrada => (lida === 'indisponivel' && precisaInstalar() ? 'instalar' : lida);

// A permissão só é pedida em `ligar`, depois do toque: quem nega uma vez pode não ver a pergunta de novo.
export function usarAvisos(): Avisos {
  // A falha vale só para a situação em que nasceu, então as duas andam juntas.
  const [estado, setEstado] = useState<Estado>({ situacao: 'conferindo', falha: null });
  const [ocupado, setOcupado] = useState(false);
  // Cada conferência e cada toque pega um turno. Resposta de turno antigo não vale mais.
  const turno = useRef(0);
  const emAcao = useRef(false);

  const conferir = useCallback(async () => {
    if (emAcao.current) return;
    const meu = ++turno.current;
    const mostrar = (nova: SituacaoMostrada) =>
      setEstado((antes) => (antes.situacao === nova ? antes : { situacao: nova, falha: null }));

    const lida = await situacaoDosAvisos();
    if (meu !== turno.current) return;
    mostrar(lida === 'pendente' ? 'conferindo' : paraMostrar(lida));
    if (lida !== 'pendente') return;
    // O registro pode estar no meio, ou ter falhado antes.
    await retomarRegistro();
    const depois = await situacaoDosAvisos();
    if (meu === turno.current) mostrar(paraMostrar(depois));
  }, []);
  // No foco, e não na montagem: Hoje e Mais ficam montadas, e uma pode ligar o que a outra mostra.
  useFocusEffect(
    useCallback(() => {
      void conferir();
      // A pessoa pode voltar das configurações com outra permissão.
      const primeiroPlano = AppState.addEventListener('change', (novo) => {
        if (novo === 'active') void conferir();
      });
      return () => primeiroPlano.remove();
    }, [conferir]),
  );

  async function executar(acao: () => Promise<string | null>): Promise<Situacao> {
    turno.current++;
    emAcao.current = true;
    setOcupado(true);
    setEstado((antes) => ({ ...antes, falha: null }));
    const resultado = await acao();
    const nova = await situacaoDosAvisos();
    // Bloqueado de vez tem os próprios passos, e tocar de novo não resolve.
    setEstado({ situacao: paraMostrar(nova), falha: resultado === FALTA_PERMISSAO && nova === 'negado' ? null : resultado });
    emAcao.current = false;
    setOcupado(false);
    return nova;
  }

  return {
    ...estado,
    ocupado,
    ligar: async () => {
      const nova = await executar(async () => {
        const resultado = await registrarAparelho();
        if (resultado === 'ativo') return null;
        return resultado === 'negado' ? FALTA_PERMISSAO : FALHA_AO_LIGAR;
      });
      return nova === 'ativo';
    },
    desligar: async () => {
      await executar(() => desligarAparelho().then(() => null, () => FALHA_AO_DESLIGAR));
    },
  };
}

const NA_APPLE = ['Abra os Ajustes do aparelho.', 'Toque em Notificações e escolha Lilica.', 'Ligue Permitir Notificações.'];
const NO_ANDROID = ['Abra as configurações do aparelho.', 'Toque em Aplicativos e escolha Lilica.', 'Toque em Notificações e ligue.'];
const NO_NAVEGADOR = [
  'Toque no ícone ao lado do endereço, no alto da tela.',
  'Ache Notificações. Pode estar dentro de Permissões.',
  'Escolha Permitir.',
];
const PARA_INSTALAR = ['Toque em Compartilhar.', 'Escolha Adicionar à Tela de Início.', 'Abra a Lilica pelo ícone novo.'];

// A Lilica instalada não tem endereço no alto: a permissão fica nas configurações do aparelho.
export function passosDosAvisos(situacao: SituacaoMostrada): readonly string[] {
  if (situacao === 'instalar') return PARA_INSTALAR;
  if (situacao !== 'negado') return [];
  if (Platform.OS !== 'web') return NO_ANDROID;
  const { userAgent, maxTouchPoints } = navigator;
  // O iPad se apresenta como Macintosh, e só a tela de toque o denuncia.
  if (/iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1)) return NA_APPLE;
  return /Android/.test(userAgent) && globalThis.matchMedia?.('(display-mode: standalone)').matches ? NO_ANDROID : NO_NAVEGADOR;
}
