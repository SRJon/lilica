import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Botao } from '../componentes/Botao';
import { Folha } from '../componentes/Folha';
import { type OpcaoRadio, Radio } from '../componentes/Radio';
import { Texto } from '../componentes/Texto';
import { type Preferencia, usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { AvisoDaSaidaQueFalhou, AvisoDosNaoEnviados, usarSaida } from './saida';

const TEMAS: readonly OpcaoRadio<Preferencia>[] = [
  { valor: 'sistema', rotulo: 'Igual ao aparelho' },
  { valor: 'claro', rotulo: 'Claro' },
  { valor: 'escuro', rotulo: 'Escuro' },
];

export function Conta() {
  const { preferencia, definir } = usarTema();
  const { saindo, falhou, sairDaConta, esquecerFalha } = usarSaida();
  const [confirma, setConfirma] = useState(false);

  function fechar() {
    setConfirma(false);
    esquecerFalha();
  }

  return (
    <View style={estilo.secao}>
      <Texto papel="titulo">Sua conta</Texto>
      <Radio rotulo="Tema" opcoes={TEMAS} valor={preferencia} aoAlterar={definir} colunas={3} />
      <Botao tipo="contorno" rotulo="Sair da conta" aoTocar={() => setConfirma(true)} testID="equipe-sair" />
      <Folha aberta={confirma} titulo="Sair da conta?" aoFechar={fechar}>
        <View style={estilo.pilha}>
          <AvisoDosNaoEnviados />
          <Texto papel="base">Este aparelho para de receber os avisos. Para voltar, use telefone e senha.</Texto>
          {falhou ? <AvisoDaSaidaQueFalhou /> : null}
          <Botao tipo="cheio" rotulo="Continuar na conta" desabilitado={saindo} aoTocar={fechar} />
          <Botao tipo="contorno" rotulo="Sair" ocupado={saindo} aoTocar={() => void sairDaConta()} />
        </View>
      </Folha>
    </View>
  );
}

const estilo = StyleSheet.create({
  secao: { gap: tokens.espaco[4], marginTop: tokens.espaco[8] },
  pilha: { gap: tokens.espaco[4] },
});
