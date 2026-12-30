import { StyleSheet, View } from 'react-native';
import { tokens } from '../tema/tokens';
import type { Avisos, SituacaoMostrada } from './avisos';
import { Aviso } from './Aviso';
import { Botao } from './Botao';
import { PassosDosAvisos } from './PassosDosAvisos';
import { RegiaoViva } from './RegiaoViva';
import { Texto } from './Texto';

const RECEBA = 'Receba aqui o lembrete das doses e o que precisa de atenção.';
const FRASE: Record<SituacaoMostrada, string> = {
  conferindo: 'Conferindo os avisos deste aparelho.',
  ativo: 'Este aparelho recebe os avisos.',
  pendente: 'Este aparelho ainda não recebe os avisos. O app continua tentando.',
  negado: 'Os avisos estão bloqueados neste aparelho. Para liberar:',
  instalar: 'No iPhone, os avisos só chegam com a Lilica instalada. Para instalar:',
  indisponivel: 'Este aparelho não recebe avisos. Abra a Lilica para ver as doses.',
  pedir: RECEBA,
  desligado: RECEBA,
};

// Conteúdo da folha Avisos, em Mais.
export function AtivarAvisos({ avisos }: { avisos: Avisos }) {
  const { situacao, falha, ocupado, ligar, desligar } = avisos;
  return (
    <View style={estilo.pilha}>
      <RegiaoViva>
        <Texto papel="base">{FRASE[situacao]}</Texto>
      </RegiaoViva>
      <PassosDosAvisos situacao={situacao} />
      <RegiaoViva urgente>{falha ? <Aviso tipo="atraso" titulo={falha} /> : null}</RegiaoViva>
      {situacao === 'pedir' || situacao === 'pendente' || situacao === 'desligado' ? (
        <Botao tipo="cheio" rotulo="Ligar avisos" ocupado={ocupado} aoTocar={() => void ligar()} />
      ) : null}
      {situacao === 'ativo' ? (
        <Botao tipo="contorno" rotulo="Desligar avisos neste aparelho" ocupado={ocupado} aoTocar={() => void desligar()} />
      ) : null}
    </View>
  );
}

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[4] },
});
