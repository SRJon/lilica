import { StyleSheet, View } from 'react-native';
import { usarLetraGrande } from '../tema/escala';
import { tokens } from '../tema/tokens';
import { Texto } from './Texto';

export interface ParFicha {
  rotulo: string;
  valor?: string | null;
}

export interface FichaProps {
  pares: ParFicha[];
}

// Campo sem valor, ou só com espaço, não aparece. Rótulo e valor são lidos juntos.
export function Ficha({ pares }: FichaProps) {
  const empilha = usarLetraGrande();
  const visiveis = pares.flatMap((par) =>
    par.valor != null && par.valor.trim() !== '' ? [{ rotulo: par.rotulo, valor: par.valor }] : [],
  );
  if (visiveis.length === 0) return null;
  return (
    <View style={estilo.lista}>
      {visiveis.map((par, indice) => (
        <View key={indice} accessible aria-label={`${par.rotulo}: ${par.valor}`} style={empilha ? null : estilo.linha}>
          <View style={empilha ? null : estilo.rotulo}>
            <Texto papel="menor" cor="texto-2">
              {par.rotulo}
            </Texto>
          </View>
          <View style={empilha ? null : estilo.valor}>
            <Texto papel="base" forte aDireita={!empilha}>
              {par.valor}
            </Texto>
          </View>
        </View>
      ))}
    </View>
  );
}

const estilo = StyleSheet.create({
  lista: {
    gap: tokens.espaco[2],
  },
  linha: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: tokens.espaco[4],
  },
  rotulo: {
    // Rótulo longo quebra linha em vez de espremer o valor.
    maxWidth: '48%',
    flexShrink: 1,
  },
  valor: {
    flex: 1,
    flexShrink: 1,
    alignItems: 'flex-end',
  },
});
