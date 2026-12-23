import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import {
  desligarAparelho,
  precisaInstalar,
  registrarAparelho,
  retomarRegistro,
  type Situacao,
  situacaoDosAvisos,
} from '../push/registrar';
import { tokens } from '../tema/tokens';
import { Aviso } from './Aviso';
import { Botao } from './Botao';
import { RegiaoViva } from './RegiaoViva';
import { Texto } from './Texto';

const FALHA_AO_ATIVAR = 'Não deu para ativar agora. Confira a internet e tente de novo.';
const FALTA_PERMISSAO = 'Falta a sua permissão. Toque em Ativar avisos e escolha Permitir.';
const FALHA_AO_PARAR = 'Não deu para parar. Este aparelho ainda recebe os avisos.';

type Mostrada = Situacao | 'conferindo';
type Estado = { situacao: Mostrada | null; falha: string | null };

function frase(situacao: Mostrada): string {
  switch (situacao) {
    case 'conferindo':
      return 'Conferindo os avisos deste aparelho.';
    case 'ativo':
      return 'Este aparelho recebe os avisos.';
    case 'pendente':
      return 'Este aparelho ainda não recebe os avisos. O app continua tentando.';
    case 'negado':
      return `Os avisos estão bloqueados. Libere nas configurações ${Platform.OS === 'web' ? 'do navegador' : 'do aparelho'}.`;
    case 'indisponivel':
      return precisaInstalar()
        ? 'No iPhone, os avisos só chegam com a Lilica instalada. Toque em Compartilhar, depois em Adicionar à Tela de Início, e abra por lá.'
        : 'Este aparelho não recebe avisos. Abra a Lilica para ver as doses.';
    default:
      return 'Receba aqui o lembrete das doses e o que precisa de atenção.';
  }
}

// A permissão só é pedida depois do toque: quem nega uma vez pode não ver a pergunta de novo.
export function AtivarAvisos() {
  // A falha vale só para a situação em que nasceu, então as duas andam juntas.
  const [{ situacao, falha }, setEstado] = useState<Estado>({ situacao: null, falha: null });
  const [ocupado, setOcupado] = useState(false);
  // Cada conferência e cada toque pega um turno. Resposta de turno antigo não vale mais.
  const turno = useRef(0);
  const emAcao = useRef(false);

  const conferir = useCallback(async () => {
    if (emAcao.current) return;
    const meu = ++turno.current;
    const mostrar = (nova: Mostrada) =>
      setEstado((antes) => (antes.situacao === nova ? antes : { situacao: nova, falha: null }));

    const lida = await situacaoDosAvisos();
    if (meu !== turno.current) return;
    mostrar(lida === 'pendente' ? 'conferindo' : lida);
    if (lida !== 'pendente') return;
    // O registro pode estar no meio, ou ter falhado antes.
    await retomarRegistro();
    const depois = await situacaoDosAvisos();
    if (meu === turno.current) mostrar(depois);
  }, []);
  useEffect(() => {
    void conferir();
    // A pessoa pode voltar das configurações com outra permissão.
    const primeiroPlano = AppState.addEventListener('change', (estado) => {
      if (estado === 'active') void conferir();
    });
    return () => primeiroPlano.remove();
  }, [conferir]);

  async function executar(acao: () => Promise<string | null>) {
    turno.current++;
    emAcao.current = true;
    setOcupado(true);
    setEstado((antes) => ({ ...antes, falha: null }));
    const resultado = await acao();
    const nova = await situacaoDosAvisos();
    // Bloqueado de vez tem a própria frase, e tocar de novo não resolve.
    setEstado({ situacao: nova, falha: resultado === FALTA_PERMISSAO && nova === 'negado' ? null : resultado });
    emAcao.current = false;
    setOcupado(false);
  }
  const ativar = () =>
    executar(async () => {
      const resultado = await registrarAparelho();
      if (resultado === 'ativo') return null;
      return resultado === 'negado' ? FALTA_PERMISSAO : FALHA_AO_ATIVAR;
    });
  const parar = () => executar(() => desligarAparelho().then(() => null, () => FALHA_AO_PARAR));

  if (!situacao) return null;
  return (
    <View style={estilo.secao}>
      <Texto papel="titulo">Avisos</Texto>
      <RegiaoViva>
        <Texto papel="base">{frase(situacao)}</Texto>
      </RegiaoViva>
      {['pedir', 'pendente', 'desligado'].includes(situacao) ? (
        <Botao tipo="contorno" rotulo="Ativar avisos" ocupado={ocupado} aoTocar={() => void ativar()} />
      ) : null}
      {situacao === 'ativo' ? (
        <Botao tipo="contorno" rotulo="Parar avisos neste aparelho" ocupado={ocupado} aoTocar={() => void parar()} />
      ) : null}
      <RegiaoViva urgente>{falha ? <Aviso tipo="atraso" titulo={falha} /> : null}</RegiaoViva>
    </View>
  );
}

const estilo = StyleSheet.create({
  secao: { gap: tokens.espaco[3], marginTop: tokens.espaco[6] },
});
