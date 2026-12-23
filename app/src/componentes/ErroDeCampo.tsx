import { StyleSheet, View } from 'react-native';
import { tokens } from '../tema/tokens';
import { Texto } from './Texto';

export interface ErroDeCampoProps {
  // O campo cita este id em aria-describedby.
  id: string;
  texto?: string;
}

// Erro embaixo do campo, em texto. A região viva fica sempre montada: o Android só anuncia
// a mudança de uma região que já existe, e role="alert" sozinho não anuncia nele.
export function ErroDeCampo({ id, texto }: ErroDeCampoProps) {
  return (
    <View role="alert" aria-live="assertive" accessible={Boolean(texto)} nativeID={id}>
      {texto ? (
        <View style={estilo.texto}>
          <Texto papel="menor" cor="vermelha" forte>
            {texto}
          </Texto>
        </View>
      ) : null}
    </View>
  );
}

const estilo = StyleSheet.create({
  texto: { marginTop: tokens.espaco[2] },
});
