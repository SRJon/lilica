import { StyleSheet, View } from 'react-native';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Texto } from './Texto';

export function Carregando() {
  const { cores } = usarTema();
  return (
    <View style={[estilo.centro, { backgroundColor: cores.fundo }]}>
      <Texto papel="base">Carregando…</Texto>
    </View>
  );
}

const estilo = StyleSheet.create({
  centro: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: tokens.espaco[4],
  },
});
