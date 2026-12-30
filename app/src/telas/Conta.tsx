import { StyleSheet, View } from 'react-native';
import { Botao } from '../componentes/Botao';
import { Folha } from '../componentes/Folha';
import { type OpcaoRadio, Radio } from '../componentes/Radio';
import { Texto } from '../componentes/Texto';
import { type Preferencia, usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { AvisoDaSaidaQueFalhou, AvisoDosNaoEnviados, usarSaida } from './saida';

export const ROTULO_DO_TEMA: Record<Preferencia, string> = {
  sistema: 'Igual ao aparelho',
  claro: 'Claro',
  escuro: 'Escuro',
};
const TEMAS: readonly OpcaoRadio<Preferencia>[] = (['sistema', 'claro', 'escuro'] as const).map((valor) => ({
  valor,
  rotulo: ROTULO_DO_TEMA[valor],
}));

interface FolhaDaContaProps {
  aberta: boolean;
  aoFechar: () => void;
}

export function FolhaDaAparencia({ aberta, aoFechar }: FolhaDaContaProps) {
  const { preferencia, definir } = usarTema();
  return (
    <Folha aberta={aberta} titulo="Aparência" aoFechar={aoFechar}>
      <Radio rotulo="Tema" opcoes={TEMAS} valor={preferencia} aoAlterar={definir} colunas={1} />
    </Folha>
  );
}

export function FolhaDaSaida({ aberta, aoFechar }: FolhaDaContaProps) {
  const { saindo, falhou, sairDaConta, esquecerFalha } = usarSaida();
  function fechar() {
    esquecerFalha();
    aoFechar();
  }
  return (
    <Folha aberta={aberta} titulo="Sair da conta?" aoFechar={fechar}>
      <View style={estilo.pilha}>
        <AvisoDosNaoEnviados />
        <Texto papel="base">Este aparelho para de receber os avisos. Para voltar, use telefone e senha.</Texto>
        {falhou ? <AvisoDaSaidaQueFalhou /> : null}
        <Botao tipo="cheio" rotulo="Continuar na conta" desabilitado={saindo} aoTocar={fechar} />
        <Botao tipo="contorno" rotulo="Sair" ocupado={saindo} aoTocar={() => void sairDaConta()} />
      </View>
    </Folha>
  );
}

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[4] },
});
