import { createContext, useCallback, useContext, useState } from 'react';
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { Link, useFocusEffect, usePathname } from 'expo-router';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { usarFoco } from './foco';
import { Icone, type NomeIcone } from './Icone';
import { usarAlturaDoRodape } from './Recado';
import { Texto } from './Texto';

// Dentro das abas, quem respeita a barra do sistema embaixo é a navegação, e não a tela.
export const AcimaDaNavegacao = createContext(false);

// Fora das abas não há menu lateral no computador: um toque nele sairia do formulário sem a confirmação.
export const DentroDasAbas = createContext(false);

const DESTINOS: { rota: '/' | '/linha-do-tempo' | '/remedios' | '/equipe'; rotulo: string; icone: NomeIcone; peso: number }[] = [
  { rota: '/', rotulo: 'Hoje', icone: 'hoje', peso: 0.85 },
  { rota: '/linha-do-tempo', rotulo: 'Linha do tempo', icone: 'linhaDoTempo', peso: 1.65 },
  { rota: '/remedios', rotulo: 'Remédios', icone: 'dose', peso: 1.15 },
  { rota: '/equipe', rotulo: 'Equipe', icone: 'equipe', peso: 0.95 },
];

// Ocupa o fluxo: embaixo no celular, na lateral no computador.
export function Navegacao() {
  const { cores } = usarTema();
  const { width } = useWindowDimensions();
  const insets = useContext(SafeAreaInsetsContext);
  const barra = insets?.bottom ?? 0;
  const caminho = usePathname();
  const lateral = width >= tokens.medida.quebraComputador;
  const [altura, setAltura] = useState(0);
  const [emFoco, setEmFoco] = useState(true);
  // Tela aberta por cima das abas não tem navegação embaixo.
  useFocusEffect(
    useCallback(() => {
      setEmFoco(true);
      return () => setEmFoco(false);
    }, []),
  );
  usarAlturaDoRodape(emFoco && !lateral ? Math.max(0, altura - barra) : 0);

  return (
    <View
      testID="navegacao"
      role="navigation"
      aria-label="Principal"
      onLayout={(evento) => setAltura(evento.nativeEvent.layout.height)}
      style={[
        lateral ? estilo.lateral : estilo.embaixo,
        { backgroundColor: cores.superficie, borderColor: cores.linha },
        lateral ? { paddingTop: (insets?.top ?? 0) + tokens.espaco[6] } : { paddingBottom: barra },
      ]}
    >
      {lateral ? (
        <View style={estilo.marca}>
          <Texto papel="base" forte>
            Lilica
          </Texto>
        </View>
      ) : null}
      {DESTINOS.map((destino) => (
        <Destino key={destino.rota} {...destino} ativo={caminho === destino.rota} lateral={lateral} />
      ))}
    </View>
  );
}

interface DestinoProps {
  rota: (typeof DESTINOS)[number]['rota'];
  rotulo: string;
  icone: NomeIcone;
  peso: number;
  ativo: boolean;
  lateral: boolean;
}

function Destino({ rota, rotulo, icone, peso, ativo, lateral }: DestinoProps) {
  const { cores } = usarTema();
  const foco = usarFoco(-4);
  const cor = ativo ? 'caneta' : 'texto-2';
  return (
    <Link href={rota} asChild>
      <Pressable
        role="link"
        aria-label={rotulo}
        // `aria-current` é da web. O Android anuncia a escolha por `selected`.
        {...(Platform.OS === 'web' ? (ativo ? { 'aria-current': 'page' } : {}) : { 'aria-selected': ativo })}
        onFocus={foco.onFocus}
        onBlur={foco.onBlur}
        style={StyleSheet.flatten([
          estilo.destino,
          lateral ? estilo.destinoLateral : { flex: peso },
          lateral && ativo ? { backgroundColor: cores['caneta-fraca'] } : null,
          foco.contorno,
        ])}
      >
        <Icone nome={icone} cor={cor} preenchido={ativo} />
        <Texto papel={lateral ? 'base' : 'navegacao'} cor={cor} forte={ativo}>
          {rotulo}
        </Texto>
      </Pressable>
    </Link>
  );
}

const estilo = StyleSheet.create({
  embaixo: {
    flexDirection: 'row',
    borderTopWidth: 1,
  },
  lateral: {
    width: tokens.medida.navegacaoLateral,
    gap: tokens.espaco[1],
    paddingHorizontal: tokens.espaco[3],
    paddingBottom: tokens.espaco[6],
    borderRightWidth: 1,
  },
  marca: {
    paddingHorizontal: tokens.espaco[3],
    paddingBottom: tokens.espaco[6],
  },
  destino: {
    minWidth: 0,
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
  destinoLateral: {
    flexDirection: 'row',
    justifyContent: 'flex-start',
    gap: tokens.espaco[3],
    minHeight: tokens.medida.alvoCampo,
    paddingHorizontal: tokens.espaco[3],
    borderRadius: tokens.raio.controle,
  },
});
