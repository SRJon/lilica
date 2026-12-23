import { StyleSheet, View } from 'react-native';
import { usarFichaDoPaciente } from '../api/consultas';
import { Texto } from '../componentes/Texto';
import { tokens } from '../tema/tokens';

// O texto que a equipe escreveu, inteiro. O app não interpreta e não bloqueia nada por causa dele.
export function Alergias({ paciente }: { paciente: string }) {
  const { data, isError, fetchStatus } = usarFichaDoPaciente(paciente);
  const texto = data?.alergias.trim();
  if (texto === '') return null;
  // Calar aqui pareceria que não há alergia.
  const semTexto = isError || fetchStatus === 'paused' ? 'Não deu para carregar as alergias. Confira a internet.' : 'Buscando as alergias.';
  return (
    <View testID="alergias" style={estilo.linha}>
      <Texto papel="base" forte>
        {texto === undefined ? semTexto : `Alergias: ${texto}`}
      </Texto>
    </View>
  );
}

const estilo = StyleSheet.create({
  linha: {
    marginBottom: tokens.espaco[4],
  },
});
