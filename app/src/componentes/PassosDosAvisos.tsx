import { StyleSheet, View } from 'react-native';
import { tokens } from '../tema/tokens';
import { passosDosAvisos, type SituacaoMostrada } from './avisos';
import { Texto } from './Texto';

export function PassosDosAvisos({ situacao }: { situacao: SituacaoMostrada }) {
  const passos = passosDosAvisos(situacao);
  if (passos.length === 0) return null;
  return (
    <View style={estilo.passos}>
      {passos.map((passo, indice) => (
        <Texto key={passo} papel="base">{`${indice + 1}. ${passo}`}</Texto>
      ))}
    </View>
  );
}

const estilo = StyleSheet.create({
  passos: { gap: tokens.espaco[1] },
});
