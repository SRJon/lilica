import { Pressable, StyleSheet, View } from 'react-native';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { usarFoco } from './foco';
import { Icone } from './Icone';
import { Texto } from './Texto';

interface EventoDeTecla {
  key: string;
  repeat?: boolean;
  preventDefault: () => void;
}

// O tipo do Pressable não declara onKeyDown: a prop é do react-native-web, usada só na web.
function teclaDaWeb(props: { onKeyDown: (evento: EventoDeTecla) => void }): object {
  return props;
}

export interface CaixaProps {
  rotulo: string;
  marcada: boolean;
  aoAlterar: (marcada: boolean) => void;
}

// Quadrado de 28 px. A linha inteira é o alvo de toque, com 48 px de altura.
// Espaço marca pelo teclado: o Pressable não dispara press com Espaço para papel de caixa.
export function Caixa({ rotulo, marcada, aoAlterar }: CaixaProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const alternar = () => aoAlterar(!marcada);

  return (
    <Pressable
      role="checkbox"
      aria-checked={marcada}
      aria-label={rotulo}
      onPress={alternar}
      {...teclaDaWeb({
        onKeyDown: (evento: EventoDeTecla) => {
          if (evento.key === ' ' || evento.key === 'Spacebar') {
            evento.preventDefault();
            // Tecla segurada repete o evento, e a caixa ficaria piscando.
            if (!evento.repeat) alternar();
          }
        },
      })}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.linha, foco.contorno]}
    >
      <View
        style={[
          estilo.quadrado,
          {
            backgroundColor: marcada ? cores.caneta : cores.superficie,
            borderColor: marcada ? cores.caneta : cores.contorno,
          },
        ]}
      >
        {marcada ? <Icone nome="marcado" cor="sobre-caneta" tamanho={20} /> : null}
      </View>
      <View style={estilo.rotulo}>
        <Texto papel="base">{rotulo}</Texto>
      </View>
    </Pressable>
  );
}

const estilo = StyleSheet.create({
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[3],
    minHeight: tokens.medida.alvoToque,
    width: '100%',
  },
  quadrado: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    width: 28,
    height: 28,
    borderWidth: 2,
    borderRadius: tokens.raio.item,
  },
  rotulo: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
  },
});
